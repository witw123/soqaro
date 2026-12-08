import type { PlaybackMode, PlaybackSnapshot } from "@soqaro/shared";
import { synchronizeShuffleBagTrackIds } from "@soqaro/shared";
import type { RoomRecord } from "../room.types";
import { RoomPresenceService } from "./room-presence.service";
import {
  bumpPlaybackVersion,
  clampPositionMs,
  getCurrentQueueIndex,
  getEffectivePlaybackPositionMs,
  getTrackDurationMs,
  pausePlaybackAt
} from "./room-playback.helpers";

export class RoomPlaybackService {
  constructor(private readonly roomPresenceService: RoomPresenceService) {}

  async updatePlayback(
    record: RoomRecord,
    input: {
      action: "play" | "pause" | "seek" | "next" | "prev" | "set-mode";
      trackId?: string;
      queueItemId?: string;
      positionMs?: number;
      playbackMode?: PlaybackMode;
      actorSessionId?: string;
    }
  ): Promise<PlaybackSnapshot> {
    const playback = record.room.playback;

    if (input.action === "set-mode") {
      if (!input.playbackMode) {
        throw new Error("Playback mode is required when changing playback order.");
      }
      const previousMode = playback.playbackMode ?? "sequence";
      playback.playbackMode = input.playbackMode;
      if (input.playbackMode === "shuffle") {
        playback.shuffleBagTrackIds = synchronizeShuffleBagTrackIds(
          previousMode === "shuffle" ? playback.shuffleBagTrackIds ?? [] : [],
          record.queue.map((item) => item.trackId),
          playback.currentTrackId,
          previousMode === "shuffle" ? [] : record.queue.map((item) => item.trackId)
        );
      } else {
        playback.shuffleBagTrackIds = [];
      }
    }

    if (input.action === "next") {
      this.advanceByPlaybackMode(record, "next", input.positionMs ?? 0);
    }

    if (input.action === "prev") {
      this.advanceByPlaybackMode(record, "prev", input.positionMs ?? 0);
    }

    if (input.action === "play") {
      const queuedNext = playback.nextQueueItemId
        ? record.queue.find((item) => item.id === playback.nextQueueItemId)
        : undefined;
      let nextTrackId =
        input.trackId ??
        playback.currentTrackId ??
        queuedNext?.trackId ??
        record.queue[0]?.trackId ??
        null;
      let nextQueueItemId: string | null =
        input.queueItemId ??
        (input.trackId === undefined
          ? playback.currentQueueItemId ?? queuedNext?.id ?? null
          : null);

      if (input.queueItemId) {
        const queueItem = record.queue.find((item) => item.id === input.queueItemId);
        if (!queueItem) {
          throw new Error("Queue item not found in this room.");
        }
        nextTrackId = queueItem.trackId;
        nextQueueItemId = queueItem.id;
      }
      if (!nextQueueItemId && nextTrackId) {
        nextQueueItemId = record.queue.find((item) => item.trackId === nextTrackId)?.id ?? null;
      }
      if (!nextTrackId) {
        this.clearPlayback(playback, { bumpVersion: false });
      } else {
        const isQueueItemSwitch =
          nextQueueItemId !== null && nextQueueItemId !== playback.currentQueueItemId;
        const isTrackSwitch = nextTrackId !== playback.currentTrackId;
        const shouldRestart = isTrackSwitch || isQueueItemSwitch;
        const effectivePositionMs = getEffectivePlaybackPositionMs(record, playback);
        const durationMs = getTrackDurationMs(record, nextTrackId);
        const shouldRestartFromEnd =
          !shouldRestart &&
          playback.status === "paused" &&
          durationMs > 0 &&
          effectivePositionMs >= durationMs;
        const startPositionMs =
          input.positionMs ??
          (shouldRestart || shouldRestartFromEnd ? 0 : effectivePositionMs);
        this.applyTrackPlayback(record, nextTrackId, startPositionMs, nextQueueItemId);
        if (playback.playbackMode === "shuffle") {
          this.markShuffleTrackPlayed(record, nextTrackId);
        }
      }
    }

    if (input.action === "pause") {
      const pausePositionMs =
        input.positionMs ?? getEffectivePlaybackPositionMs(record, playback);
      pausePlaybackAt(record, pausePositionMs, { bumpMediaEpoch: false });
    }

    if (input.action === "seek") {
      playback.positionMs = clampPositionMs(
        record,
        playback.currentTrackId,
        input.positionMs ?? 0
      );
      if (playback.status === "playing") {
        playback.startedAt = new Date().toISOString();
      } else {
        playback.startedAt = null;
      }
    }

    bumpPlaybackVersion(playback);
    return this.buildPlaybackForSnapshot(record);
  }

