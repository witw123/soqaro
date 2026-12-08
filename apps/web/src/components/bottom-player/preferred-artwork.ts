"use client";

import type { TrackMeta } from "@soqaro/shared";

type ArtworkTrack = Pick<TrackMeta, "id" | "artworkUrl" | "sourceRef"> | null;

export function isBrowserLocalArtworkUrl(value: string | null | undefined): value is string {
  return Boolean(value?.trim() && /^(?:data|blob):/i.test(value.trim()));
}

export function resolvePreferredArtworkUrl(
  localArtworkUrl: string | null | undefined,
  remoteArtworkUrl: string | null | undefined
) {
  const normalizedLocalArtworkUrl = localArtworkUrl?.trim() || null;
  if (isBrowserLocalArtworkUrl(normalizedLocalArtworkUrl)) {
    return normalizedLocalArtworkUrl;
  }
  const normalizedRemoteArtworkUrl = remoteArtworkUrl?.trim() || null;
  if (isBrowserLocalArtworkUrl(normalizedRemoteArtworkUrl)) {
    return normalizedRemoteArtworkUrl;
  }
  return normalizedRemoteArtworkUrl;
}

export function usePreferredArtworkUrl(track: ArtworkTrack) {
  return track?.artworkUrl?.trim() || null;
}
