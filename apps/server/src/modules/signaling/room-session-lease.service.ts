import { Injectable, Logger } from "@nestjs/common";
import { WsException } from "@nestjs/websockets";
import type { Socket } from "socket.io";
import { RedisService } from "../../infra/redis/redis.service";
import { RoomRealtimeBroadcaster } from "../realtime/room-realtime.broadcaster";

export type SessionLease = {
  instanceId?: string;
  roomId?: string;
  sessionId?: string;
  socketId?: string;
  fenceToken?: string;
};

type SocketLeaseCheckResult = "owned" | "missing" | "replaced" | "unavailable";

type VerifiedSocketLease = {
  identity: string;
  expiresAtMs: number;
};

@Injectable()
export class RoomSessionLeaseService {
  private readonly logger = new Logger(RoomSessionLeaseService.name);
  private readonly roomLockTtlMs = 30_000;
  private readonly roomLockWaitMs = 3_000;
  private readonly socketLeaseVerificationTtlMs = 1_000;
  private readonly maxVerifiedSocketLeases = 2_048;
  private readonly verifiedSocketLeases = new Map<string, VerifiedSocketLease>();
  private readonly socketLeaseChecksInFlight = new Map<string, Promise<SocketLeaseCheckResult>>();
  readonly sessionLeaseTtlMs = 180_000;

  constructor(
    private readonly redisService: RedisService,
    private readonly roomRealtimeBroadcaster: RoomRealtimeBroadcaster
  ) {}

  key(roomId: string, sessionId: string) {
    return `soqaro:realtime-session:${roomId}:${sessionId}`;
  }

  async forceDelete(roomId: string, sessionId: string) {
    try {
      const redisWithDelete = this.redisService as RedisService & {
        delete?: (key: string) => Promise<void>;
      };
      if (typeof redisWithDelete.delete === "function") {
        await redisWithDelete.delete(this.key(roomId, sessionId));
      }
    } catch {
      // Lease expiry is the fallback cleanup path.
    }
  }

  async claim(
    roomId: string,
    sessionId: string,
    socketId: string,
    fenceToken: string
  ) {
    return this.withRoomLock(roomId, async () => {
      try {
        const previous = await this.redisService.claimJsonLease(
          this.key(roomId, sessionId),
          {
            instanceId: this.roomRealtimeBroadcaster.instanceId,
            roomId,
            sessionId,
            socketId,
            fenceToken
          },
          this.sessionLeaseTtlMs
        );
        this.rememberSocketLease(roomId, sessionId, socketId, fenceToken);
        if (
          previous &&
          typeof previous === "object" &&
          typeof (previous as SessionLease).socketId === "string" &&
          (previous as SessionLease).socketId !== socketId
        ) {
          this.invalidateSocket((previous as SessionLease).socketId);
        }
        if (!previous || typeof previous !== "object") {
          return null;
        }
        return previous as SessionLease;
      } catch (error) {
        if (isStrictRealtimeCoordination()) {
          throw error;
        }
        return null;
      }
    });
  }

  async assert(client: Socket) {
    const result = await this.checkSocketLease(client);
    if (result === "replaced") {
      throw new WsException("Realtime session was replaced.");
    }
    if (result === "missing") {
      throw new WsException("Realtime session lease is missing.");
    }
    if (result === "unavailable") {
      throw new WsException("Realtime session coordination is unavailable.");
    }
  }

  async renew(client: Socket) {
    return (await this.renewSocketLease(client)) === "renewed";
  }

  async renewSocketLease(
    client: Socket
  ): Promise<"renewed" | "missing" | "replaced" | "unavailable"> {
    const roomId = client.data.roomId as string;
    const sessionId = client.data.sessionId as string;
    const fenceToken = client.data.sessionFenceToken as string;
    try {
      const renewed = await this.redisService.renewJsonLeaseIfValue(
        this.key(roomId, sessionId),
        {
          instanceId: this.roomRealtimeBroadcaster.instanceId,
          roomId,
          sessionId,
          socketId: client.id,
          fenceToken
        },
        this.sessionLeaseTtlMs
      );
      if (renewed) {
        this.rememberSocketLease(roomId, sessionId, client.id, fenceToken);
        return "renewed";
      }

      this.invalidateSocket(client.id);
      const existingLease = await this.redisService.getJson<{
        socketId?: string;
        fenceToken?: string;
      }>(this.key(roomId, sessionId));
      if (!existingLease) {
        return "missing";
      }
      return "replaced";
    } catch {
      this.invalidateSocket(client.id);
      return isStrictRealtimeCoordination() ? "unavailable" : "renewed";
    }
  }

