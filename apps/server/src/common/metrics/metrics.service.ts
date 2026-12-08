import { Injectable } from "@nestjs/common";

type CounterName = "realtimeFailures" | "playbackConflicts";

@Injectable()
export class MetricsService {
  private readonly socketRooms = new Map<string, string>();
  private readonly roomSockets = new Map<string, Set<string>>();
  private readonly counters: Record<CounterName, number> = {
    realtimeFailures: 0,
    playbackConflicts: 0
  };

  bindRealtimeSocket(socketId: string, roomId: string) {
    this.unbindRealtimeSocket(socketId);
    this.socketRooms.set(socketId, roomId);
    const sockets = this.roomSockets.get(roomId) ?? new Set<string>();
    sockets.add(socketId);
    this.roomSockets.set(roomId, sockets);
  }

  unbindRealtimeSocket(socketId: string) {
    const roomId = this.socketRooms.get(socketId);
    if (!roomId) {
      return;
    }

    this.socketRooms.delete(socketId);
    const sockets = this.roomSockets.get(roomId);
    sockets?.delete(socketId);
    if (sockets && sockets.size === 0) {
      this.roomSockets.delete(roomId);
    }
  }

  clearRoom(roomId: string) {
    const sockets = this.roomSockets.get(roomId);
    if (!sockets) {
      return;
    }

    for (const socketId of sockets) {
      this.socketRooms.delete(socketId);
    }
    this.roomSockets.delete(roomId);
  }

  incrementRealtimeFailure() {
    this.counters.realtimeFailures += 1;
  }

  incrementPlaybackConflict() {
    this.counters.playbackConflicts += 1;
  }

  snapshot() {
    return {
      wsConnections: this.socketRooms.size,
      activeRooms: this.roomSockets.size,
      ...this.counters
    };
  }

  renderPrometheus(input: {
    prismaAvailable: boolean;
    redisAvailable: boolean;
  }) {
    const snapshot = this.snapshot();
    return [
      "# HELP soqaro_ws_connections Active Socket.IO room-bound connections.",
      "# TYPE soqaro_ws_connections gauge",
      `soqaro_ws_connections ${snapshot.wsConnections}`,
      "# HELP soqaro_active_rooms Rooms with at least one active realtime socket.",
      "# TYPE soqaro_active_rooms gauge",
      `soqaro_active_rooms ${snapshot.activeRooms}`,
      "# HELP soqaro_realtime_failures_total Realtime operations rejected because Redis/realtime sync was unavailable.",
      "# TYPE soqaro_realtime_failures_total counter",
      `soqaro_realtime_failures_total ${snapshot.realtimeFailures}`,
      "# HELP soqaro_playback_conflicts_total Playback control requests rejected due to version conflicts.",
      "# TYPE soqaro_playback_conflicts_total counter",
      `soqaro_playback_conflicts_total ${snapshot.playbackConflicts}`,
      "# HELP soqaro_prisma_available Prisma database availability, 1 for up and 0 for down.",
      "# TYPE soqaro_prisma_available gauge",
      `soqaro_prisma_available ${input.prismaAvailable ? 1 : 0}`,
      "# HELP soqaro_redis_available Redis availability, 1 for up and 0 for down.",
      "# TYPE soqaro_redis_available gauge",
      `soqaro_redis_available ${input.redisAvailable ? 1 : 0}`,
      ""
    ].join("\n");
  }
}
