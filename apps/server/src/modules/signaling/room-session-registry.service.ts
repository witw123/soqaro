import { Injectable, Logger } from "@nestjs/common";
import type { Server, Socket } from "socket.io";
import { MetricsService } from "../../common/metrics/metrics.service";
import { RoomRealtimePublisher } from "../room/services/room-realtime.publisher";
import { RoomService } from "../room/room.service";
import { RoomSessionLeaseService } from "./room-session-lease.service";

@Injectable()
export class RoomSessionRegistryService {
  private readonly logger = new Logger(RoomSessionRegistryService.name);
  private readonly disconnectGracePeriodMs = 90_000;
  private readonly activeSessionsByRoom = new Map<
    string,
    Map<string, { socketId: string; fenceToken: string }>
  >();
  private readonly pendingDisconnectCleanupTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private server: Server | null = null;

  constructor(
    private readonly sessionLease: RoomSessionLeaseService,
    private readonly roomService: RoomService,
    private readonly roomRealtimePublisher: RoomRealtimePublisher,
    private readonly metrics: MetricsService
  ) {}

  setServer(server: Server) {
    this.server = server;
  }

  registerSessionSocket(
    roomId?: string,
    sessionId?: string,
    socketId?: string,
    fenceToken = "local"
  ) {
    if (!roomId || !sessionId || !socketId) {
      return;
    }

    const roomSessions = this.activeSessionsByRoom.get(roomId) ?? new Map();
    roomSessions.set(sessionId, { socketId, fenceToken });
    this.activeSessionsByRoom.set(roomId, roomSessions);
  }

  unregisterSessionSocket(roomId?: string, sessionId?: string, socketId?: string) {
    if (!roomId || !sessionId || !socketId) {
      return;
    }

    const roomSessions = this.activeSessionsByRoom.get(roomId);
    if (!roomSessions) {
      return;
    }

    const current = roomSessions.get(sessionId);
    if (!current || current.socketId !== socketId) {
      return;
    }

    roomSessions.delete(sessionId);
    if (roomSessions.size === 0) {
      this.activeSessionsByRoom.delete(roomId);
    }
  }

  isActiveSessionSocket(roomId?: string, sessionId?: string, socketId?: string) {
    if (!roomId || !sessionId || !socketId) {
      return false;
    }

    return this.activeSessionsByRoom.get(roomId)?.get(sessionId)?.socketId === socketId;
  }

  async replaceExistingRoomSession(
    roomId: string,
    sessionId: string,
    nextSocketId: string
  ) {
    const existing = this.activeSessionsByRoom.get(roomId)?.get(sessionId);
    if (!existing || existing.socketId === nextSocketId) {
      return;
    }

    this.cancelPendingDisconnectCleanup(roomId, sessionId);
    this.unregisterSessionSocket(roomId, sessionId, existing.socketId);
    this.metrics.unbindRealtimeSocket(existing.socketId);

    const replacedSocket = this.server?.sockets.sockets.get(existing.socketId);
    if (!replacedSocket) {
      return;
    }

    this.invalidateReplacedSocket(replacedSocket, roomId);
  }

  scheduleDisconnectCleanup(
    roomId: string,
    sessionId: string,
    socketId?: string,
    fenceToken?: string
  ) {
    this.cancelPendingDisconnectCleanup(roomId, sessionId);
    const cleanupKey = this.disconnectCleanupKey(roomId, sessionId);
    const timeoutId = setTimeout(() => {
      this.pendingDisconnectCleanupTimers.delete(cleanupKey);
      void this.finalizePeerDisconnect(roomId, sessionId, socketId, fenceToken);
    }, this.disconnectGracePeriodMs);
    this.pendingDisconnectCleanupTimers.set(cleanupKey, timeoutId);
  }

  cancelPendingDisconnectCleanup(roomId: string, sessionId: string) {
    const cleanupKey = this.disconnectCleanupKey(roomId, sessionId);
    const timeoutId = this.pendingDisconnectCleanupTimers.get(cleanupKey);
    if (!timeoutId) {
      return;
    }

    clearTimeout(timeoutId);
    this.pendingDisconnectCleanupTimers.delete(cleanupKey);
  }

  async finalizePeerDisconnect(
    roomId: string,
    sessionId: string,
    socketId?: string,
    fenceToken?: string
  ) {
    if (this.activeSessionsByRoom.get(roomId)?.has(sessionId)) {
      return;
    }

    const ownsLease = await this.sessionLease.belongsTo(roomId, sessionId, {
      socketId,
      fenceToken
    });
    if (!ownsLease) {
      return;
    }
    await this.updateMemberPresence(roomId, sessionId, "offline");
    await this.sessionLease.delete(roomId, sessionId, {
      socketId,
      fenceToken
    });
  }

