"use client";

import { useCallback, type MutableRefObject } from "react";
import type { QueueItem, RoomSnapshot } from "@soqaro/shared";

type UseRoomPlaybackActionsInput = {
  currentPlaybackPositionRef: MutableRefObject<number>;
  roomSnapshot: RoomSnapshot | null;
  addToQueue: (trackId: string) => Promise<QueueItem | null>;
  playTrack: (trackId?: string) => Promise<unknown>;
  playQueueItem: (queueItemId: string) => Promise<unknown>;
  prevTrack: () => Promise<unknown>;
  nextTrack: () => Promise<unknown>;
  unlockDirectAudio: () => Promise<boolean>;
};

export function useRoomPlaybackActions({
  currentPlaybackPositionRef,
  roomSnapshot,
  addToQueue,
  playTrack,
  playQueueItem,
  prevTrack,
  nextTrack,
  unlockDirectAudio
}: UseRoomPlaybackActionsInput) {
  const handlePlaybackPositionChange = useCallback(
    (positionMs: number) => {
      currentPlaybackPositionRef.current = positionMs;
    },
    [currentPlaybackPositionRef]
  );

  const handlePlayTrack = useCallback(
    async (trackId?: string) => {
      const existingQueueItem = trackId
        ? (roomSnapshot?.queue.find((item) => item.trackId === trackId) ?? null)
        : null;
      const queueItem =
        trackId && !existingQueueItem ? await addToQueue(trackId) : existingQueueItem;
      if (trackId && !queueItem) return;

      if (queueItem) {
        await playQueueItem(queueItem.id);
        return;
      }
      await playTrack(trackId);
    },
    [addToQueue, playQueueItem, playTrack, roomSnapshot?.queue]
  );

  const handlePlayQueueItem = useCallback(
    async (queueItemId: string) => {
      await playQueueItem(queueItemId);
    },
    [playQueueItem]
  );

  const handlePrevTrack = useCallback(async () => {
    await prevTrack();
  }, [prevTrack]);

  const handleNextTrack = useCallback(async () => {
    await nextTrack();
  }, [nextTrack]);

  const handleAudioUnlock = useCallback(async () => {
    await unlockDirectAudio();
  }, [unlockDirectAudio]);

  return {
    handleAudioUnlock,
    handleNextTrack,
    handlePlayQueueItem,
    handlePlaybackPositionChange,
    handlePlayTrack,
    handlePrevTrack
  };
}
