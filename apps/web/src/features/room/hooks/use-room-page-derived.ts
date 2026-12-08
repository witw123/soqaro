"use client";

import { useMemo, useRef } from "react";
import type { RoomSnapshot } from "@soqaro/shared";

type StableTrackMeta = Pick<
  RoomSnapshot["tracks"][number],
  | "id"
  | "title"
  | "artist"
  | "album"
  | "lyrics"
  | "durationMs"
  | "bitrate"
  | "artworkUrl"
  | "ownerSessionId"
  | "ownerNickname"
  | "sourceType"
  | "sourceRef"
>;

type UseRoomPageDerivedInput = {
  roomSnapshot: RoomSnapshot | null;
};

function resolveTrackSourceKey(track: StableTrackMeta) {
  return `${track.sourceRef.provider}:${track.sourceRef.trackId}`;
}

function areTrackMetasEqual(previous: StableTrackMeta, next: StableTrackMeta) {
  return (
    previous.id === next.id &&
    previous.title === next.title &&
    previous.artist === next.artist &&
    previous.album === next.album &&
    previous.lyrics === next.lyrics &&
    previous.durationMs === next.durationMs &&
    previous.bitrate === next.bitrate &&
    previous.artworkUrl === next.artworkUrl &&
    previous.ownerSessionId === next.ownerSessionId &&
    previous.ownerNickname === next.ownerNickname &&
    previous.sourceType === next.sourceType &&
    resolveTrackSourceKey(previous) === resolveTrackSourceKey(next)
  );
}

export function resolveStableCurrentTrack<TTrack extends StableTrackMeta>(
  previousTrack: TTrack | null,
  currentPlaybackTrackId: string | null | undefined,
  tracks: TTrack[] | null | undefined
) {
  const nextTrack = currentPlaybackTrackId
    ? (tracks?.find((track) => track.id === currentPlaybackTrackId) ?? null)
    : null;
  if (previousTrack && nextTrack && areTrackMetasEqual(previousTrack, nextTrack)) {
    return previousTrack;
  }

  return nextTrack;
}

export function resolveRoomPagePlaybackState(input: UseRoomPageDerivedInput) {
  const roomPlayback = input.roomSnapshot?.room.playback ?? null;
  const currentPlaybackTrackId = roomPlayback?.currentTrackId ?? null;
  const playbackMediaEpoch = roomPlayback?.mediaEpoch ?? null;
  const playbackQueueVersion = roomPlayback?.queueVersion ?? null;
  const playbackRevision = roomPlayback?.playbackRevision ?? null;
  const playbackStatus = roomPlayback?.status ?? null;

  return {
    roomPlayback,
    currentPlaybackTrackId,
    playbackMediaEpoch,
    playbackQueueVersion,
    playbackRevision,
    playbackStatus
  };
}

export function useRoomPageDerived({ roomSnapshot }: UseRoomPageDerivedInput) {
  const roomPlayback = roomSnapshot?.room.playback ?? null;
  const currentPlaybackTrackId = roomPlayback?.currentTrackId ?? null;
  const playbackMediaEpoch = roomPlayback?.mediaEpoch ?? null;
  const playbackQueueVersion = roomPlayback?.queueVersion ?? null;
  const playbackRevision = roomPlayback?.playbackRevision ?? null;
  const playbackStatus = roomPlayback?.status ?? null;

  const currentTrackRef = useRef<RoomSnapshot["tracks"][number] | null>(null);
  const currentTrack = useMemo(
    () =>
      resolveStableCurrentTrack(
        currentTrackRef.current,
        currentPlaybackTrackId,
        roomSnapshot?.tracks
      ),
    [currentPlaybackTrackId, roomSnapshot?.tracks]
  );
  currentTrackRef.current = currentTrack;

  return {
    roomPlayback,
    currentPlaybackTrackId,
    playbackMediaEpoch,
    playbackQueueVersion,
    playbackRevision,
    playbackStatus,
    currentTrack
  };
}
