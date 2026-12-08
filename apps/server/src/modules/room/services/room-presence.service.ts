import type { RoomMember } from "@soqaro/shared";
import { RedisService } from "../../../infra/redis/redis.service";

type PresenceState = RoomMember["presenceState"];

type PresenceEntry = {
  presenceState: PresenceState;
  expiresAt: number;
};

type StoredPresenceEntry = {
  presenceState: PresenceState;
};

export const realtimePresenceTtlSeconds = 180;

export class RoomPresenceService {
  constructor(
    private readonly redis: RedisService,
    private readonly inMemoryPresence: Map<string, Map<string, PresenceEntry>>,
    private readonly presenceTtlSeconds: number
  ) {}

  async setOnline(roomId: string, sessionId: string) {
    await this.setPresence(roomId, sessionId, {
      presenceState: "online"
    });
  }

  async setReconnecting(roomId: string, sessionId: string) {
    await this.setPresence(roomId, sessionId, {
      presenceState: "reconnecting"
    });
  }

  async clear(roomId: string, sessionId: string) {
    this.deleteInMemoryPresence(roomId, sessionId);
    await this.redis.delete(this.realtimePresenceKey(roomId, sessionId));
  }

  async getPresenceSnapshot(roomId: string, members: RoomMember[]) {
    this.pruneExpiredInMemoryPresence(roomId);

    const presence = new Map<string, StoredPresenceEntry>();
    const roomPresence = this.inMemoryPresence.get(roomId);

    for (const member of members) {
      const localPresence = roomPresence?.get(member.id);
      if (localPresence && localPresence.expiresAt > Date.now()) {
        presence.set(member.id, {
          presenceState: localPresence.presenceState
        });
      }
    }

    const redisWithAvailability = this.redis as RedisService & {
      isAvailable?: () => boolean;
    };
    if (
      typeof redisWithAvailability.isAvailable === "function" &&
      !redisWithAvailability.isAvailable()
    ) {
      return presence;
    }

    const presenceKeys = members.map((member) =>
      this.realtimePresenceKey(roomId, member.id)
    );
    const redisWithBatchRead = this.redis as RedisService & {
      getStrings?: (keys: string[]) => Promise<Array<string | null>>;
    };
    let rawValues: Array<string | null>;
    try {
      rawValues = redisWithBatchRead.getStrings
        ? await redisWithBatchRead.getStrings(presenceKeys)
        : await Promise.all(presenceKeys.map((key) => this.redis.getString(key)));
    } catch {
      return presence;
    }
    const redisPresence = members.map((member, index) => ({
      memberId: member.id,
      rawValue: rawValues[index] ?? null
    }));

    for (const entry of redisPresence) {
      const parsed = this.parseStoredPresence(entry.rawValue);
      if (!parsed) {
        continue;
      }

      presence.set(entry.memberId, parsed);
      this.setInMemoryPresence(roomId, entry.memberId, parsed);
    }

    return presence;
  }

  async getPresenceFor(roomId: string, sessionId: string): Promise<StoredPresenceEntry | null> {
    this.pruneExpiredInMemoryPresence(roomId);
    const localPresence = this.inMemoryPresence.get(roomId)?.get(sessionId);
    if (localPresence && localPresence.expiresAt > Date.now()) {
      return { presenceState: localPresence.presenceState };
    }

    const redisWithAvailability = this.redis as RedisService & {
      isAvailable?: () => boolean;
    };
    if (
      typeof redisWithAvailability.isAvailable === "function" &&
      !redisWithAvailability.isAvailable()
    ) {
      return null;
    }

    try {
      const rawValue = await this.redis.getString(this.realtimePresenceKey(roomId, sessionId));
      const parsed = this.parseStoredPresence(rawValue);
      if (parsed) {
        this.setInMemoryPresence(roomId, sessionId, parsed);
      }
      return parsed;
    } catch {
      return null;
    }
  }

  async getActivePresence(roomId: string, members: RoomMember[]) {
    const presence = await this.getPresenceSnapshot(roomId, members);
    const activePresence = new Set<string>();

    for (const [memberId, entry] of presence.entries()) {
      if (entry.presenceState === "online") {
        activePresence.add(memberId);
      }
    }

    return activePresence;
  }

  private async setPresence(
    roomId: string,
    sessionId: string,
    entry: StoredPresenceEntry
  ) {
    this.setInMemoryPresence(roomId, sessionId, entry);
    await this.redis.setString(
      this.realtimePresenceKey(roomId, sessionId),
      JSON.stringify(entry),
      this.presenceTtlSeconds
    );
  }

  private parseStoredPresence(rawValue: string | null): StoredPresenceEntry | null {
    if (!rawValue) {
      return null;
    }

    try {
      const parsed = JSON.parse(rawValue) as Partial<StoredPresenceEntry>;
      return {
        presenceState:
          parsed.presenceState === "online" ||
          parsed.presenceState === "reconnecting" ||
          parsed.presenceState === "offline"
            ? parsed.presenceState
            : "online"
      };
    } catch {
      return {
        presenceState: "online"
      };
    }
  }

  private setInMemoryPresence(roomId: string, sessionId: string, entry: StoredPresenceEntry) {
    const roomPresence = this.inMemoryPresence.get(roomId) ?? new Map();
    roomPresence.set(sessionId, {
      presenceState: entry.presenceState,
      expiresAt: Date.now() + this.presenceTtlSeconds * 1000
    });
    this.inMemoryPresence.set(roomId, roomPresence);
  }

  private deleteInMemoryPresence(roomId: string, sessionId: string) {
    const roomPresence = this.inMemoryPresence.get(roomId);
    if (!roomPresence) {
      return;
    }

    roomPresence.delete(sessionId);
    if (roomPresence.size === 0) {
      this.inMemoryPresence.delete(roomId);
    }
  }

  private pruneExpiredInMemoryPresence(roomId: string) {
    const roomPresence = this.inMemoryPresence.get(roomId);
    if (!roomPresence) {
      return;
    }

    for (const [sessionId, presence] of roomPresence.entries()) {
      if (presence.expiresAt <= Date.now()) {
        roomPresence.delete(sessionId);
      }
    }

    if (roomPresence.size === 0) {
      this.inMemoryPresence.delete(roomId);
    }
  }

  private realtimePresenceKey(roomId: string, sessionId: string) {
    return `soqaro:presence:${roomId}:${sessionId}`;
  }
}
