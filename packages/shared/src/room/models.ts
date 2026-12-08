import { z } from "zod";
import { playbackSnapshotSchema } from "../playback/models";
import {
  playlistSchema,
  queueItemSchema,
  trackMetaSchema,
  type QueueItem,
  type TrackMeta
} from "../playlist/models";

export const roomPresenceStateSchema = z.enum(["online", "reconnecting", "offline"]);
export const roomTypeSchema = z.enum(["interactive", "request", "radio"]);
export type RoomType = z.infer<typeof roomTypeSchema>;

export const roomLoginProviderSchema = z.enum(["netease", "qqmusic"]);
export type RoomLoginProvider = z.infer<typeof roomLoginProviderSchema>;

export const radioAutopilotSchema = z
  .object({
    enabled: z.boolean()
  })
  .strict();

export type RadioAutopilot = z.infer<typeof radioAutopilotSchema>;

export const inactiveRadioAutopilot: RadioAutopilot = {
  enabled: false
};

export const roomChatMessageSchema = z
  .object({
    id: z.string().min(1),
    roomId: z.string().min(1),
    senderId: z.string().min(1),
    senderName: z.string().min(1).max(80),
    content: z.string().min(1).max(500),
    timestamp: z.number().int().nonnegative()
  })
  .strict();

export const roomChatHistoryResponseSchema = z
  .object({
    messages: z.array(roomChatMessageSchema),
    nextCursor: z.string().min(1).nullable()
  })
  .strict();

export const roomChatDeletedPayloadSchema = z
  .object({
    roomId: z.string().min(1),
    messageId: z.string().min(1)
  })
  .strict();

export type RoomChatMessage = z.infer<typeof roomChatMessageSchema>;
export type RoomChatHistoryResponse = z.infer<typeof roomChatHistoryResponseSchema>;
export type RoomChatDeletedPayload = z.infer<typeof roomChatDeletedPayloadSchema>;

export const roomDirectoryNowPlayingSchema = z.object({
  title: z.string().min(1).max(240),
  artist: z.string().min(1).max(240),
  album: z.string().nullable().optional(),
  artworkUrl: z.string().nullable()
});

export const roomRequestStatusSchema = z.enum(["pending", "approved", "rejected"]);
export const roomRequestSchema = z.object({
  id: z.string(),
  roomId: z.string(),
  requesterId: z.string(),
  requesterName: z.string(),
  provider: z.enum(["netease", "qqmusic", "bilibili", "alist"]),
  providerTrackId: z.string(),
  title: z.string(),
  artist: z.string(),
  album: z.string().nullable(),
  durationMs: z.number().int().nonnegative(),
  artworkUrl: z.string().nullable(),
  status: roomRequestStatusSchema,
  createdAt: z.string().datetime()
});
export type RoomRequest = z.infer<typeof roomRequestSchema>;

export const roomMemberPermissionsSchema = z
  .object({
    library: z.boolean(),
    queue: z.boolean(),
    player: z.boolean()
  })
  .strict();

export type RoomMemberPermissions = z.infer<typeof roomMemberPermissionsSchema>;

export const defaultRoomMemberPermissions: RoomMemberPermissions = {
  library: true,
  queue: true,
  player: true
};

export const roomMemberSchema = z.object({
  id: z.string(),
  nickname: z.string(),
  role: z.enum(["host", "member"]),
  joinedAt: z.string().datetime(),
  presenceState: roomPresenceStateSchema.default("offline"),
  permissions: roomMemberPermissionsSchema.partial().optional()
});

export const roomSchema = z.object({
  id: z.string(),
  hostId: z.string(),
  joinCode: z.string(),
  name: z.string().min(1).max(120).optional(),
  description: z.string().nullable().optional(),
  hasPassword: z.boolean().optional(),
  visibility: z.enum(["private", "public"]),
  roomType: roomTypeSchema,
  homeOrder: z.number().int().nonnegative().nullable().optional(),
  radioAutopilot: radioAutopilotSchema,
  requests: z.array(roomRequestSchema).optional(),
  newMemberPermissions: roomMemberPermissionsSchema.optional(),
  members: z.array(roomMemberSchema),
  directoryHostNickname: z.string().max(80).optional(),
  directoryMemberCount: z.number().int().nonnegative().optional(),
  directoryOnlineMemberCount: z.number().int().nonnegative().optional(),
  directoryIsMember: z.boolean().optional(),
  playback: playbackSnapshotSchema,
  presenceRevision: z.number().int().nonnegative().default(0),
  roomRevision: z.number().int().nonnegative().default(0).optional()
});