  async release(client: Socket) {
    const roomId = client.data.roomId as string | undefined;
    const sessionId = client.data.sessionId as string | undefined;
    const fenceToken = client.data.sessionFenceToken as string | undefined;
    if (!roomId || !sessionId || !fenceToken) {
      return;
    }
    this.invalidateSocket(client.id);
    try {
      await this.redisService.deleteJsonIfValue(this.key(roomId, sessionId), {
        instanceId: this.roomRealtimeBroadcaster.instanceId,
        roomId,
        sessionId,
        socketId: client.id,
        fenceToken
      });
    } catch {
      // Lease expiry is the fallback cleanup path.
    }
  }

  async belongsTo(
    roomId: string,
    sessionId: string,
    expected?: { socketId?: string; fenceToken?: string }
  ) {
    try {
      const lease = await this.redisService.getJson<{
        socketId?: string;
        fenceToken?: string;
      }>(this.key(roomId, sessionId));
      if (!lease) {
        return !isStrictRealtimeCoordination();
      }
      return (
        (!expected?.socketId || lease.socketId === expected.socketId) &&
        (!expected?.fenceToken || lease.fenceToken === expected.fenceToken)
      );
    } catch {
      return !isStrictRealtimeCoordination();
    }
  }

  async delete(
    roomId: string,
    sessionId: string,
    expected?: { socketId?: string; fenceToken?: string }
  ) {
    if (!expected?.socketId || !expected.fenceToken) {
      return false;
    }

    this.invalidateSocket(expected.socketId);

    try {
      return await this.redisService.deleteJsonIfValue(this.key(roomId, sessionId), {
        instanceId: this.roomRealtimeBroadcaster.instanceId,
        roomId,
        sessionId,
        socketId: expected.socketId,
        fenceToken: expected.fenceToken
      });
    } catch {
      return false;
    }
  }

  async rollback(
    roomId: string,
    sessionId: string,
    previousLease: SessionLease | null,
    currentClaim: { socketId: string; fenceToken: string }
  ) {
    if (!previousLease) {
      return this.delete(roomId, sessionId, currentClaim);
    }

    this.invalidateSocket(currentClaim.socketId);

    return this.withRoomLock(roomId, async () => {
      try {
        const restored = await this.redisService.restoreJsonLeaseIfValue(
          this.key(roomId, sessionId),
          {
            instanceId: this.roomRealtimeBroadcaster.instanceId,
            roomId,
            sessionId,
            socketId: currentClaim.socketId,
            fenceToken: currentClaim.fenceToken
          },
          previousLease,
          this.sessionLeaseTtlMs
        );
        if (restored && previousLease.socketId && previousLease.fenceToken) {
          this.rememberSocketLease(
            roomId,
            sessionId,
            previousLease.socketId,
            previousLease.fenceToken
          );
        }
        return restored;
      } catch (error) {
        this.logger.warn(
          `Failed to rollback session lease: ${error instanceof Error ? error.message : String(error)}`
        );
        return false;
      }
    });
  }

  async socketOwnsLease(socket: Socket) {
    return (await this.checkSocketLease(socket)) === "owned";
  }

  invalidateSocket(socketId?: string) {
    if (!socketId) {
      return;
    }
    this.verifiedSocketLeases.delete(socketId);
    for (const key of this.socketLeaseChecksInFlight.keys()) {
      if (key.startsWith(`${socketId}:`)) {
        this.socketLeaseChecksInFlight.delete(key);
      }
    }
  }

