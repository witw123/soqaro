import {
  defaultRoomMemberPermissions,
  inactiveRadioAutopilot,
  radioAutopilotSchema,
  queueItemSchema,
  roomMemberPermissionsSchema,
  roomSchema,
  roomTypeSchema,
  trackMetaSchema
} from "@soqaro/shared";
import type {
  PlaybackSnapshot,
  QueueItem,
  Room,
  RoomMember,
  RoomMemberPermissions,
  RoomRequest,
  TrackMeta
} from "@soqaro/shared";
import { z } from "zod";

export type RoomRecord = {
  room: Room;
  passwordHash?: string | null;
  tracks: TrackMeta[];
  queue: QueueItem[];
  memberPermissionProfiles?: Record<string, RoomMemberPermissions>;
  requests?: RoomRequest[];
};

export const roomRecordSchema = z.object({
  room: roomSchema,
  passwordHash: z.string().nullable().optional(),
  tracks: z.array(trackMetaSchema),
  queue: z.array(queueItemSchema),
  memberPermissionProfiles: z.record(roomMemberPermissionsSchema).default({}),
  requests: z.array(z.any()).default([])
});

export type PersistedRoomRecord = {
  id: string;
  hostId: string;
  joinCode: string;
  name?: string;
  description?: string | null;
  passwordHash?: string | null;
  visibility: string;
  roomType?: string;
  homeOrder?: number | null;
  presenceRevision?: number;
  roomRevision?: number;
  playback: unknown;
  members: unknown;
  newMemberPermissions?: unknown;
  memberPermissionProfiles?: unknown;
  tracks: unknown;
  queue: unknown;
};

type PersistedPlayback = Partial<PlaybackSnapshot> & {
  presenceRevision?: number;
  roomRevision?: number;
  newMemberPermissions?: unknown;
  memberPermissionProfiles?: unknown;
  radioAutopilot?: unknown;
  requests?: unknown;
};

export function serializePlaybackForPersistence(
  room: Pick<Room, "playback" | "presenceRevision" | "roomRevision" | "radioAutopilot">
) {
  return {
    ...room.playback,
    radioAutopilot: room.radioAutopilot,
    presenceRevision: room.presenceRevision,
    roomRevision: room.roomRevision ?? 0
  };
}