export const roomSnapshotSchema = z.object({
  room: roomSchema,
  tracks: z.array(trackMetaSchema),
  queue: z.array(queueItemSchema),
  playlists: z.array(playlistSchema)
});

export const roomDirectoryItemSchema = z.object({
  room: z.object({
    id: z.string(),
    joinCode: z.string(),
    name: z.string().min(1).max(120),
    description: z.string().nullable(),
    hasPassword: z.boolean(),
    visibility: z.enum(["private", "public"]),
    roomType: roomTypeSchema,
    homeOrder: z.number().int().nonnegative().nullable().optional(),
    directoryHostNickname: z.string().max(80),
    directoryMemberCount: z.number().int().nonnegative(),
    directoryOnlineMemberCount: z.number().int().nonnegative(),
    directoryIsMember: z.boolean(),
    directoryQueueDepth: z.number().int().nonnegative(),
    directoryPendingRequestCount: z.number().int().nonnegative(),
    directoryBroadcastState: z.enum(["on_air", "off_air"]).nullable(),
    directoryNowPlaying: roomDirectoryNowPlayingSchema.nullable(),
    directoryRequiredProviders: z.array(roomLoginProviderSchema).default([]),
    playbackStatus: playbackSnapshotSchema.shape.status
  })
});

export const roomSyncResponseSchema = z.object({
  roomId: z.string(),
  roomDeleted: z.boolean(),
  roomRevision: z.number().int().nonnegative(),
  snapshot: roomSnapshotSchema.nullable(),
  unchanged: z.boolean().optional()
});

export const roomJoinResponseSchema = z
  .object({
    roomId: z.string().min(1),
    roomRevision: z.number().int().nonnegative(),
    room: roomSchema
  })
  .strict();

export type RoomMember = z.infer<typeof roomMemberSchema>;
export type Room = z.infer<typeof roomSchema>;
export type RoomSnapshot = z.infer<typeof roomSnapshotSchema>;
export type RoomDirectoryItem = z.infer<typeof roomDirectoryItemSchema>;
export type RoomSyncResponse = z.infer<typeof roomSyncResponseSchema>;
export type RoomJoinResponse = z.infer<typeof roomJoinResponseSchema>;

export function getRoomMemberPermissions(
  member: Pick<RoomMember, "role" | "permissions">
): RoomMemberPermissions {
  if (member.role === "host") {
    return { ...defaultRoomMemberPermissions };
  }

  return {
    ...defaultRoomMemberPermissions,
    ...member.permissions
  };
}

export function getNewMemberPermissions(
  room: Pick<Room, "newMemberPermissions">
): RoomMemberPermissions {
  return {
    ...defaultRoomMemberPermissions,
    ...room.newMemberPermissions
  };
}

export function isRoomLoginProvider(
  sourceType: string | null | undefined
): sourceType is RoomLoginProvider {
  return sourceType === "netease" || sourceType === "qqmusic";
}

export function getRoomRequiredLoginProviders(input: {
  tracks: ReadonlyArray<Pick<TrackMeta, "id" | "sourceType">>;
  queue?: ReadonlyArray<Pick<QueueItem, "trackId">>;
  currentTrackId?: string | null;
}): RoomLoginProvider[] {
  const trackById = new Map(input.tracks.map((track) => [track.id, track]));
  const ordered: RoomLoginProvider[] = [];
  const pushIfLoginRequired = (sourceType: string | null | undefined) => {
    if (isRoomLoginProvider(sourceType) && !ordered.includes(sourceType)) {
      ordered.push(sourceType);
    }
  };

  if (input.currentTrackId) {
    pushIfLoginRequired(trackById.get(input.currentTrackId)?.sourceType);
  }
  for (const item of input.queue ?? []) {
    pushIfLoginRequired(trackById.get(item.trackId)?.sourceType);
  }
  for (const track of input.tracks) {
    pushIfLoginRequired(track.sourceType);
  }

  return ordered;
}
