import { BadRequestException, Injectable, Logger, ServiceUnavailableException } from "@nestjs/common";
import {
  ADMIN_DATABASE_BACKUP_FORMAT,
  ADMIN_DATABASE_BACKUP_VERSION,
  adminDatabaseImportRequestSchema,
  type AdminDatabaseBackup,
  type AdminDatabaseImportResult,
  type AdminDatabaseTableKey
} from "@soqaro/shared";
import { Prisma } from "../../generated/prisma";
import { PrismaService } from "../../infra/prisma/prisma.service";
import { RedisService } from "../../infra/redis/redis.service";
import { parseRequestBody } from "../../common/validation/zod-validation";

type PrismaDelegateName =
  | "user"
  | "roomState"
  | "playlist"
  | "roomReaction"
  | "roomChatMessage"
  | "operationalIncident"
  | "roomTombstone"
  | "roomTrackDeletion"
  | "systemAnnouncement"
  | "neteaseAccount"
  | "qqMusicAccount"
  | "userSession"
  | "adminSession"
  | "userFavoriteAlbum"
  | "userFavoriteTrack"
  | "userFavoriteArtist"
  | "userTasteEvent"
  | "userTasteEntity"
  | "userRecommendationExclusion"
  | "userRoomActivity"
  | "adminAuditLog";

interface TableSpec {
  key: AdminDatabaseTableKey;
  model: PrismaDelegateName;
  dateFields: readonly string[];
  bigIntFields?: readonly string[];
  nullableJsonFields?: readonly string[];
  isChildOfUser?: boolean;
}

const PARENT_TABLES: readonly TableSpec[] = [
  { key: "users", model: "user", dateFields: ["createdAt", "updatedAt", "disabledAt", "lastLoginAt"] },
  { key: "roomStates", model: "roomState", dateFields: ["createdAt", "updatedAt"] },
  { key: "playlists", model: "playlist", dateFields: ["createdAt", "updatedAt"] },
  { key: "roomReactions", model: "roomReaction", dateFields: ["createdAt"] },
  { key: "roomChatMessages", model: "roomChatMessage", dateFields: ["createdAt"] },
  {
    key: "operationalIncidents",
    model: "operationalIncident",
    dateFields: ["firstSeenAt", "lastSeenAt", "recoveredAt", "createdAt", "updatedAt"],
    nullableJsonFields: ["details"]
  },
  { key: "roomTombstones", model: "roomTombstone", dateFields: ["createdAt", "expiresAt"] },
  { key: "roomTrackDeletions", model: "roomTrackDeletion", dateFields: ["deletedAt", "expiresAt"] },
  { key: "systemAnnouncements", model: "systemAnnouncement", dateFields: ["createdAt", "updatedAt"] }
];

const CHILD_TABLES: readonly TableSpec[] = [
  { key: "neteaseAccounts", model: "neteaseAccount", dateFields: ["lastValidatedAt", "createdAt", "updatedAt"], isChildOfUser: true },
  { key: "qqMusicAccounts", model: "qqMusicAccount", dateFields: ["lastValidatedAt", "createdAt", "updatedAt"], isChildOfUser: true },
  { key: "userSessions", model: "userSession", dateFields: ["createdAt", "expiresAt"], isChildOfUser: true },
  { key: "adminSessions", model: "adminSession", dateFields: ["createdAt", "lastActiveAt", "expiresAt", "revokedAt"], isChildOfUser: true },
  { key: "userFavoriteAlbums", model: "userFavoriteAlbum", dateFields: ["createdAt", "updatedAt"], isChildOfUser: true },
  { key: "userFavoriteTracks", model: "userFavoriteTrack", dateFields: ["createdAt", "updatedAt"], isChildOfUser: true },
  { key: "userFavoriteArtists", model: "userFavoriteArtist", dateFields: ["createdAt", "updatedAt"], isChildOfUser: true },
  {
    key: "userTasteEvents",
    model: "userTasteEvent",
    dateFields: ["occurredAt", "createdAt", "updatedAt"],
    bigIntFields: ["listenedMs"],
    isChildOfUser: true
  },
  {
    key: "userTasteEntities",
    model: "userTasteEntity",
    dateFields: ["lastOccurredAt", "lastRecommendedAt", "createdAt", "updatedAt"],
    isChildOfUser: true
  },
  { key: "userRecommendationExclusions", model: "userRecommendationExclusion", dateFields: ["createdAt"], isChildOfUser: true },
  {
    key: "userRoomActivities",
    model: "userRoomActivity",
    dateFields: ["activeStartedAt", "lastPresenceAt", "lastJoinedAt", "createdAt", "updatedAt"],
    bigIntFields: ["totalDurationMs"],
    isChildOfUser: true
  },
  { key: "adminAuditLogs", model: "adminAuditLog", dateFields: ["createdAt"], isChildOfUser: true }
];