  async checkSocketLease(socket: Socket): Promise<SocketLeaseCheckResult> {
    const roomId = socket.data.roomId as string | undefined;
    const sessionId = socket.data.sessionId as string | undefined;
    const fenceToken = socket.data.sessionFenceToken as string | undefined;
    if (!roomId || !sessionId || !fenceToken) {
      return "owned";
    }

    const identity = this.socketLeaseIdentity(roomId, sessionId, socket.id, fenceToken);
    const cached = this.verifiedSocketLeases.get(socket.id);
    if (cached?.identity === identity && cached.expiresAtMs > Date.now()) {
      return "owned";
    }
    if (cached) {
      this.verifiedSocketLeases.delete(socket.id);
    }

    const inFlightKey = `${socket.id}:${identity}`;
    const currentCheck = this.socketLeaseChecksInFlight.get(inFlightKey);
    if (currentCheck) {
      return currentCheck;
    }

    const check = (async (): Promise<SocketLeaseCheckResult> => {
      try {
        const lease = await this.redisService.getJson<{
          socketId?: string;
          fenceToken?: string;
        }>(this.key(roomId, sessionId));
        if (!lease) {
          return isStrictRealtimeCoordination() ? "missing" : "owned";
        }
        if (lease.socketId !== socket.id || lease.fenceToken !== fenceToken) {
          return "replaced";
        }
        return "owned";
      } catch {
        return isStrictRealtimeCoordination() ? "unavailable" : "owned";
      }
    })();
    this.socketLeaseChecksInFlight.set(inFlightKey, check);
    try {
      const result = await check;
      if (
        result === "owned" &&
        this.socketLeaseChecksInFlight.get(inFlightKey) === check &&
        socket.data.roomId === roomId &&
        socket.data.sessionId === sessionId &&
        socket.data.sessionFenceToken === fenceToken
      ) {
        this.rememberSocketLease(roomId, sessionId, socket.id, fenceToken);
      }
      return result;
    } finally {
      if (this.socketLeaseChecksInFlight.get(inFlightKey) === check) {
        this.socketLeaseChecksInFlight.delete(inFlightKey);
      }
    }
  }

  private rememberSocketLease(
    roomId: string,
    sessionId: string,
    socketId: string,
    fenceToken: string
  ) {
    const now = Date.now();
    if (this.verifiedSocketLeases.size >= this.maxVerifiedSocketLeases) {
      for (const [cachedSocketId, cachedLease] of this.verifiedSocketLeases) {
        if (cachedLease.expiresAtMs <= now) {
          this.verifiedSocketLeases.delete(cachedSocketId);
        }
      }
      if (this.verifiedSocketLeases.size >= this.maxVerifiedSocketLeases) {
        const oldestSocketId = this.verifiedSocketLeases.keys().next().value;
        if (typeof oldestSocketId === "string") {
          this.verifiedSocketLeases.delete(oldestSocketId);
        }
      }
    }
    this.verifiedSocketLeases.set(socketId, {
      identity: this.socketLeaseIdentity(roomId, sessionId, socketId, fenceToken),
      expiresAtMs: now + this.socketLeaseVerificationTtlMs
    });
  }

  private socketLeaseIdentity(
    roomId: string,
    sessionId: string,
    socketId: string,
    fenceToken: string
  ) {
    return `${roomId}:${sessionId}:${socketId}:${fenceToken}`;
  }

  private async withRoomLock<T>(roomId: string, operation: () => Promise<T>) {
    const redis = this.redisService as RedisService & {
      acquireLock?: (key: string, ttlMs: number) => Promise<string | null>;
      releaseLock?: (key: string, token: string) => Promise<boolean>;
      isAvailable?: () => boolean;
    };
    if (
      typeof redis.acquireLock !== "function" ||
      typeof redis.releaseLock !== "function" ||
      typeof redis.isAvailable !== "function"
    ) {
      if (isStrictRealtimeCoordination()) {
        throw new WsException("Realtime session coordination is unavailable.");
      }
      return operation();
    }
    if (!redis.isAvailable()) {
      if (isStrictRealtimeCoordination()) {
        throw new WsException("Realtime session coordination is unavailable.");
      }
      return operation();
    }

    const lockKey = `soqaro:lock:room:${roomId}`;
    const deadline = Date.now() + this.roomLockWaitMs;
    let token: string | null = null;
    while (!token && Date.now() < deadline) {
      token = await redis.acquireLock(lockKey, this.roomLockTtlMs);
      if (!token) {
        await delay(20);
      }
    }
    if (!token) {
      throw new WsException("Realtime session coordination is busy.");
    }

    try {
      return await operation();
    } finally {
      await redis.releaseLock(lockKey, token).catch((error) => {
        this.logger.warn(`Unable to release session lease lock ${roomId}: ${String(error)}`);
      });
    }
  }
}

function delay(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

function isStrictRealtimeCoordination() {
  return process.env.NODE_ENV === "production";
}
