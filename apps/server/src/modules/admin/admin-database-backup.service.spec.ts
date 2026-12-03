import { BadRequestException, ServiceUnavailableException } from "@nestjs/common";
import {
  ADMIN_DATABASE_BACKUP_FORMAT,
  ADMIN_DATABASE_BACKUP_VERSION,
  adminDatabaseTableKeys,
  type AdminDatabaseBackup
} from "@soqaro/shared";
import { Prisma } from "../../generated/prisma";
import { AdminDatabaseBackupService } from "./admin-database-backup.service";

const ALL_MODELS = [
  "user",
  "roomState",
  "playlist",
  "roomReaction",
  "roomChatMessage",
  "operationalIncident",
  "roomTombstone",
  "roomTrackDeletion",
  "systemAnnouncement",
  "neteaseAccount",
  "qqMusicAccount",
  "userSession",
  "adminSession",
  "userFavoriteAlbum",
  "userFavoriteTrack",
  "userFavoriteArtist",
  "userTasteEvent",
  "userTasteEntity",
  "userRecommendationExclusion",
  "userRoomActivity",
  "adminAuditLog"
] as const;

function createEmptyTables(): AdminDatabaseBackup["tables"] {
  return Object.fromEntries(
    adminDatabaseTableKeys.map((key) => [key, []])
  ) as unknown as AdminDatabaseBackup["tables"];
}

function buildMockPrisma(overrides: Record<string, unknown> = {}) {
  const operations: string[] = [];
  const delegates: Record<string, Record<string, jest.Mock>> = {};
  for (const model of ALL_MODELS) {
    delegates[model] = {
      findMany: jest.fn().mockResolvedValue([]),
      deleteMany: jest.fn().mockImplementation(async () => {
        operations.push(`delete:${model}`);
        return { count: 0 };
      }),
      createMany: jest.fn().mockImplementation(async ({ data }: { data: unknown[] }) => {
        operations.push(`create:${model}:${data.length}`);
        return { count: data.length };
      })
    };
  }
  delegates.adminSession.findUnique = jest.fn().mockResolvedValue(null);

  const tx = { ...delegates };
  const prisma = {
    ensureAvailable: jest.fn().mockResolvedValue(true),
    $transaction: jest.fn().mockImplementation(async (callback: (client: typeof tx) => Promise<unknown>) =>
      callback(tx)
    ),
    ...delegates,
    ...overrides
  };

  return { prisma, delegates, operations };
}