export function deserializeRoomRecord(persisted: PersistedRoomRecord): RoomRecord {
  const persistedPlayback = isRecord(persisted.playback)
    ? (persisted.playback as PersistedPlayback)
    : {};
  const persistedMembers = Array.isArray(persisted.members)
    ? (persisted.members as Partial<RoomMember>[])
    : [];
  const memberPermissionProfiles = normalizeMemberPermissionProfiles(
    persisted.memberPermissionProfiles ?? persistedPlayback.memberPermissionProfiles,
    persistedMembers
  );
  const parsedNewMemberPermissions = roomMemberPermissionsSchema.safeParse(
    persisted.newMemberPermissions ?? persistedPlayback.newMemberPermissions
  );
  const radioAutopilot = readPersistedRadioAutopilot(
    persistedPlayback.radioAutopilot,
    persisted.id
  );
  const requests = Array.isArray(persistedPlayback.requests)
    ? (persistedPlayback.requests as RoomRequest[])
    : [];
  const record = {
    room: {
      id: persisted.id,
      hostId: persisted.hostId,
      joinCode: persisted.joinCode,
      name: persisted.name?.trim() || "未命名房间",
      description: persisted.description ?? null,
      hasPassword: Boolean(persisted.passwordHash),
      visibility: persisted.visibility as Room["visibility"],
      roomType: readPersistedRoomType(persisted.roomType, persisted.id),
      homeOrder:
        typeof persisted.homeOrder === "number" &&
        Number.isInteger(persisted.homeOrder) &&
        persisted.homeOrder >= 0
          ? persisted.homeOrder
          : null,
      radioAutopilot,
      requests,
      ...(parsedNewMemberPermissions.success
        ? { newMemberPermissions: parsedNewMemberPermissions.data }
        : {}),
      members: persistedMembers.map((member) => {
        const role = member.role === "host" ? "host" : "member";
        return {
          id: member.id ?? "",
          nickname: member.nickname ?? "",
          role,
          joinedAt: member.joinedAt ?? new Date(0).toISOString(),
          presenceState: member.presenceState ?? "offline",
          permissions: memberPermissionProfiles[member.id ?? ""] ?? {
            ...defaultRoomMemberPermissions,
            ...member.permissions
          }
        };
      }),
      playback: {
        status: persistedPlayback.status === "playing" ? "playing" : "paused",
        currentTrackId: persistedPlayback.currentTrackId ?? null,
        currentQueueItemId: persistedPlayback.currentQueueItemId ?? null,
        positionMs: persistedPlayback.positionMs ?? 0,
        startedAt: persistedPlayback.startedAt ?? null,
        queueVersion: persistedPlayback.queueVersion ?? 1,
        playbackRevision: persistedPlayback.playbackRevision ?? 1,
        mediaEpoch: persistedPlayback.mediaEpoch ?? 0,
        playbackMode: persistedPlayback.playbackMode ?? "sequence",
        shuffleBagTrackIds: Array.isArray(persistedPlayback.shuffleBagTrackIds)
          ? persistedPlayback.shuffleBagTrackIds.filter(
              (trackId): trackId is string => typeof trackId === "string"
            )
          : [],
        nextQueueItemId: persistedPlayback.nextQueueItemId ?? null
      },
      presenceRevision: resolvePresenceRevision(persisted, persistedPlayback),
      roomRevision: resolveRoomRevision(persisted, persistedPlayback)
    },
    passwordHash: persisted.passwordHash ?? null,
    tracks: persisted.tracks,
    queue: persisted.queue,
    memberPermissionProfiles,
    requests
  };

  const normalized = normalizeRoomRecord(record);
  if (!normalized) {
    throw new Error(`Invalid persisted room record: ${persisted.id}`);
  }
  return normalized;
}

export function normalizeRoomRecord(value: unknown): RoomRecord | null {
  if (!isRecord(value)) {
    return null;
  }

  const roomResult = roomSchema.safeParse(normalizeRoomPayload(value.room));
  if (!roomResult.success) {
    return null;
  }

  const tracks = normalizeTracks(value.tracks);
  if (!tracks) {
    return null;
  }
  const trackIds = new Set(tracks.map((track) => track.id));
  const queue = normalizeQueue(value.queue, trackIds);
  const normalizedMembers = normalizeRoomMembers(roomResult.data.members);
  const memberPermissionProfiles = normalizeMemberPermissionProfiles(
    value.memberPermissionProfiles,
    normalizedMembers
  );
  const members = normalizedMembers.map((member) => ({
    ...member,
    permissions: memberPermissionProfiles[member.id] ?? {
      ...defaultRoomMemberPermissions,
      ...member.permissions
    }
  }));

  const playback = { ...roomResult.data.playback };
  if (playback.currentTrackId && !trackIds.has(playback.currentTrackId)) {
    playback.status = "paused";
    playback.currentTrackId = null;
    playback.currentQueueItemId = null;
    playback.positionMs = 0;
    playback.startedAt = null;
  }

  const candidate = {
    room: {
      ...roomResult.data,
      playback,
      members
    },
    ...(value.passwordHash === undefined ||
    value.passwordHash === null ||
    typeof value.passwordHash === "string"
      ? value.passwordHash === undefined
        ? {}
        : { passwordHash: value.passwordHash }
      : {}),
    tracks,
    queue,
    memberPermissionProfiles,
    requests: Array.isArray(value.requests) ? value.requests : []
  };
  const recordResult = roomRecordSchema.safeParse(candidate);
  return recordResult.success ? recordResult.data : null;
}