  invalidateReplacedSocket(
    socket: Socket,
    roomId: string,
    options?: {
      notifyReplaced?: boolean;
    }
  ) {
    const sessionId = socket.data.sessionId as string | undefined;
    this.sessionLease.invalidateSocket(socket.id);
    if (sessionId) {
      this.cancelPendingDisconnectCleanup(roomId, sessionId);
    }
    this.unregisterSessionSocket(roomId, sessionId, socket.id);
    this.metrics.unbindRealtimeSocket(socket.id);
    if (options?.notifyReplaced !== false) {
      socket.emit("room.session.replaced", {
        roomId,
        reason: "duplicate-session"
      });
    }
    socket.leave(roomId);
    socket.data.roomId = undefined;
    socket.data.sessionId = undefined;
    socket.data.sessionFenceToken = undefined;
    socket.data.isRealtimeAuthenticated = false;
  }

  async updateMemberPresence(
    roomId: string,
    sessionId: string,
    presenceState: "online" | "reconnecting" | "offline"
  ): Promise<boolean> {
    try {
      await this.roomService.updateMemberPresence(roomId, sessionId, presenceState);
      await this.roomRealtimePublisher.emitTopologySnapshot(roomId);
      return true;
    } catch (error) {
      this.metrics.incrementRealtimeFailure();
      this.logger.warn(
        `Unable to update realtime presence for ${roomId}/${sessionId} (${presenceState}): ${String(error)}`
      );
      return false;
    }
  }

  async rememberRecentRoom(roomId: string, sessionId: string) {
    try {
      await this.roomService.rememberRecentRoom(roomId, sessionId);
    } catch {
      noop();
    }
  }

  clearRoomState(roomId: string) {
    this.activeSessionsByRoom.delete(roomId);
    this.metrics.clearRoom(roomId);
  }

  async evictMemberSockets(roomId: string, sessionId: string) {
    this.cancelPendingDisconnectCleanup(roomId, sessionId);

    const matchingSockets: Socket[] = [];
    if (this.server) {
      for (const socket of this.server.sockets.sockets.values()) {
        if (socket.data?.roomId === roomId && socket.data?.sessionId === sessionId) {
          matchingSockets.push(socket);
        }
      }
    }

    const activeEntry = this.activeSessionsByRoom.get(roomId)?.get(sessionId);

    for (const socket of matchingSockets) {
      this.sessionLease.invalidateSocket(socket.id);
      this.unregisterSessionSocket(roomId, sessionId, socket.id);
      this.metrics.unbindRealtimeSocket(socket.id);
      await this.sessionLease.release(socket);
      socket.leave(roomId);
      socket.data.roomId = undefined;
      socket.data.sessionId = undefined;
      socket.data.sessionFenceToken = undefined;
      socket.data.isRealtimeAuthenticated = false;
    }

    if (activeEntry) {
      this.unregisterSessionSocket(roomId, sessionId, activeEntry.socketId);
      this.metrics.unbindRealtimeSocket(activeEntry.socketId);
    }

    await this.sessionLease.forceDelete?.(roomId, sessionId);
  }

  async evictRoomSockets(roomId: string) {
    const memberSessions = new Set<string>();
    const activeSessions = this.activeSessionsByRoom.get(roomId);
    if (activeSessions) {
      for (const sessionId of activeSessions.keys()) {
        memberSessions.add(sessionId);
      }
    }
    if (this.server) {
      for (const socket of this.server.sockets.sockets.values()) {
        if (socket.data?.roomId === roomId) {
          const sessionId = socket.data?.sessionId as string | undefined;
          if (sessionId) {
            memberSessions.add(sessionId);
          } else {
            this.sessionLease.invalidateSocket(socket.id);
            this.metrics.unbindRealtimeSocket(socket.id);
            socket.leave(roomId);
            socket.data.roomId = undefined;
            socket.data.isRealtimeAuthenticated = false;
          }
        }
      }
    }

    for (const sessionId of memberSessions) {
      await this.evictMemberSockets(roomId, sessionId);
    }
    this.clearRoomState(roomId);
  }

  dispose() {
    for (const timer of this.pendingDisconnectCleanupTimers.values()) {
      clearTimeout(timer);
    }
    this.pendingDisconnectCleanupTimers.clear();
    this.activeSessionsByRoom.clear();
  }

  private disconnectCleanupKey(roomId: string, sessionId: string) {
    return `${roomId}:${sessionId}`;
  }
}

function noop() {}