  buildPlaybackForSnapshot(record: RoomRecord): PlaybackSnapshot {
    return { ...record.room.playback };
  }

  applyTrackPlayback(
    record: RoomRecord,
    trackId: string,
    positionMs: number,
    queueItemId: string | null
  ) {
    const playback = record.room.playback;
    const track = record.tracks.find((item) => item.id === trackId);
    if (!track) {
      throw new Error(`Track not found in room: ${trackId}`);
    }

    const isTrackSwitch = playback.currentTrackId !== trackId;
    const isQueueItemSwitch =
      queueItemId !== null && playback.currentQueueItemId !== queueItemId;

    playback.status = "playing";
    playback.currentTrackId = trackId;
    playback.currentQueueItemId = queueItemId;
    playback.positionMs = clampPositionMs(record, trackId, positionMs);
    playback.startedAt = new Date().toISOString();
    playback.nextQueueItemId = null;

    if (isTrackSwitch || isQueueItemSwitch) {
      playback.mediaEpoch += 1;
    }
  }

  advanceToNextPlayable(
    record: RoomRecord,
    options?: { positionMs?: number; wrap?: boolean }
  ): "advanced" | "paused-at-end" | "cleared" {
    const playback = record.room.playback;
    const currentIndex = getCurrentQueueIndex(record);
    const startIndex = currentIndex >= 0 ? currentIndex + 1 : 0;
    const wrap = options?.wrap === true;

    const candidate = this.findQueueItem(record, startIndex, 1, { wrap });
    if (candidate) {
      this.applyTrackPlayback(
        record,
        candidate.trackId,
        options?.positionMs ?? 0,
        candidate.id
      );
      return "advanced";
    }

    if (playback.currentTrackId) {
      const endPositionMs = getTrackDurationMs(record, playback.currentTrackId);
      pausePlaybackAt(record, endPositionMs, { bumpMediaEpoch: true });
      return "paused-at-end";
    }

    this.clearPlayback(playback, { bumpVersion: false });
    return "cleared";
  }

  private advanceByPlaybackMode(
    record: RoomRecord,
    direction: "next" | "prev",
    positionMs: number
  ) {
    const trackById = new Map(record.tracks.map((track) => [track.id, track] as const));

    if (direction === "next") {
      const playback = record.room.playback;
      const queuedNextId = playback.nextQueueItemId;
      if (queuedNextId) {
        playback.nextQueueItemId = null;
        const queuedNext = record.queue.find((item) => item.id === queuedNextId);
        if (
          queuedNext &&
          queuedNext.id !== playback.currentQueueItemId &&
          trackById.has(queuedNext.trackId)
        ) {
          this.applyTrackPlayback(record, queuedNext.trackId, positionMs, queuedNext.id);
          return "advanced" as const;
        }
      }
    }

    const mode = record.room.playback.playbackMode ?? "sequence";

    if (mode === "single") {
      const playback = record.room.playback;
      if (playback.currentTrackId && trackById.has(playback.currentTrackId)) {
        this.applyTrackPlayback(
          record,
          playback.currentTrackId,
          positionMs,
          playback.currentQueueItemId
        );
        return "advanced" as const;
      }
      return this.advanceToNextPlayable(record, { positionMs, wrap: true });
    }

    if (mode === "shuffle") {
      const randomized = this.advanceToRandomPlayable(record, positionMs);
      if (randomized) {
        return "advanced" as const;
      }

      if (record.room.playback.currentTrackId) {
        pausePlaybackAt(
          record,
          getTrackDurationMs(record, record.room.playback.currentTrackId),
          { bumpMediaEpoch: true }
        );
        return "paused-at-end" as const;
      }

      this.clearPlayback(record.room.playback, { bumpVersion: false });
      return "cleared" as const;
    }

    return direction === "next"
      ? this.advanceToNextPlayable(record, { positionMs, wrap: true })
      : this.advanceToPreviousPlayable(record, { positionMs });
  }

