import {
  synchronizeShuffleBagTrackIds,
  takeNextShuffleTrack,
  type PlaybackMode,
  type PlaybackSnapshot,
  type TrackMeta
} from "@soqaro/shared";
import type { LocalPlaylistTrackRecord } from "@/features/playlist/local-playlist-mappers";
import {
  hasPlayableTrackSource,
  resolveTrackDirectPlaybackSource,
  type ProviderAudioQuality,
  type ResolvedTrackAudioSource
} from "@/lib/network/soqaro-api";
import { apiBaseUrl } from "@/lib/network/api-client";
import {
  readCachedTrackAudioFile,
  readLocalRootAudioFile
} from "@/features/library/local-root-storage";

export type ResolvedLocalAudioSource = ResolvedTrackAudioSource & {
  objectUrl?: boolean;
  cacheHit?: boolean;
};

export const localQueueOwnerId = "personal-queue";

export function buildLocalQueueItemId(trackId: string) {
  return `local-queue:${trackId}`;
}

export function firstMetadataText(...values: Array<string | null | undefined>) {
  return values.find((value) => Boolean(value?.trim()))?.trim() ?? null;
}

export function toTrackMeta(track: LocalPlaylistTrackRecord): TrackMeta {
  return {
    id: track.id,
    title: firstMetadataText(track.title) ?? "未命名歌曲",
    artist: firstMetadataText(track.artist) ?? "未知歌手",
    album: track.album ?? null,
    durationMs: Number.isFinite(track.durationMs) ? track.durationMs : 0,
    bitrate: track.bitrate ?? null,
    lyrics: track.lyrics ?? null,
    translatedLyrics: track.translatedLyrics ?? null,
    romanizedLyrics: track.romanizedLyrics ?? null,
    artworkUrl: track.artworkUrl ?? null,
    ownerSessionId: localQueueOwnerId,
    ownerNickname: "个人播放",
    sourceType: track.provider,
    sourceRef: {
      provider: track.provider,
      trackId: track.providerTrackId
    }
  };
}

export function isLocalRecordPlayable(track: LocalPlaylistTrackRecord): boolean {
  if (track.localRelativePath?.trim()) {
    return true;
  }
  if (track.streamUrl?.trim()) {
    return true;
  }
  return hasPlayableTrackSource({
    sourceType: track.provider,
    sourceRef: {
      provider: track.provider,
      trackId: track.providerTrackId
    }
  });
}

export async function resolveLocalRecordPlaybackSource(
  track: LocalPlaylistTrackRecord,
  quality: ProviderAudioQuality,
  signal?: AbortSignal
): Promise<ResolvedLocalAudioSource | null> {
  const localPath = track.localRelativePath?.trim();
  if (localPath) {
    const file = await readLocalRootAudioFile(localPath);
    if (!file) {
      throw new Error("无法读取本地音频文件，请确认已授权本地根目录。");
    }
    return {
      url: URL.createObjectURL(file),
      useCredentials: false,
      mimeType: file.type || null,
      objectUrl: true,
      cacheHit: true
    };
  }

  const explicitUrl = track.streamUrl?.trim();
  if (explicitUrl) {
    if (explicitUrl.startsWith("/v1/")) {
      return {
        url: `${apiBaseUrl}${explicitUrl}`,
        useCredentials: true
      };
    }
    const isApiProxy = apiBaseUrl ? explicitUrl.startsWith(`${apiBaseUrl}/v1/`) : false;
    return {
      url: explicitUrl,
      useCredentials: isApiProxy
    };
  }

  const cachedFile = await readCachedTrackAudioFile(
    track.provider,
    track.providerTrackId,
    quality
  ).catch(() => null);
  if (cachedFile) {
    return {
      url: URL.createObjectURL(cachedFile),
      useCredentials: false,
      mimeType: cachedFile.type || null,
      objectUrl: true,
      cacheHit: true
    };
  }

  return resolveTrackDirectPlaybackSource(
    {
      sourceType: track.provider,
      sourceRef: {
        provider: track.provider,
        trackId: track.providerTrackId
      }
    },
    quality,
    signal
  );
}

