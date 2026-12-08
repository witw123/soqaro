import { z } from "zod";
import {
  roomChatMessageSchema,
  roomSnapshotSchema,
  type RoomChatDeletedPayload
} from "../room/models";
import { playbackSnapshotSchema } from "../playback/models";
import { queueItemSchema, trackMetaSchema } from "../playlist/models";

export const roomSubscribePayloadSchema = z.object({
  roomId: z.string(),
  sessionId: z.string().optional(),
  buildId: z.string().min(1).max(160).optional()
});

export const roomSubscribeBootstrapMemberSchema = z.object({
  id: z.string(),
  presenceState: roomSnapshotSchema.shape.room.shape.members.element.shape.presenceState,
  role: roomSnapshotSchema.shape.room.shape.members.element.shape.role
});

export const roomSubscribeAckPayloadSchema = z.object({
  ok: z.boolean(),
  serverNow: z.string().datetime().optional(),
  bootstrap: z
    .object({
      roomId: z.string(),
      roomRevision: z.number().int().nonnegative(),
      presenceRevision: z.number().int().nonnegative(),
      playback: playbackSnapshotSchema,
      members: z.array(roomSubscribeBootstrapMemberSchema)
    })
    .optional()
});

export const roomUnsubscribePayloadSchema = z.object({
  roomId: z.string()
});

export const roomPresencePayloadSchema = z.object({
  roomId: z.string(),
  sessionId: z.string()
});

export const roomSnapshotMissingPayloadSchema = z.object({
  roomId: z.string()
});

export const roomDeletedPayloadSchema = z.object({
  roomId: z.string(),
  trackIds: z.array(z.string())
});

export const roomSessionReplacedPayloadSchema = z.object({
  roomId: z.string(),
  reason: z.literal("duplicate-session")
});

export const roomPlaybackPatchPayloadSchema = z.object({
  roomId: z.string(),
  playback: playbackSnapshotSchema,
  roomRevision: z.number().int().nonnegative().optional(),
  updatedAt: z.string().datetime()
});

export const roomQueuePatchPayloadSchema = z.object({
  roomId: z.string(),
  queue: z.array(queueItemSchema),
  playback: playbackSnapshotSchema,
  roomRevision: z.number().int().nonnegative().optional(),
  updatedAt: z.string().datetime()
});

export const roomPresencePatchPayloadSchema = z.object({
  roomId: z.string(),
  members: roomSnapshotSchema.shape.room.shape.members,
  playback: playbackSnapshotSchema,
  presenceRevision: z.number().int().nonnegative(),
  roomRevision: z.number().int().nonnegative().optional(),
  updatedAt: z.string().datetime()
});

export const roomLibraryPatchPayloadSchema = z.object({
  roomId: z.string(),
  tracks: z.array(trackMetaSchema),
  queue: z.array(queueItemSchema),
  playback: playbackSnapshotSchema,
  roomRevision: z.number().int().nonnegative().optional(),
  updatedAt: z.string().datetime()
});

export const roomMemberRemovedPayloadSchema = z.object({
  roomId: z.string(),
  memberId: z.string()
});

export const roomChatPayloadSchema = roomChatMessageSchema;

export const roomChatInputPayloadSchema = z
  .object({
    roomId: z.string().trim().min(1).max(160),
    content: z.string().trim().min(1).max(500)
  })
  .strict();

export const roomClockInputPayloadSchema = z
  .object({
    roomId: z.string().trim().min(1).max(160)
  })
  .strict();

export const roomClockAckPayloadSchema = z.object({
  serverNow: z.string().datetime()
});

export const roomReactionPayloadSchema = z.object({
  roomId: z.string(),
  senderId: z.string(),
  senderName: z.string(),
  reaction: z.enum(["like", "applause", "fire", "sparkle"]),
  trackId: z.string().nullable(),
  timestamp: z.number(),
  totalCount: z.number().int().nonnegative()
});