const ALL_TABLES: readonly TableSpec[] = [...PARENT_TABLES, ...CHILD_TABLES];
const DELETE_ORDER: readonly TableSpec[] = [...CHILD_TABLES, ...PARENT_TABLES];
const INSERT_ORDER: readonly TableSpec[] = [...PARENT_TABLES, ...CHILD_TABLES];
const INSERT_CHUNK_SIZE = 500;

type PrismaTableDelegate = {
  findMany: () => Promise<Array<Record<string, unknown>>>;
  deleteMany: () => Promise<{ count: number }>;
  createMany: (args: { data: Array<Record<string, unknown>> }) => Promise<{ count: number }>;
};

@Injectable()
export class AdminDatabaseBackupService {
  private readonly logger = new Logger(AdminDatabaseBackupService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService
  ) {}

  async exportDatabase(actor: { userId: string; username: string }): Promise<AdminDatabaseBackup> {
    if (!(await this.prisma.ensureAvailable())) {
      throw new ServiceUnavailableException("数据库当前不可用，无法导出备份。");
    }

    const entries = await Promise.all(
      ALL_TABLES.map(async (spec) => {
        const delegate = this.getDelegate(this.prisma, spec.model);
        const rows = await delegate.findMany();
        return [spec.key, rows.map((row) => serializeRow(row))] as const;
      })
    );

    const tables = Object.fromEntries(entries) as AdminDatabaseBackup["tables"];
    const counts: Record<string, number> = {};
    for (const [key, rows] of entries) {
      counts[key] = rows.length;
    }

    return {
      format: ADMIN_DATABASE_BACKUP_FORMAT,
      version: ADMIN_DATABASE_BACKUP_VERSION,
      exportedAt: new Date().toISOString(),
      exportedBy: {
        userId: actor.userId,
        username: actor.username
      },
      counts,
      tables
    };
  }

  async importDatabase(
    input: unknown,
    actor: { userId: string; currentSessionTokenHash?: string }
  ): Promise<AdminDatabaseImportResult> {
    if (!(await this.prisma.ensureAvailable())) {
      throw new ServiceUnavailableException("数据库当前不可用，无法执行恢复。");
    }

    const payload = parseRequestBody(adminDatabaseImportRequestSchema, input);
    const { backup } = payload;

    const restoredUsers = backup.tables.users;
    const hasActiveAdmin = restoredUsers.some(
      (user) => user.role === "ADMIN" && (user.status === undefined || user.status === "ACTIVE")
    );
    if (!hasActiveAdmin) {
      throw new BadRequestException("备份文件中至少需要包含一个处于启用状态的管理员账号，以防止恢复后无法登录后台。");
    }

    const prepared = new Map<AdminDatabaseTableKey, Array<Record<string, unknown>>>();
    for (const spec of INSERT_ORDER) {
      const rawRows = backup.tables[spec.key];
      prepared.set(
        spec.key,
        rawRows.map((row, index) => deserializeRow(row, spec, index))
      );
    }

    const actorExistsAsActiveAdmin = restoredUsers.some(
      (user) =>
        user.id === actor.userId &&
        user.role === "ADMIN" &&
        (user.status === undefined || user.status === "ACTIVE")
    );

    let currentSessionRow: Record<string, unknown> | null = null;
    if (actorExistsAsActiveAdmin && actor.currentSessionTokenHash) {
      const existing = await this.prisma.adminSession.findUnique({
        where: { tokenHash: actor.currentSessionTokenHash }
      });
      if (existing) {
        currentSessionRow = existing as unknown as Record<string, unknown>;
      }
    }

    const restoredAdminSessions = prepared.get("adminSessions") ?? [];
    const sessionAlreadyInBackup = Boolean(
      currentSessionRow &&
        restoredAdminSessions.some(
          (row) => row.id === currentSessionRow.id || row.tokenHash === currentSessionRow.tokenHash
        )
    );
    const sessionPreserved = Boolean(currentSessionRow);

    await this.prisma.$transaction(
      async (tx) => {
        for (const spec of DELETE_ORDER) {
          await this.getDelegate(tx, spec.model).deleteMany();
        }

        for (const spec of INSERT_ORDER) {
          const rows = prepared.get(spec.key) ?? [];
          if (!rows.length) continue;
          const delegate = this.getDelegate(tx, spec.model);
          for (let offset = 0; offset < rows.length; offset += INSERT_CHUNK_SIZE) {
            const chunk = rows.slice(offset, offset + INSERT_CHUNK_SIZE);
            await delegate.createMany({ data: chunk });
          }
        }

        if (currentSessionRow && !sessionAlreadyInBackup) {
          await this.getDelegate(tx, "adminSession").createMany({ data: [currentSessionRow] });
        }
      },
      { maxWait: 15_000, timeout: 120_000 }
    );

    await this.clearStaleRoomCaches();

    const counts: Record<string, number> = {};
    let totalRows = 0;
    for (const spec of ALL_TABLES) {
      const count = prepared.get(spec.key)?.length ?? 0;
      counts[spec.key] = count;
      totalRows += count;
    }

    return {
      ok: true,
      restoredAt: new Date().toISOString(),
      counts,
      totalRows,
      sessionPreserved
    };
  }

