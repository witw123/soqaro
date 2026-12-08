import type { AuthService } from "../auth/auth.service";
import type { PrismaService } from "../../infra/prisma/prisma.service";
import type { RedisService } from "../../infra/redis/redis.service";
import type { RoomRecord } from "./room.types";
import { RoomRecordRepository } from "./repositories/room-record.repository";
import { RoomActivityService } from "./services/room-activity.service";
import { RoomContentService } from "./services/room-content.service";
import { RoomLifecycleService } from "./services/room-lifecycle.service";
import { RoomPlaybackService } from "./services/room-playback.service";
import { RoomPresenceOrchestratorService } from "./services/room-presence-orchestrator.service";
import { RoomPresenceService, realtimePresenceTtlSeconds } from "./services/room-presence.service";
import { RoomSnapshotService } from "./services/room-snapshot.service";
import { RoomService } from "./room.service";

export const ROOM_REGISTRY_KEY = "soqaro:rooms";
export const ROOM_CACHE_TTL_SECONDS = 43_200;
export const SESSION_RECENT_ROOM_TTL_SECONDS = 604_800;

type RoomPresenceStore = Map<
  string,
  Map<
    string,
    {
      presenceState: "online" | "reconnecting" | "offline";
      expiresAt: number;
    }
  >
>;

export type RoomCoreServices = {
  roomRecordRepository: RoomRecordRepository;
  roomPresenceService: RoomPresenceService;
  roomPlaybackService: RoomPlaybackService;
  roomSnapshotService: RoomSnapshotService;
  roomActivityService: RoomActivityService;
  presenceOrchestrator: RoomPresenceOrchestratorService;
  contentService: RoomContentService;
  lifecycleService: RoomLifecycleService;
  roomService: RoomService;
};

export function buildRoomCoreServices(input: {
  authService: AuthService;
  prisma: PrismaService;
  redis: RedisService;
  rooms?: Map<string, RoomRecord>;
  presence?: RoomPresenceStore;
}): RoomCoreServices {
  const rooms = input.rooms ?? new Map<string, RoomRecord>();
  const inMemoryPresence = input.presence ?? new Map();

  const roomRecordRepository = new RoomRecordRepository(
    rooms,
    input.prisma,
    input.redis,
    ROOM_REGISTRY_KEY,
    ROOM_CACHE_TTL_SECONDS,
    SESSION_RECENT_ROOM_TTL_SECONDS
  );
  const roomPresenceService = new RoomPresenceService(
    input.redis,
    inMemoryPresence,
    realtimePresenceTtlSeconds
  );
  const roomPlaybackService = new RoomPlaybackService(roomPresenceService);
  const roomSnapshotService = new RoomSnapshotService(roomPresenceService, roomPlaybackService);
  const roomActivityService = new RoomActivityService(input.prisma);
  const presenceOrchestrator = new RoomPresenceOrchestratorService(
    roomRecordRepository,
    roomPresenceService,
    roomPlaybackService,
    roomActivityService,
    input.redis
  );
  const contentService = new RoomContentService(
    input.authService,
    roomRecordRepository,
    roomPlaybackService
  );
  const lifecycleService = new RoomLifecycleService(
    input.authService,
    roomRecordRepository,
    roomPresenceService,
    roomPlaybackService,
    roomActivityService,
    roomSnapshotService,
    presenceOrchestrator
  );
  const roomService = new RoomService(
    input.authService,
    input.prisma,
    input.redis,
    roomRecordRepository,
    roomPresenceService,
    roomPlaybackService,
    roomSnapshotService,
    roomActivityService,
    presenceOrchestrator,
    contentService,
    lifecycleService
  );

  return {
    roomRecordRepository,
    roomPresenceService,
    roomPlaybackService,
    roomSnapshotService,
    roomActivityService,
    presenceOrchestrator,
    contentService,
    lifecycleService,
    roomService
  };
}

export function createRoomCoreServices(input: {
  authService: AuthService;
  prisma: object;
  redis: object;
}): RoomCoreServices {
  return buildRoomCoreServices({
    authService: input.authService,
    prisma: input.prisma as PrismaService,
    redis: input.redis as RedisService
  });
}
