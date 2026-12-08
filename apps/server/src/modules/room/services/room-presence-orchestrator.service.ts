import { Injectable, Logger } from "@nestjs/common";
import type { RoomMember } from "@soqaro/shared";
import type { RoomRecord } from "../room.types";
import { assertMember, incrementPresenceRevision, incrementRoomRevision } from "../room-mutation";
import { RoomActivityService } from "./room-activity.service";
import { RoomPlaybackService } from "./room-playback.service";
import { RoomPresenceService } from "./room-presence.service";
import { RoomRecordRepository } from "../repositories/room-record.repository";
import { RedisService } from "../../../infra/redis/redis.service";

@Injectable()
export class RoomPresenceOrchestratorService {
  private readonly logger = new Logger(RoomPresenceOrchestratorService.name);
  private readonly roomLockTtlMs = 30_000;
  private readonly roomLockWaitMs = 3_000;
  private readonly presenceOperationAttempts = 3;
  private readonly presenceUpdateChains = new Map<string, Promise<void>>();

  constructor(
    private readonly roomRecordRepository: RoomRecordRepository,
    private readonly roomPresenceService: RoomPresenceService,
    private readonly roomPlaybackService: RoomPlaybackService,
    private readonly roomActivityService: RoomActivityService,
    private readonly redis: RedisService
  ) {}

  updateMemberPresence(
    roomId: string,
    sessionId: string,
    presenceState: RoomMember["presenceState"]
  ) {
    return this.enqueuePresenceUpdate(roomId, sessionId, async () => {
      const record = await this.roomRecordRepository.getRoomRecord(roomId);
      assertMember(record, sessionId);
      return this.applyMemberPresenceUpdate(record, roomId, sessionId, presenceState);
    });
  }

  refreshRealtimePresence(
    roomId: string,
    sessionId: string
  ): Promise<{ room: RoomRecord["room"] | null; changed: boolean }> {
    return this.enqueuePresenceRenewal(roomId, sessionId).then(async (renewed) => {
      if (renewed) {
        return { room: null, changed: false };
      }
      return this.enqueuePresenceUpdate(roomId, sessionId, async () => {
        const record = await this.roomRecordRepository.getRoomRecord(roomId);
        assertMember(record, sessionId);
        const presenceSnapshot = await this.roomPresenceService.getPresenceSnapshot(
          roomId,
          record.room.members
        );
        const currentPresence = presenceSnapshot.get(sessionId) ?? {
          presenceState: "offline" as const
        };

        if (currentPresence.presenceState === "online") {
          await this.roomPresenceService.setOnline(roomId, sessionId);
          await this.roomActivityService.startOrTouch(sessionId, record.room);
          return {
            room: record.room,
            changed: false
          };
        }

        return {
          room: await this.applyMemberPresenceUpdate(
            record,
            roomId,
            sessionId,
            "online",
            currentPresence
          ),
          changed: true
        };
      });
    });
  }

  private enqueuePresenceRenewal(roomId: string, sessionId: string) {
    const run = async (): Promise<boolean> => {
      try {
        const current = await this.roomPresenceService.getPresenceFor(roomId, sessionId);
        if (!current || current.presenceState !== "online") {
          return false;
        }
        await this.roomPresenceService.setOnline(roomId, sessionId);
        await this.roomActivityService.touchThrottled(sessionId, roomId);
        return true;
      } catch {
        return false;
      }
    };
    const key = roomId;
    const previous = this.presenceUpdateChains.get(key) ?? Promise.resolve();
    const result = previous.catch(() => undefined).then(run);
    const settled = result.then(
      () => undefined,
      () => undefined
    );
    this.presenceUpdateChains.set(key, settled);
    void settled.finally(() => {
      if (this.presenceUpdateChains.get(key) === settled) {
        this.presenceUpdateChains.delete(key);
      }
    });
    return result;
  }