export function buildLocalPlaybackSnapshot(input: {
  record: LocalPlaylistTrackRecord | null;
  status: PlaybackSnapshot["status"];
  positionMs: number;
  startedAt?: string | null;
  playbackMode: PlaybackMode;
  playbackRevision: number;
  mediaEpoch: number;
  nextQueueItemId: string | null;
  queue: readonly LocalPlaylistTrackRecord[];
}): PlaybackSnapshot | null {
  if (!input.record) return null;

  return {
    status: input.status,
    currentTrackId: input.record.id,
    currentQueueItemId: input.queue.some((track) => track.id === input.record?.id)
      ? buildLocalQueueItemId(input.record.id)
      : null,
    positionMs: Math.max(0, Math.round(input.positionMs)),
    startedAt: input.startedAt ?? null,
    queueVersion: 1,
    playbackRevision: input.playbackRevision,
    mediaEpoch: input.mediaEpoch,
    playbackMode: input.playbackMode,
    nextQueueItemId: input.nextQueueItemId
  };
}

export function resolveBatchPlaySelection(input: {
  tracks: readonly LocalPlaylistTrackRecord[];
  playbackMode: PlaybackMode;
  startIndex?: number;
  isPlayable: (track: LocalPlaylistTrackRecord) => boolean;
  random?: () => number;
}): { selectedIndex: number; shuffleBag: string[] } {
  const { tracks, playbackMode, startIndex, isPlayable, random = Math.random } = input;
  if (tracks.length === 0) {
    return { selectedIndex: -1, shuffleBag: [] };
  }

  if (typeof startIndex === "number" && Number.isFinite(startIndex)) {
    const selectedIndex = Math.min(Math.max(0, Math.floor(startIndex)), tracks.length - 1);
    return {
      selectedIndex,
      shuffleBag:
        playbackMode === "shuffle"
          ? synchronizeShuffleBagTrackIds(
              [],
              tracks.map((track) => track.id),
              tracks[selectedIndex]?.id ?? null,
              [],
              random
            )
          : []
    };
  }

  if (playbackMode === "shuffle") {
    const selection = takeNextShuffleTrack(tracks, [], null, isPlayable, random);
    const pickedIndex = selection.track
      ? tracks.findIndex((track) => track.id === selection.track?.id)
      : -1;
    return {
      selectedIndex:
        pickedIndex >= 0
          ? pickedIndex
          : Math.min(tracks.length - 1, Math.max(0, Math.floor(random() * tracks.length))),
      shuffleBag: selection.bag
    };
  }

  return { selectedIndex: 0, shuffleBag: [] };
}

export function pushPlayedTrackHistory(
  history: readonly string[],
  previousTrackId: string | null | undefined,
  nextTrackId: string,
  maxEntries = 50
): string[] {
  if (!previousTrackId || previousTrackId === nextTrackId) {
    return [...history];
  }
  const filtered = history.filter((id) => id !== previousTrackId);
  filtered.push(previousTrackId);
  if (filtered.length > maxEntries) {
    filtered.splice(0, filtered.length - maxEntries);
  }
  return filtered;
}

export function popPreviousPlayedTrackIndex(
  history: readonly string[],
  records: readonly LocalPlaylistTrackRecord[],
  currentTrackId: string | null | undefined
): { index: number; remainingHistory: string[] } {
  const remaining = [...history];
  while (remaining.length > 0) {
    const candidateId = remaining.pop();
    if (!candidateId || candidateId === currentTrackId) continue;
    const index = records.findIndex((track) => track.id === candidateId);
    if (index >= 0) {
      return { index, remainingHistory: remaining };
    }
  }
  return { index: -1, remainingHistory: remaining };
}
