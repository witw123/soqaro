import type { Room } from "@soqaro/shared";
import { RoomRecordRepository } from "./room-record.repository";
import { normalizeRoomRecord, type RoomRecord } from "../room.types";

function createRoomRecord(roomRevision: number): RoomRecord {
  const room: Room = {
    id: "room_1",
    hostId: "host_1",
    joinCode: "ABC123",
    visibility: "public",
    roomType: "interactive",
    radioAutopilot: { enabled: false },
    members: [
      {
        id: "host_1",
        nickname: "Host",
        role: "host",
        joinedAt: "2026-01-01T00:00:00.000Z",
        presenceState: "offline"
      }
    ],
    presenceRevision: 0,
    roomRevision,
    playback: {
      status: "paused",
      currentTrackId: null,
      currentQueueItemId: null,
      positionMs: 0,
      startedAt: null,
      queueVersion: 1,
      playbackRevision: 1,
      mediaEpoch: 0
    }
  };

  return {
    room,
    tracks: [],
    queue: []
  };
}

function createRedisMock() {
  return {
    addToSet: jest.fn(),
    delete: jest.fn(),
    getSetMembers: jest.fn(async (): Promise<string[]> => []),
    getJson: jest.fn(),
    getString: jest.fn(),
    removeFromSet: jest.fn(),
    setJson: jest.fn(),
    setString: jest.fn()
  };
}