  enqueuePresenceUpdate<T>(
    roomId: string,
    _sessionId: string,
    operation: () => Promise<T>
  ) {
    const key = roomId;
    const previous = this.presenceUpdateChains.get(key) ?? Promise.resolve();
    const result = previous
      .catch(() => undefined)
      .then(() => this.withRoomLock(roomId, () => this.runWithRetry(roomId, operation)));
    const settled = result.then(
      () => undefined,
      () => undefined
    );
    this.presenceUpdateChains.set(key, settled);
    void settled.finally(() => {
      if (this.presenceUpdateChains.get(key) === settled) {
        this.presenceUpdateChains.delete(key);
      }
    });
    return result;
  }

  private async runWithRetry<T>(roomId: string, operation: () => Promise<T>) {
    let lastError: unknown;
    for (let attempt = 1; attempt <= this.presenceOperationAttempts; attempt += 1) {
      try {
        return await operation();
      } catch (error) {
        lastError = error;
        if (!isRevisionConflict(error) || attempt === this.presenceOperationAttempts) {
          throw error;
        }
        this.logger.warn(
          `Retrying presence mutation for room ${roomId} after revision conflict (attempt ${attempt}).`
        );
        await delay(25 * attempt);
      }
    }
    throw lastError instanceof Error ? lastError : new Error("Presence mutation failed.");
  }

  private async withRoomLock<T>(roomId: string, operation: () => Promise<T>) {
    const redis = this.redis as RedisService & {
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
        throw new Error("Realtime coordination is unavailable.");
      }
      return operation();
    }
    if (!redis.isAvailable()) {
      if (isStrictRealtimeCoordination()) {
        throw new Error("Realtime coordination is unavailable.");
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
      throw new Error("Room state is busy; retry presence update.");
    }

    try {
      return await operation();
    } finally {
      await redis.releaseLock(lockKey, token).catch((error) => {
        this.logger.warn(`Unable to release room presence lock ${roomId}: ${String(error)}`);
      });
    }
  }

  private async applyMemberPresenceUpdate(
    record: RoomRecord,
    roomId: string,
    sessionId: string,
    presenceState: RoomMember["presenceState"],
    knownPresence?: { presenceState: RoomMember["presenceState"] }
  ) {
    const currentPresence =
      knownPresence ??
      (await this.roomPresenceService.getPresenceSnapshot(roomId, record.room.members)).get(
        sessionId
      ) ?? {
        presenceState: "offline" as const
      };

    if (currentPresence.presenceState === presenceState) {
      if (presenceState === "online") {
        await this.roomPresenceService.setOnline(roomId, sessionId);
        await this.roomActivityService.startOrTouch(sessionId, record.room);
      } else if (presenceState === "reconnecting") {
        await this.roomPresenceService.setReconnecting(roomId, sessionId);
      } else {
        await this.roomPresenceService.clear(roomId, sessionId);
        await this.roomActivityService.stop(sessionId, roomId, record.room);
      }
      return record.room;
    }

    if (presenceState === "online") {
      await this.roomPresenceService.setOnline(roomId, sessionId);
      await this.roomActivityService.startOrTouch(sessionId, record.room);
    } else if (presenceState === "reconnecting") {
      await this.roomPresenceService.setReconnecting(roomId, sessionId);
    } else {
      await this.roomPresenceService.clear(roomId, sessionId);
    }

    if (presenceState === "offline") {
      const activePresence = await this.roomPresenceService.getActivePresence(
        roomId,
        record.room.members
      );
      const hasOtherOnlineMember = [...activePresence].some((id) => id !== sessionId);
      this.roomPlaybackService.pauseIfRoomEmpty(record, hasOtherOnlineMember);
      await this.roomActivityService.stop(sessionId, roomId, record.room);
    }

    incrementPresenceRevision(record.room);
    incrementRoomRevision(record.room);
    await this.roomRecordRepository.persistRecord(record);
    return record.room;
  }
}

function isRevisionConflict(error: unknown) {
  return error instanceof Error && error.message === "Room state revision conflict.";
}

function delay(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

function isStrictRealtimeCoordination() {
  return process.env.NODE_ENV === "production";
}
