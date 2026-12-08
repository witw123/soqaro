"use client";

import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type MutableRefObject,
  type ReactNode
} from "react";
import type { PlaybackSnapshot } from "@soqaro/shared";
import { getPlaybackEffectivePositionMs } from "@/features/playback/use-room-playback";

const RoomLyricsPositionContext = createContext(0);

export function useRoomLyricsPositionMs() {
  return useContext(RoomLyricsPositionContext);
}

type RoomLyricsPositionProviderProps = {
  playback: PlaybackSnapshot;
  currentPlaybackPositionRef?: MutableRefObject<number>;
  currentTrackDuration: number;
  isPlaying: boolean;
  playbackPositionKey: string;
  children: ReactNode;
};

export function RoomLyricsPositionProvider({
  playback,
  currentPlaybackPositionRef,
  currentTrackDuration,
  isPlaying,
  playbackPositionKey,
  children
}: RoomLyricsPositionProviderProps) {
  const [positionMs, setPositionMs] = useState(playback.positionMs);
  const playbackRef = useRef(playback);
  playbackRef.current = playback;

  useEffect(() => {
    const updatePosition = () => {
      const livePosition = currentPlaybackPositionRef?.current;
      if (typeof livePosition === "number" && livePosition > 0) {
        setPositionMs(livePosition);
        return;
      }
      setPositionMs(
        getPlaybackEffectivePositionMs(playbackRef.current, currentTrackDuration)
      );
    };

    updatePosition();
    if (!isPlaying || playbackRef.current.status !== "playing") return;

    const timer = window.setInterval(updatePosition, 100);
    return () => window.clearInterval(timer);
  }, [
    currentPlaybackPositionRef,
    currentTrackDuration,
    isPlaying,
    playbackPositionKey
  ]);

  return (
    <RoomLyricsPositionContext.Provider value={positionMs}>
      {children}
    </RoomLyricsPositionContext.Provider>
  );
}
