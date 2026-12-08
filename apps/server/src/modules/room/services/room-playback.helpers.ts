import type { PlaybackSnapshot } from "@soqaro/shared";
import type { RoomRecord } from "../room.types";

export function clampPositionMs(
  record: RoomRecord,
  trackId: string | null,
  positionMs: number
): number {
  const normalized = Math.max(0, Math.floor(positionMs));
  if (!trackId) {
    return normalized;
  }

  const track = record.tracks.find((item) => item.id === trackId);
  if (!track?.durationMs || track.durationMs <= 0) {
    return normalized;
  }

  return Math.min(normalized, track.durationMs);
}

export function getTrackDurationMs(record: RoomRecord, trackId: string | null): number {
  if (!trackId) {
    return 0;
  }
  const track = record.tracks.find((item) => item.id === trackId);
  return track?.durationMs && track.durationMs > 0 ? track.durationMs : 0;
}

export function getEffectivePlaybackPositionMs(
  record: RoomRecord,
  playback: PlaybackSnapshot
): number {
  if (
    playback.status !== "playing" ||
    !playback.currentTrackId ||
    !playback.startedAt
  ) {
    return clampPositionMs(record, playback.currentTrackId, playback.positionMs);
  }

  const startedAtMs = new Date(playback.startedAt).getTime();
  if (!Number.isFinite(startedAtMs)) {
    return clampPositionMs(record, playback.currentTrackId, playback.positionMs);
  }

  const elapsedMs = Math.max(0, Date.now() - startedAtMs);
  return clampPositionMs(record, playback.currentTrackId, playback.positionMs + elapsedMs);
}

export function getCurrentQueueIndex(record: RoomRecord): number {
  const currentQueueItemId = record.room.playback.currentQueueItemId;
  if (currentQueueItemId) {
    const byQueueItemId = record.queue.findIndex((item) => item.id === currentQueueItemId);
    if (byQueueItemId >= 0) {
      return byQueueItemId;
    }
  }

  const currentTrackId = record.room.playback.currentTrackId;
  if (!currentTrackId) {
    return -1;
  }

  return record.queue.findIndex((item) => item.trackId === currentTrackId);
}

export function isPlaybackAdvanceDue(record: RoomRecord): boolean {
  const playback = record.room.playback;
  if (playback.status !== "playing" || !playback.currentTrackId) {
    return false;
  }

  const durationMs = getTrackDurationMs(record, playback.currentTrackId);
  if (durationMs <= 0) {
    return false;
  }

  return getEffectivePlaybackPositionMs(record, playback) >= durationMs;
}

export function bumpPlaybackVersion(playback: PlaybackSnapshot): void {
  playback.playbackRevision += 1;
}

export function pausePlaybackAt(
  record: RoomRecord,
  positionMs: number,
  options: { bumpMediaEpoch: boolean }
): void {
  const playback = record.room.playback;
  playback.status = "paused";
  playback.positionMs = clampPositionMs(record, playback.currentTrackId, positionMs);
  playback.startedAt = null;

  if (options.bumpMediaEpoch) {
    playback.mediaEpoch += 1;
  }
}