  private advanceToRandomPlayable(record: RoomRecord, positionMs: number) {
    const playback = record.room.playback;
    const trackIds = [...new Set(record.queue.map((item) => item.trackId))];
    if (trackIds.length === 0) {
      return false;
    }

    const trackById = new Map(record.tracks.map((track) => [track.id, track] as const));
    const bag = synchronizeShuffleBagTrackIds(
      playback.shuffleBagTrackIds ?? [],
      trackIds,
      playback.currentTrackId,
      []
    );
    playback.shuffleBagTrackIds = bag;

    let nextBag = bag;
    let candidateTrackId =
      bag.find((trackId) => trackId !== playback.currentTrackId && trackById.has(trackId)) ??
      null;

    if (!candidateTrackId && bag.length < trackIds.length) {
      const refilledBag = synchronizeShuffleBagTrackIds(
        [],
        trackIds,
        playback.currentTrackId,
        []
      );
      const refilledCandidate =
        refilledBag.find(
          (trackId) => trackId !== playback.currentTrackId && trackById.has(trackId)
        ) ?? null;
      if (refilledCandidate) {
        nextBag = refilledBag;
        candidateTrackId = refilledCandidate;
      }
    }

    if (
      !candidateTrackId &&
      playback.currentTrackId &&
      trackIds.includes(playback.currentTrackId) &&
      trackById.has(playback.currentTrackId)
    ) {
      candidateTrackId = playback.currentTrackId;
      nextBag = [];
    }

    if (!candidateTrackId) {
      return false;
    }

    const candidate = record.queue.find((item) => item.trackId === candidateTrackId);
    if (!candidate) {
      return false;
    }

    playback.shuffleBagTrackIds = nextBag.filter((trackId) => trackId !== candidateTrackId);
    this.applyTrackPlayback(record, candidate.trackId, positionMs, candidate.id);
    return true;
  }

  syncShuffleBagWithQueue(record: RoomRecord, addedTrackIds: readonly string[]) {
    const playback = record.room.playback;
    if (playback.playbackMode !== "shuffle") {
      playback.shuffleBagTrackIds = [];
      return;
    }

    playback.shuffleBagTrackIds = synchronizeShuffleBagTrackIds(
      playback.shuffleBagTrackIds ?? [],
      record.queue.map((item) => item.trackId),
      playback.currentTrackId,
      addedTrackIds
    );
  }

  private markShuffleTrackPlayed(record: RoomRecord, trackId: string) {
    const playback = record.room.playback;
    playback.shuffleBagTrackIds = synchronizeShuffleBagTrackIds(
      playback.shuffleBagTrackIds ?? [],
      record.queue.map((item) => item.trackId),
      trackId,
      []
    ).filter((candidateTrackId) => candidateTrackId !== trackId);
  }

