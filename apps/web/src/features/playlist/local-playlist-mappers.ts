import type {
  BilibiliTrackCandidate,
  NeteaseTrackCandidate,
  ProviderLyrics,
  QqMusicTrackCandidate,
  TrackSourceType
} from "@soqaro/shared";

export type ProviderTrack = NeteaseTrackCandidate | QqMusicTrackCandidate | BilibiliTrackCandidate;

export type LocalPlaylistTrackRecord = {
  id: string;
  title: string;
  artist: string;
  album: string | null;
  durationMs: number;
  bitrate?: number | null;
  artworkUrl: string | null;
  lyrics: string | null;
  translatedLyrics?: string | null;
  romanizedLyrics?: string | null;
  provider: TrackSourceType;
  providerTrackId: string;
  streamUrl?: string | null;
  localRelativePath?: string | null;
  createdAt: string;
  updatedAt: string;
};

export function providerTrackKey(provider: string, providerTrackId: string): string {
  return `provider:${provider}:${providerTrackId}`;
}

export function localPlaylistTrackId(track: ProviderTrack): string {
  return providerTrackKey(track.provider, track.providerTrackId);
}

export function toProviderTrackRecord(
  track: ProviderTrack,
  lyrics?: ProviderLyrics | null
): LocalPlaylistTrackRecord {
  const now = new Date().toISOString();
  return {
    id: localPlaylistTrackId(track),
    title: track.title,
    artist: track.artist,
    album: track.album,
    durationMs: track.durationMs,
    artworkUrl: track.artworkUrl,
    lyrics: lyrics?.wordSyncedLyric ?? lyrics?.plainLyric ?? null,
    translatedLyrics: lyrics?.translatedLyric ?? null,
    romanizedLyrics: lyrics?.romanizedLyric ?? null,
    provider: track.provider,
    providerTrackId: track.providerTrackId,
    createdAt: now,
    updatedAt: now
  };
}
