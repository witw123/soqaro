import { useCallback } from "react";
import { soqaroApi } from "@/lib/network/soqaro-api";
import { toProviderTrackRecord } from "@/features/playlist/local-playlist-mappers";
import { toProviderErrorMessage, type Track } from "./search-ui-primitives";
import type { useLocalPlayer } from "@/features/playback/local-player-context";

export async function resolveTrackArtwork(track: Track): Promise<Track> {
  if (track.artworkUrl) return track;
  try {
    if (track.provider === "netease") {
      return await soqaroApi.getNeteaseTrack(track.providerTrackId);
    }
    if (track.provider === "qqmusic") {
      return await soqaroApi.getQqMusicTrack(track.providerTrackId);
    }
    if (track.provider === "bilibili") {
      const bvid = track.bvid ?? track.providerTrackId.split(":")[0]!;
      const detail = await soqaroApi.getBilibiliView(bvid);
      return {
        ...track,
        artworkUrl: detail.pic
      };
    }
    return track;
  } catch {
    return track;
  }
}

type ProviderTrackActionsOptions = {
  player: ReturnType<typeof useLocalPlayer>;
  pending: string | null;
  setPending: (value: string | null) => void;
  setErrorMessage: (message: string | null) => void;
  setStatusMessage: (message: string | null) => void;
};

export function useProviderTrackActions({
  player,
  pending,
  setPending,
  setErrorMessage,
  setStatusMessage
}: ProviderTrackActionsOptions) {
  const playProviderTrack = useCallback(async (track: Track) => {
    if (pending) return;
    setPending(`play:${track.provider}:${track.providerTrackId}`);
    setErrorMessage(null);
    try {
      await player.playTrack(toProviderTrackRecord(track));
      setStatusMessage(`正在播放《${track.title}》`);
    } catch (error) {
      setErrorMessage(toProviderErrorMessage(error, track.provider));
    } finally {
      setPending(null);
    }
  }, [pending, player, setErrorMessage, setPending, setStatusMessage]);

  const queueProviderTrack = useCallback(async (track: Track) => {
    if (pending) return;
    setPending(`queue:${track.provider}:${track.providerTrackId}`);
    setErrorMessage(null);
    try {
      player.addToQueue(toProviderTrackRecord(track));
      setStatusMessage(`《${track.title}》已加入播放队列。`);
    } catch (error) {
      setErrorMessage(toProviderErrorMessage(error, track.provider));
    } finally {
      setPending(null);
    }
  }, [pending, player, setErrorMessage, setPending, setStatusMessage]);

  return {
    playProviderTrack,
    queueProviderTrack
  };
}