describe("RoomRecordRepository", () => {
  it("does not rewrite every member recent-room key on room state updates", async () => {
    const prisma = {
      isAvailable: jest.fn(() => false)
    };
    const redis = {
      ...createRedisMock(),
      setJsonIfRevisionMatches: jest.fn(async () => true)
    };
    const repository = new RoomRecordRepository(
      new Map(),
      prisma as never,
      redis as never,
      "soqaro:rooms",
      60,
      60
    );

    await repository.persistRecord(createRoomRecord(1));

    // persistRecord 只写一次 joinCode 键(现为 roomId 字符串),不改写任何 recent-room key。
    expect(redis.setString).toHaveBeenCalledTimes(1);
    expect(redis.setString).toHaveBeenCalledWith("soqaro:join-code:ABC123", "room_1", 60);
  });
  it("resolves rooms by join code through the slimmed roomId cache in redis-only mode", async () => {
    const prisma = { isAvailable: jest.fn(() => false) };
    const redisStore = new Map<string, string>();
    const redis = {
      ...createRedisMock(),
      setJsonIfRevisionMatches: jest.fn(async (_key: string, value: unknown) => {
        const record = value as RoomRecord;
        redisStore.set(`soqaro:room:${record.room.id}`, JSON.stringify(value));
        return true;
      }),
      setString: jest.fn(async (key: string, value: string) => {
        redisStore.set(key, value);
      }),
      getString: jest.fn(async (key: string) => redisStore.get(key) ?? null),
      getJson: jest.fn(async (key: string) => {
        const raw = redisStore.get(key);
        return raw ? JSON.parse(raw) : null;
      })
    };
    const repository = new RoomRecordRepository(
      new Map(),
      prisma as never,
      redis as never,
      "soqaro:rooms",
      60,
      60
    );

    // joinCode 缓存写的是 roomId 字符串,不是全量 JSON
    await repository.persistRecord(createRoomRecord(1));
    expect(redis.setString).toHaveBeenCalledWith("soqaro:join-code:ABC123", "room_1", 60);

    const room = await repository.findByJoinCode("abc123");
    expect(room.id).toBe("room_1");
  });

  it("rejects stale Redis-only writes before refreshing cache projections", async () => {
    const prisma = {
      isAvailable: jest.fn(() => false)
    };
    const redis = {
      ...createRedisMock(),
      setJsonIfRevisionMatches: jest.fn(async () => false)
    };
    const rooms = new Map<string, RoomRecord>();
    const repository = new RoomRecordRepository(
      rooms,
      prisma as never,
      redis as never,
      "soqaro:rooms",
      60,
      60
    );

    await expect(repository.persistRecord(createRoomRecord(2))).rejects.toThrow(
      "Room state revision conflict."
    );

    expect(redis.setJsonIfRevisionMatches).toHaveBeenCalledWith(
      "soqaro:room:room_1",
      expect.any(Object),
      1,
      60
    );
    expect(redis.addToSet).not.toHaveBeenCalled();
    expect(rooms.has("room_1")).toBe(false);
  });

  it("rejects same-revision database writes before refreshing caches", async () => {
    const storedRoomRevision = 2;
    const prisma = {
      isAvailable: jest.fn(() => true),
      roomState: {
        findUnique: jest.fn(async () => ({ id: "room_1" })),
        create: jest.fn(),
        updateMany: jest.fn(async (input: { where: { roomRevision: number } }) => ({
          count: storedRoomRevision === input.where.roomRevision ? 1 : 0
        }))
      }
    };
    const redis = createRedisMock();
    const rooms = new Map<string, RoomRecord>();
    const repository = new RoomRecordRepository(
      rooms,
      prisma as never,
      redis as never,
      "soqaro:rooms",
      60,
      60
    );

    await expect(repository.persistRecord(createRoomRecord(storedRoomRevision))).rejects.toThrow(
      "Room state revision conflict."
    );

    expect(redis.addToSet).not.toHaveBeenCalled();
    expect(redis.setJson).not.toHaveBeenCalled();
    expect(redis.setString).not.toHaveBeenCalled();
    expect(rooms.has("room_1")).toBe(false);
  });

  it("keeps the in-memory record unchanged when a persisted clone fails to save", async () => {
    const storedRoomRevision = 1;
    const existingRecord = createRoomRecord(storedRoomRevision);
    const rooms = new Map<string, RoomRecord>([[existingRecord.room.id, existingRecord]]);
    const prisma = {
      isAvailable: jest.fn(() => true),
      roomState: {
        findUnique: jest.fn(async () => ({ id: "room_1" })),
        create: jest.fn(),
        updateMany: jest.fn(async () => ({ count: 0 }))
      }
    };
    const redis = createRedisMock();
    const repository = new RoomRecordRepository(
      rooms,
      prisma as never,
      redis as never,
      "soqaro:rooms",
      60,
      60
    );

    const workingCopy = await repository.getRoomRecord("room_1");
    workingCopy.queue.push({
      id: "queue_1",
      trackId: "track_1",
      requestedBy: "Host",
      requestedById: "host_1",
      source: "manual",
      sourceSeedTrackId: null,
      position: 0,
      createdAt: "2026-01-01T00:00:00.000Z"
    });
    workingCopy.room.roomRevision = 2;

    await expect(repository.persistRecord(workingCopy)).rejects.toThrow(
      "Room state revision conflict."
    );

    expect(rooms.get("room_1")?.queue).toHaveLength(0);
    expect(rooms.get("room_1")?.room.roomRevision).toBe(storedRoomRevision);
  });

  it("rejects a unique-create race when the retry update does not write a newer revision", async () => {
    const prisma = {
      isAvailable: jest.fn(() => true),
      roomState: {
        findUnique: jest.fn(async () => null),
        create: jest.fn(async () => {
          const error = new Error("Unique constraint failed");
          Object.assign(error, { code: "P2002" });
          throw error;
        }),
        updateMany: jest.fn(async () => ({ count: 0 }))
      }
    };
    const redis = createRedisMock();
    const rooms = new Map<string, RoomRecord>();
    const repository = new RoomRecordRepository(
      rooms,
      prisma as never,
      redis as never,
      "soqaro:rooms",
      60,
      60
    );

    await expect(repository.persistRecord(createRoomRecord(1))).rejects.toThrow(
      "Room state revision conflict."
    );

    expect(prisma.roomState.updateMany).toHaveBeenCalledTimes(2);
    expect(redis.addToSet).not.toHaveBeenCalled();
    expect(rooms.has("room_1")).toBe(false);
  });

  it("keeps the in-memory record when deleting external storage fails", async () => {
    const existingRecord = createRoomRecord(1);
    const rooms = new Map<string, RoomRecord>([[existingRecord.room.id, existingRecord]]);
    const prisma = {
      isAvailable: jest.fn(() => false)
    };
    const redis = createRedisMock();
    redis.removeFromSet.mockRejectedValueOnce(new Error("Redis unavailable"));
    const repository = new RoomRecordRepository(
      rooms,
      prisma as never,
      redis as never,
      "soqaro:rooms",
      60,
      60
    );

    await expect(repository.deleteRecord(existingRecord)).rejects.toThrow("Redis unavailable");

    expect(rooms.has("room_1")).toBe(true);
  });

  it("does not resurrect a room missing from PostgreSQL", async () => {
    const existingRecord = createRoomRecord(1);
    const rooms = new Map<string, RoomRecord>([[existingRecord.room.id, existingRecord]]);
    const prisma = {
      isAvailable: jest.fn(() => true),
      roomState: {
        findUnique: jest.fn(async () => null),
        findMany: jest.fn(async () => [])
      }
    };
    const repository = new RoomRecordRepository(
      rooms,
      prisma as never,
      createRedisMock() as never,
      "soqaro:rooms",
      60,
      60
    );

    await expect(repository.getRoomRecord(existingRecord.room.id)).rejects.toThrow(
      "Room not found: room_1"
    );
    await expect(repository.listRecoverableRecords()).resolves.toEqual([]);
  });

  it("deletes the authoritative database row when Redis cleanup is unavailable", async () => {
    const existingRecord = createRoomRecord(1);
    const rooms = new Map<string, RoomRecord>([[existingRecord.room.id, existingRecord]]);
    const prisma = {
      isAvailable: jest.fn(() => true),
      roomState: {
        deleteMany: jest.fn(async () => ({ count: 1 }))
      }
    };
    const redis = createRedisMock();
    redis.removeFromSet.mockRejectedValueOnce(new Error("Redis unavailable"));
    const repository = new RoomRecordRepository(
      rooms,
      prisma as never,
      redis as never,
      "soqaro:rooms",
      60,
      60
    );

    await expect(repository.deleteRecord(existingRecord)).resolves.toBeUndefined();
    expect(prisma.roomState.deleteMany).toHaveBeenCalledWith({ where: { id: "room_1" } });
    expect(rooms.has("room_1")).toBe(false);
  });

  it("rejects stale writes for a room with a pending tombstone", async () => {
    const record = createRoomRecord(1);
    const prisma = {
      isAvailable: jest.fn(() => true),
      roomTombstone: {
        findUnique: jest.fn(async () => ({ status: "PENDING" }))
      },
      roomState: {
        updateMany: jest.fn(),
        findUnique: jest.fn()
      }
    };
    const repository = new RoomRecordRepository(
      new Map(),
      prisma as never,
      createRedisMock() as never,
      "soqaro:rooms",
      60,
      60
    );

    await expect(repository.persistRecord(record)).rejects.toThrow(
      "Room has been terminated: room_1"
    );
    expect(prisma.roomState.updateMany).not.toHaveBeenCalled();
  });

  it("does not list rooms covered by a completed tombstone", async () => {
    const record = createRoomRecord(1);
    const prisma = {
      isAvailable: jest.fn(() => true),
      roomTombstone: {
        findMany: jest.fn(async () => [{ roomId: record.room.id }])
      },
      roomState: {
        findMany: jest.fn(async () => [
          {
            id: record.room.id,
            hostId: record.room.hostId,
            joinCode: record.room.joinCode,
            visibility: record.room.visibility,
            roomRevision: record.room.roomRevision,
            presenceRevision: record.room.presenceRevision,
            playback: record.room.playback,
            members: record.room.members,
            tracks: record.tracks,
            queue: record.queue,
            createdAt: new Date("2026-01-01T00:00:00.000Z"),
            updatedAt: new Date("2026-01-01T00:00:00.000Z")
          }
        ])
      }
    };
    const repository = new RoomRecordRepository(
      new Map(),
      prisma as never,
      createRedisMock() as never,
      "soqaro:rooms",
      60,
      60
    );

    await expect(repository.listRecoverableRecords()).resolves.toEqual([]);
  });

  it("filters stale in-memory rooms using the Redis termination marker", async () => {
    const record = createRoomRecord(1);
    const redis = createRedisMock() as ReturnType<typeof createRedisMock> & {
      isAvailable: jest.Mock;
    };
    redis.isAvailable = jest.fn(() => true);
    redis.getJson.mockImplementation(async (key: string) =>
      key === "soqaro:room-terminated:room_1"
        ? { roomId: "room_1", status: "SUCCEEDED" }
        : null
    );
    const prisma = { isAvailable: jest.fn(() => false) };
    const repository = new RoomRecordRepository(
      new Map([[record.room.id, record]]),
      prisma as never,
      redis as never,
      "soqaro:rooms",
      60,
      60
    );

    await expect(repository.listRecoverableRecords()).resolves.toEqual([]);
  });

  it("rejects invalid redis room cache records before hydrating memory", async () => {
    const prisma = {
      isAvailable: jest.fn(() => false)
    };
    const redis = createRedisMock();
    redis.getJson.mockResolvedValueOnce({
      room: {
        id: "room_1"
      },
      tracks: [],
      queue: []
    });
    const rooms = new Map<string, RoomRecord>();
    const repository = new RoomRecordRepository(
      rooms,
      prisma as never,
      redis as never,
      "soqaro:rooms",
      60,
      60
    );

    await expect(repository.getRoomRecord("room_1")).rejects.toThrow("Room not found: room_1");

    expect(rooms.has("room_1")).toBe(false);
  });

  it("rejects invalid database room records before hydrating memory", async () => {
    const prisma = {
      isAvailable: jest.fn(() => true),
      roomState: {
        findUnique: jest.fn(async () => ({
          id: "room_1",
          hostId: "host_1",
          joinCode: "ABC123",
          visibility: "invalid_visibility",
          presenceRevision: 0,
          roomRevision: 1,
          playback: {
            status: "paused",
            currentTrackId: null,
            currentQueueItemId: null,
            positionMs: 0,
            startedAt: null,
            queueVersion: 1,
            playbackRevision: 1,
            mediaEpoch: 0
          },
          members: [],
          tracks: [],
          queue: []
        }))
      }
    };
    const redis = createRedisMock();
    const rooms = new Map<string, RoomRecord>();
    const repository = new RoomRecordRepository(
      rooms,
      prisma as never,
      redis as never,
      "soqaro:rooms",
      60,
      60
    );

    await expect(repository.getRoomRecord("room_1")).rejects.toThrow("Room not found: room_1");

    expect(rooms.has("room_1")).toBe(false);
  });

  it("removes invalid redis room ids from the recoverable registry", async () => {
    const validRecord = createRoomRecord(2);
    validRecord.room.id = "room_valid";
    const prisma = {
      isAvailable: jest.fn(() => false)
    };
    const redis = createRedisMock();
    redis.getSetMembers.mockResolvedValueOnce(["room_bad", "room_valid"]);
    redis.getJson
      .mockResolvedValueOnce({
        room: { id: "room_bad" },
        tracks: [],
        queue: []
      })
      .mockResolvedValueOnce(validRecord);
    const rooms = new Map<string, RoomRecord>();
    const repository = new RoomRecordRepository(
      rooms,
      prisma as never,
      redis as never,
      "soqaro:rooms",
      60,
      60
    );

    expect(normalizeRoomRecord(validRecord)).not.toBeNull();
    await expect(repository.listRecoverableRecords()).resolves.toEqual([
      normalizeRoomRecord(validRecord)
    ]);

    expect(redis.removeFromSet).toHaveBeenCalledWith("soqaro:rooms", "room_bad");
    expect(rooms.has("room_bad")).toBe(false);
    expect(rooms.has("room_valid")).toBe(true);
  });

  it("migrates Redis-only rooms when PostgreSQL becomes available", async () => {
    const record = createRoomRecord(0);
    const prisma = {
      isAvailable: jest.fn(() => true),
      roomState: {
        findMany: jest.fn(async () => []),
        findUnique: jest.fn(async () => null),
        updateMany: jest.fn(async () => ({ count: 0 })),
        create: jest.fn(async () => record)
      }
    };
    const redis = {
      ...createRedisMock(),
      isAvailable: jest.fn(() => true)
    };
    redis.getSetMembers.mockResolvedValueOnce([record.room.id]);
    redis.getJson.mockImplementation(async (key: string) =>
      key === `soqaro:room:${record.room.id}` ? record : null
    );

    const repository = new RoomRecordRepository(
      new Map(),
      prisma as never,
      redis as never,
      "soqaro:rooms",
      60,
      60
    );

    expect(normalizeRoomRecord(record)).not.toBeNull();
    await expect(repository.listRecoverableRecords()).resolves.toEqual([
      normalizeRoomRecord(record)
    ]);
    expect(prisma.roomState.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        id: record.room.id,
        joinCode: record.room.joinCode
      })
    });
  });
});