describe("AdminDatabaseBackupService", () => {
  it("exports all 21 tables with ISO dates and stringified BigInt values", async () => {
    const { prisma, delegates } = buildMockPrisma();
    delegates.user.findMany.mockResolvedValue([
      {
        id: "user_1",
        username: "admin",
        passwordHash: "hash",
        nickname: "Admin",
        role: "ADMIN",
        status: "ACTIVE",
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
        updatedAt: new Date("2026-01-02T00:00:00.000Z"),
        disabledAt: null,
        disabledReason: null,
        lastLoginAt: null
      }
    ]);
    delegates.userTasteEvent.findMany.mockResolvedValue([
      {
        id: "evt_1",
        userId: "user_1",
        clientEventId: "c1",
        eventType: "play",
        entityKind: "track",
        entityKey: "k1",
        listenedMs: BigInt(123456),
        occurredAt: new Date("2026-01-03T00:00:00.000Z"),
        createdAt: new Date("2026-01-03T00:00:00.000Z"),
        updatedAt: new Date("2026-01-03T00:00:00.000Z")
      }
    ]);

    const service = new AdminDatabaseBackupService(prisma as never, { isAvailable: () => false } as never);
    const backup = await service.exportDatabase({ userId: "user_1", username: "admin" });

    expect(backup.format).toBe(ADMIN_DATABASE_BACKUP_FORMAT);
    expect(backup.version).toBe(ADMIN_DATABASE_BACKUP_VERSION);
    expect(backup.exportedBy).toEqual({ userId: "user_1", username: "admin" });
    expect(Object.keys(backup.tables)).toHaveLength(21);
    expect(backup.counts?.users).toBe(1);
    expect(backup.counts?.userTasteEvents).toBe(1);
    expect(backup.tables.users[0].createdAt).toBe("2026-01-01T00:00:00.000Z");
    expect(backup.tables.userTasteEvents[0].listenedMs).toBe("123456");
    expect(() => JSON.stringify(backup)).not.toThrow();
  });

  it("restores tables in FK-safe order, converts dates/BigInts/DbNull, preserves active admin session, and clears Redis room caches", async () => {
    const { prisma, delegates, operations } = buildMockPrisma();
    const currentSession = {
      id: "asess_current",
      userId: "admin_1",
      tokenHash: "tok_hash_current",
      csrfHash: "csrf_hash",
      createdAt: new Date("2026-05-01T00:00:00.000Z"),
      lastActiveAt: new Date("2026-05-01T00:10:00.000Z"),
      expiresAt: new Date("2026-05-01T08:00:00.000Z"),
      revokedAt: null
    };
    delegates.adminSession.findUnique.mockResolvedValue(currentSession);

    const redisClient = {
      del: jest.fn().mockResolvedValue(1),
      scan: jest
        .fn()
        .mockResolvedValueOnce(["0", ["soqaro:room:room_1"]])
        .mockResolvedValueOnce(["0", []])
    };
    const redis = { isAvailable: () => true, client: redisClient };

    const tables = createEmptyTables();
    tables.users = [
      {
        id: "admin_1",
        username: "admin",
        passwordHash: "hash",
        nickname: "Admin",
        role: "ADMIN",
        status: "ACTIVE",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-02T00:00:00.000Z"
      }
    ];
    tables.roomStates = [
      {
        id: "room_1",
        hostId: "admin_1",
        joinCode: "ROOM01",
        name: "测试房间",
        visibility: "public",
        playback: { status: "paused" },
        members: [],
        tracks: [],
        queue: [],
        createdAt: "2026-01-02T00:00:00.000Z",
        updatedAt: "2026-01-02T00:00:00.000Z"
      }
    ];
    tables.operationalIncidents = [
      {
        id: "inc_1",
        fingerprint: "fp1",
        type: "redis",
        scopeType: "system",
        scopeId: null,
        severity: "DEGRADED",
        status: "OPEN",
        firstSeenAt: "2026-01-02T00:00:00.000Z",
        lastSeenAt: "2026-01-02T00:00:00.000Z",
        recoveredAt: null,
        occurrenceCount: 1,
        details: null,
        createdAt: "2026-01-02T00:00:00.000Z",
        updatedAt: "2026-01-02T00:00:00.000Z"
      }
    ];
    tables.userRoomActivities = [
      {
        id: "act_1",
        userId: "admin_1",
        roomId: "room_1",
        roomType: "interactive",
        roomName: "测试房间",
        joinCode: "ROOM01",
        totalDurationMs: "987654321",
        lastJoinedAt: "2026-01-03T00:00:00.000Z",
        createdAt: "2026-01-03T00:00:00.000Z",
        updatedAt: "2026-01-03T00:00:00.000Z"
      }
    ];

    const service = new AdminDatabaseBackupService(prisma as never, redis as never);
    const result = await service.importDatabase(
      {
        confirmPhrase: "RESTORE",
        backup: {
          format: ADMIN_DATABASE_BACKUP_FORMAT,
          version: ADMIN_DATABASE_BACKUP_VERSION,
          exportedAt: "2026-05-01T00:00:00.000Z",
          tables
        }
      },
      { userId: "admin_1", currentSessionTokenHash: "tok_hash_current" }
    );

    expect(result.ok).toBe(true);
    expect(result.sessionPreserved).toBe(true);
    expect(result.totalRows).toBe(4);
    expect(result.counts.users).toBe(1);
    expect(result.counts.roomStates).toBe(1);

    // Child tables must be deleted before parent `user` table, and `user` must be inserted before child tables
    expect(operations.indexOf("delete:adminAuditLog")).toBeLessThan(operations.indexOf("delete:user"));
    expect(operations.indexOf("create:user:1")).toBeLessThan(operations.indexOf("create:userRoomActivity:1"));
    expect(operations).toContain("create:adminSession:1");

    const insertedActivity = delegates.userRoomActivity.createMany.mock.calls[0][0].data[0];
    expect(insertedActivity.totalDurationMs).toBe(BigInt(987654321));
    expect(insertedActivity.lastJoinedAt).toBeInstanceOf(Date);

    const insertedIncident = delegates.operationalIncident.createMany.mock.calls[0][0].data[0];
    expect(insertedIncident.details).toBe(Prisma.DbNull);

    expect(redisClient.del).toHaveBeenCalledWith("soqaro:rooms");
    expect(redisClient.del).toHaveBeenCalledWith("soqaro:room:room_1");
  });

  it("rejects backups without an active ADMIN user to prevent lockout", async () => {
    const { prisma } = buildMockPrisma();
    const tables = createEmptyTables();
    tables.users = [
      {
        id: "u1",
        username: "member",
        passwordHash: "hash",
        nickname: "Member",
        role: "USER",
        status: "ACTIVE"
      }
    ];

    const service = new AdminDatabaseBackupService(prisma as never, { isAvailable: () => false } as never);
    await expect(
      service.importDatabase(
        {
          confirmPhrase: "RESTORE",
          backup: {
            format: ADMIN_DATABASE_BACKUP_FORMAT,
            version: ADMIN_DATABASE_BACKUP_VERSION,
            exportedAt: "2026-05-01T00:00:00.000Z",
            tables
          }
        },
        { userId: "admin_1" }
      )
    ).rejects.toThrow(BadRequestException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("rejects invalid confirmPhrase and malformed BigInt fields before starting a transaction", async () => {
    const { prisma } = buildMockPrisma();
    const tables = createEmptyTables();
    tables.users = [{ id: "admin_1", role: "ADMIN", status: "ACTIVE" }];
    tables.userTasteEvents = [{ id: "evt_1", userId: "admin_1", listenedMs: "not-a-number" }];

    const service = new AdminDatabaseBackupService(prisma as never, { isAvailable: () => false } as never);

    await expect(
      service.importDatabase(
        {
          confirmPhrase: "WRONG",
          backup: {
            format: ADMIN_DATABASE_BACKUP_FORMAT,
            version: ADMIN_DATABASE_BACKUP_VERSION,
            exportedAt: "2026-05-01T00:00:00.000Z",
            tables
          }
        },
        { userId: "admin_1" }
      )
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.importDatabase(
        {
          confirmPhrase: "RESTORE",
          backup: {
            format: ADMIN_DATABASE_BACKUP_FORMAT,
            version: ADMIN_DATABASE_BACKUP_VERSION,
            exportedAt: "2026-05-01T00:00:00.000Z",
            tables
          }
        },
        { userId: "admin_1" }
      )
    ).rejects.toThrow(BadRequestException);

    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("throws ServiceUnavailableException when database is unavailable", async () => {
    const { prisma } = buildMockPrisma({ ensureAvailable: jest.fn().mockResolvedValue(false) });
    const service = new AdminDatabaseBackupService(prisma as never, { isAvailable: () => false } as never);
    await expect(service.exportDatabase({ userId: "admin_1", username: "admin" })).rejects.toThrow(
      ServiceUnavailableException
    );
  });
});