  advanceToPreviousPlayable(
    record: RoomRecord,
    options?: { positionMs?: number }
  ): "advanced" | "restarted" | "cleared" {
    const playback = record.room.playback;
    const currentIndex = getCurrentQueueIndex(record);
    const startIndex = currentIndex > 0 ? currentIndex - 1 : record.queue.length - 1;

    const candidate = this.findQueueItem(record, startIndex, -1, { wrap: true });
    if (candidate) {
      this.applyTrackPlayback(
        record,
        candidate.trackId,
        options?.positionMs ?? 0,
        candidate.id
      );
      return "advanced";
    }

    if (
      playback.currentTrackId &&
      record.tracks.some((track) => track.id === playback.currentTrackId)
    ) {
      this.applyTrackPlayback(
        record,
        playback.currentTrackId,
        options?.positionMs ?? 0,
        playback.currentQueueItemId
      );
      return "restarted";
    }

    this.clearPlayback(playback, { bumpVersion: false });
    return "cleared";
  }

  async advanceIfTrackEnded(record: RoomRecord): Promise<boolean> {
    const playback = record.room.playback;
    if (playback.status !== "playing" || !playback.currentTrackId) {
      return false;
    }

    const durationMs = getTrackDurationMs(record, playback.currentTrackId);
    if (durationMs <= 0) {
      return false;
    }

    const positionMs = getEffectivePlaybackPositionMs(record, playback);
    if (positionMs < durationMs) {
      return false;
    }

    const activePresence = await this.roomPresenceService.getActivePresence(
      record.room.id,
      record.room.members
    );
    if (activePresence.size === 0) {
      pausePlaybackAt(record, durationMs, { bumpMediaEpoch: false });
      bumpPlaybackVersion(playback);
      return true;
    }

    this.advanceByPlaybackMode(record, "next", 0);
    bumpPlaybackVersion(playback);
    return true;
  }

  clearPlayback(playback: PlaybackSnapshot, options?: { bumpVersion?: boolean }) {
    playback.status = "paused";
    playback.currentTrackId = null;
    playback.currentQueueItemId = null;
    playback.nextQueueItemId = null;
    playback.positionMs = 0;
    playback.startedAt = null;
    playback.mediaEpoch += 1;
    if (options?.bumpVersion !== false) {
      bumpPlaybackVersion(playback);
    }
  }

  pauseIfRoomEmpty(record: RoomRecord, hasOtherOnlineMember: boolean): boolean {
    const playback = record.room.playback;
    if (hasOtherOnlineMember || playback.status !== "playing" || !playback.currentTrackId) {
      return false;
    }

    const positionMs = getEffectivePlaybackPositionMs(record, playback);
    pausePlaybackAt(record, positionMs, { bumpMediaEpoch: false });
    bumpPlaybackVersion(playback);
    return true;
  }

  private findQueueItem(
    record: RoomRecord,
    startIndex: number,
    direction: 1 | -1,
    options: { wrap: boolean }
  ) {
    if (record.queue.length === 0) {
      return null;
    }

    const trackIds = new Set(record.tracks.map((track) => track.id));
    const visited = new Set<number>();
    let index = startIndex;

    while (index >= 0 && index < record.queue.length && !visited.has(index)) {
      visited.add(index);
      const item = record.queue[index]!;
      if (trackIds.has(item.trackId)) {
        return item;
      }
      index += direction;
    }

    if (!options.wrap) {
      return null;
    }

    if (direction > 0) {
      for (let i = 0; i < startIndex && i < record.queue.length; i += 1) {
        if (visited.has(i)) continue;
        const item = record.queue[i]!;
        if (trackIds.has(item.trackId)) {
          return item;
        }
      }
    } else {
      for (let i = record.queue.length - 1; i > startIndex && i >= 0; i -= 1) {
        if (visited.has(i)) continue;
        const item = record.queue[i]!;
        if (trackIds.has(item.trackId)) {
          return item;
        }
      }
    }

    return null;
  }

  getEffectivePlaybackPositionMs(record: RoomRecord, playback: PlaybackSnapshot) {
    return getEffectivePlaybackPositionMs(record, playback);
  }
}
