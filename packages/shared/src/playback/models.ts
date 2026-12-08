import { z } from "zod";

export const playbackModeSchema = z.enum(["sequence", "shuffle", "single"]);
export type PlaybackMode = z.infer<typeof playbackModeSchema>;

export const playbackSnapshotSchema = z.object({
  status: z.enum(["playing", "paused"]),
  currentTrackId: z.string().nullable(),
  currentQueueItemId: z.string().nullable(),
  positionMs: z.number().int().nonnegative(),
  startedAt: z.string().datetime().nullable(),
  queueVersion: z.number().int().positive(),
  playbackRevision: z.number().int().positive().default(1),
  mediaEpoch: z.number().int().nonnegative(),
  playbackMode: playbackModeSchema.optional(),
  shuffleBagTrackIds: z.array(z.string()).optional(),
  nextQueueItemId: z.string().nullable().optional()
});

export type PlaybackSnapshot = z.infer<typeof playbackSnapshotSchema>;