export const roomReactionInputPayloadSchema = z
  .object({
    roomId: z.string().trim().min(1).max(160),
    reaction: z.enum(["like", "applause", "fire", "sparkle"]),
    trackId: z.string().nullable().optional()
  })
  .strict();

export type RoomSubscribePayload = z.infer<typeof roomSubscribePayloadSchema>;
export type RoomSubscribeBootstrapMember = z.infer<typeof roomSubscribeBootstrapMemberSchema>;
export type RoomSubscribeAckPayload = z.infer<typeof roomSubscribeAckPayloadSchema>;
export type RoomUnsubscribePayload = z.infer<typeof roomUnsubscribePayloadSchema>;
export type RoomPresencePayload = z.infer<typeof roomPresencePayloadSchema>;
export type RoomSnapshotMissingPayload = z.infer<typeof roomSnapshotMissingPayloadSchema>;
export type RoomDeletedPayload = z.infer<typeof roomDeletedPayloadSchema>;
export type RoomSessionReplacedPayload = z.infer<typeof roomSessionReplacedPayloadSchema>;
export type RoomPlaybackPatchPayload = z.infer<typeof roomPlaybackPatchPayloadSchema>;
export type RoomQueuePatchPayload = z.infer<typeof roomQueuePatchPayloadSchema>;
export type RoomPresencePatchPayload = z.infer<typeof roomPresencePatchPayloadSchema>;
export type RoomLibraryPatchPayload = z.infer<typeof roomLibraryPatchPayloadSchema>;
export type RoomMemberRemovedPayload = z.infer<typeof roomMemberRemovedPayloadSchema>;
export type RoomChatPayload = z.infer<typeof roomChatPayloadSchema>;
export type RoomChatInputPayload = z.infer<typeof roomChatInputPayloadSchema>;
export type RoomReactionPayload = z.infer<typeof roomReactionPayloadSchema>;
export type RoomReactionInputPayload = z.infer<typeof roomReactionInputPayloadSchema>;
export type RoomClockInputPayload = z.infer<typeof roomClockInputPayloadSchema>;
export type RoomClockAckPayload = z.infer<typeof roomClockAckPayloadSchema>;

export type ServerToClientEvents = {
  "room.snapshot": (snapshot: z.infer<typeof roomSnapshotSchema>) => void;
  "room.snapshot.missing": (payload: RoomSnapshotMissingPayload) => void;
  "room.deleted": (payload: RoomDeletedPayload) => void;
  "room.session.replaced": (payload: RoomSessionReplacedPayload) => void;
  "room.playback.patch": (payload: RoomPlaybackPatchPayload) => void;
  "room.queue.patch": (payload: RoomQueuePatchPayload) => void;
  "room.presence.patch": (payload: RoomPresencePatchPayload) => void;
  "room.library.patch": (payload: RoomLibraryPatchPayload) => void;
  "room.member.removed": (payload: RoomMemberRemovedPayload) => void;
  "room.chat": (payload: RoomChatPayload) => void;
  "room.chat.deleted": (payload: RoomChatDeletedPayload) => void;
  "room.reaction": (payload: RoomReactionPayload) => void;
  "session.revoked": () => void;
  connect: () => void;
  disconnect: () => void;
};

export type RoomPresenceAckPayload = {
  ok: boolean;
  reason?: string;
};

export type ClientToServerEvents = {
  "room.subscribe": (
    payload: RoomSubscribePayload,
    ack?: (payload: RoomSubscribeAckPayload) => void
  ) => void;
  "room.presence": (
    payload: RoomPresencePayload,
    ack?: (payload: RoomPresenceAckPayload) => void
  ) => void;
  "room.unsubscribe": (payload: RoomUnsubscribePayload) => void;
  "room.chat": (payload: RoomChatInputPayload) => void;
  "room.reaction": (payload: RoomReactionInputPayload) => void;
  "room.clock": (
    payload: RoomClockInputPayload,
    ack?: (payload: RoomClockAckPayload) => void
  ) => void;
};