function normalizeMemberPermissionProfiles(
  value: unknown,
  members: Array<{
    id?: string;
    role?: RoomMember["role"];
    permissions?: RoomMember["permissions"];
  }>
) {
  const profiles: Record<string, RoomMemberPermissions> = {};
  if (isRecord(value)) {
    for (const [memberId, permissions] of Object.entries(value)) {
      const parsed = roomMemberPermissionsSchema.safeParse(permissions);
      if (parsed.success) {
        profiles[memberId] = parsed.data;
      }
    }
  }

  for (const member of members) {
    if (!member.id) {
      continue;
    }
    if (!profiles[member.id]) {
      profiles[member.id] =
        member.role === "host"
          ? { ...defaultRoomMemberPermissions }
          : { ...defaultRoomMemberPermissions, ...member.permissions };
    }
  }

  return profiles;
}

function resolvePresenceRevision(
  persisted: PersistedRoomRecord,
  persistedPlayback: PersistedPlayback
) {
  const rawPresenceRevision =
    typeof persisted.presenceRevision === "number"
      ? persisted.presenceRevision
      : persistedPlayback.presenceRevision;

  return typeof rawPresenceRevision === "number"
    ? Math.max(0, Math.floor(rawPresenceRevision))
    : 0;
}

function resolveRoomRevision(
  persisted: PersistedRoomRecord,
  persistedPlayback: PersistedPlayback
) {
  const rawRoomRevision =
    typeof persisted.roomRevision === "number"
      ? persisted.roomRevision
      : persistedPlayback.roomRevision;

  return typeof rawRoomRevision === "number" ? Math.max(0, Math.floor(rawRoomRevision)) : 0;
}

function normalizeTracks(value: unknown): TrackMeta[] | null {
  if (!Array.isArray(value)) {
    return [];
  }

  const tracks: TrackMeta[] = [];
  for (const track of value) {
    const parsed = trackMetaSchema.safeParse(track);
    if (parsed.success) {
      tracks.push(parsed.data);
    }
  }
  return tracks;
}

function normalizeQueue(value: unknown, trackIds: Set<string>): QueueItem[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.flatMap((item) => {
    const parsed = queueItemSchema.safeParse(item);
    return parsed.success && trackIds.has(parsed.data.trackId) ? [parsed.data] : [];
  });
}

function readPersistedRoomType(value: unknown, roomId: string): Room["roomType"] {
  if (value === undefined) {
    return "interactive";
  }

  const parsed = roomTypeSchema.safeParse(value);
  if (!parsed.success) {
    throw new Error(`Invalid persisted room type: ${roomId}`);
  }
  return parsed.data;
}

function readPersistedRadioAutopilot(value: unknown, roomId: string) {
  if (value === undefined) {
    return { ...inactiveRadioAutopilot };
  }

  const parsed = radioAutopilotSchema.safeParse(normalizeRadioAutopilot(value));
  if (!parsed.success) {
    throw new Error(`Invalid persisted radio autopilot state: ${roomId}`);
  }
  return parsed.data;
}

function normalizeRoomPayload(value: unknown) {
  if (!isRecord(value)) {
    return value;
  }

  return {
    ...value,
    ...(value.roomType === undefined ? { roomType: "interactive" } : {}),
    radioAutopilot: normalizeRadioAutopilot(value.radioAutopilot)
  };
}

function normalizeRadioAutopilot(value: unknown) {
  if (value === undefined) {
    return { ...inactiveRadioAutopilot };
  }

  if (isRecord(value) && typeof value.enabled === "boolean") {
    return { enabled: value.enabled };
  }

  return value;
}

function normalizeRoomMembers(members: RoomMember[]) {
  const presencePriority: Record<RoomMember["presenceState"], number> = {
    online: 3,
    reconnecting: 2,
    offline: 1
  };
  const byMemberId = new Map<string, RoomMember>();

  for (const member of members) {
    const current = byMemberId.get(member.id);
    if (!current) {
      byMemberId.set(member.id, member);
      continue;
    }

    if (presencePriority[member.presenceState] >= presencePriority[current.presenceState]) {
      byMemberId.set(member.id, member);
    }
  }

  return [...byMemberId.values()];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