  private getDelegate(client: unknown, model: PrismaDelegateName): PrismaTableDelegate {
    return (client as Record<string, PrismaTableDelegate>)[model];
  }

  private async clearStaleRoomCaches() {
    if (!this.redis?.isAvailable?.()) return;
    try {
      const redisClient = this.redis.client;
      if (!redisClient) return;
      await redisClient.del("soqaro:rooms").catch(() => undefined);
      for (const pattern of ["soqaro:room:*", "soqaro:room-terminated:*"]) {
        let cursor = "0";
        do {
          const [nextCursor, keys] = await redisClient.scan(cursor, "MATCH", pattern, "COUNT", 200);
          cursor = nextCursor;
          if (keys.length > 0) {
            await redisClient.del(...keys);
          }
        } while (cursor !== "0");
      }
    } catch (error) {
      this.logger.warn(`Failed to clear Redis room cache after database restore: ${String(error)}`);
    }
  }
}

function serializeRow(row: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (value instanceof Date) {
      result[key] = value.toISOString();
    } else if (typeof value === "bigint") {
      result[key] = value.toString();
    } else {
      result[key] = value;
    }
  }
  return result;
}

function deserializeRow(
  row: Record<string, unknown>,
  spec: TableSpec,
  index: number
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...row };

  for (const field of spec.dateFields) {
    const value = result[field];
    if (value === undefined || value === null) continue;
    if (value instanceof Date) {
      if (Number.isNaN(value.getTime())) {
        throw new BadRequestException(`备份数据 ${spec.key}[${index}].${field} 不是有效时间。`);
      }
      continue;
    }
    if (typeof value !== "string" && typeof value !== "number") {
      throw new BadRequestException(`备份数据 ${spec.key}[${index}].${field} 时间格式无效。`);
    }
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) {
      throw new BadRequestException(`备份数据 ${spec.key}[${index}].${field} 时间格式无效。`);
    }
    result[field] = parsed;
  }

  for (const field of spec.bigIntFields ?? []) {
    const value = result[field];
    if (value === undefined || value === null) continue;
    try {
      if (typeof value === "bigint") {
        result[field] = value;
      } else if (typeof value === "number" && Number.isInteger(value)) {
        result[field] = BigInt(value);
      } else if (typeof value === "string" && /^-?\d+$/.test(value.trim())) {
        result[field] = BigInt(value.trim());
      } else {
        throw new Error("Invalid bigint");
      }
    } catch {
      throw new BadRequestException(`备份数据 ${spec.key}[${index}].${field} 整数格式无效。`);
    }
  }

  for (const field of spec.nullableJsonFields ?? []) {
    if (result[field] === null) {
      result[field] = Prisma.DbNull;
    }
  }

  return result;
}
