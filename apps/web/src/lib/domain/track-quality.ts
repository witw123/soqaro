import type { TrackMeta } from "@soqaro/shared";
import type { AudioQualityPreference } from "@/features/settings/settings-store";

export type TrackQualityInput = {
  quality?: string | null;
  audioQuality?: string | null;
  bitrate?: number | null;
  codec?: string | null;
  mimeType?: string | null;
  sizeBytes?: number | null;
  durationMs?: number | null;
  sourceType?: string | null;
  sourceRef?: { provider?: string | null } | null;
  provider?: string | null;
};

export type TrackQualityDisplay = {
  label: string;
  tier: "hires" | "lossless" | "standard";
};

const QUALITY_PREFERENCE_LABELS: Record<AudioQualityPreference, string> = {
  hires: "Hi-Res",
  lossless: "无损",
  exhigh: "极高",
  high: "较高",
  standard: "标准"
};

const QUALITY_SHORT_LABELS: Record<AudioQualityPreference, TrackQualityDisplay> = {
  hires: { label: "Hi-Res", tier: "hires" },
  lossless: { label: "无损", tier: "lossless" },
  exhigh: { label: "320k", tier: "standard" },
  high: { label: "192k", tier: "standard" },
  standard: { label: "128k", tier: "standard" }
};

const BILIBILI_QUALITY_SHORT_LABELS: Record<AudioQualityPreference, TrackQualityDisplay> = {
  hires: { label: "192k", tier: "standard" },
  lossless: { label: "192k", tier: "standard" },
  exhigh: { label: "192k", tier: "standard" },
  high: { label: "132k", tier: "standard" },
  standard: { label: "64k", tier: "standard" }
};

export function isQualityAdjustableProvider(provider: string | null | undefined): boolean {
  return provider === "netease" || provider === "qqmusic" || provider === "bilibili";
}

export function resolveTrackProvider(
  track: Pick<TrackMeta, "sourceType" | "sourceRef"> | { sourceType?: string | null; sourceRef?: { provider?: string | null } | null; provider?: string | null } | null | undefined
): string | null {
  if (!track) return null;
  if ("sourceRef" in track && track.sourceRef?.provider) {
    return track.sourceRef.provider;
  }
  if ("sourceType" in track && track.sourceType) {
    return track.sourceType;
  }
  if ("provider" in track && track.provider) {
    return track.provider;
  }
  return null;
}

export function canAdjustAudioQualityForTrack(
  track: Parameters<typeof resolveTrackProvider>[0]
): boolean {
  if (!track) return true;
  return isQualityAdjustableProvider(resolveTrackProvider(track));
}

export function formatAudioQualityPreferenceLabel(quality: AudioQualityPreference): string {
  return QUALITY_PREFERENCE_LABELS[quality];
}

function isLosslessAudioFormat(codec: string | null | undefined, mimeType: string | null | undefined): boolean {
  const normalized = `${codec ?? ""} ${mimeType ?? ""}`.toLowerCase();
  return (
    normalized.includes("flac") ||
    normalized.includes("alac") ||
    normalized.includes("wav") ||
    normalized.includes("aiff") ||
    normalized.includes("ape") ||
    normalized.includes("pcm")
  );
}

function normalizeBitrateLabel(bitrate: number): string {
  const kbps = Math.round(bitrate / 1_000);
  if (kbps >= 290 && kbps <= 340) return "320k";
  if (kbps >= 180 && kbps <= 205) return "192k";
  if (kbps >= 115 && kbps <= 140) return "128k";
  return `${kbps}k`;
}

export function resolveTrackQualityDisplay(
  track: TrackQualityInput | null | undefined
): TrackQualityDisplay | null {
  if (!track) return null;

  if (isLosslessAudioFormat(track.codec, track.mimeType)) {
    if (
      track.audioQuality === "hires" ||
      track.quality === "hires" ||
      (typeof track.bitrate === "number" && track.bitrate >= 1_500_000)
    ) {
      return { label: "Hi-Res", tier: "hires" };
    }
    return { label: "无损", tier: "lossless" };
  }

  if (typeof track.bitrate === "number" && Number.isFinite(track.bitrate) && track.bitrate > 0) {
    return {
      label: normalizeBitrateLabel(track.bitrate),
      tier: "standard"
    };
  }

  const rawQuality = track.quality ?? track.audioQuality;
  if (
    rawQuality === "hires" ||
    rawQuality === "lossless" ||
    rawQuality === "exhigh" ||
    rawQuality === "high" ||
    rawQuality === "standard"
  ) {
    if (resolveTrackProvider(track) === "bilibili") {
      return BILIBILI_QUALITY_SHORT_LABELS[rawQuality];
    }
    return QUALITY_SHORT_LABELS[rawQuality];
  }

  if (
    track.mimeType &&
    typeof track.sizeBytes === "number" &&
    track.sizeBytes > 0 &&
    typeof track.durationMs === "number" &&
    track.durationMs > 0
  ) {
    const estimatedKbps = Math.round((track.sizeBytes * 8) / track.durationMs);
    if (estimatedKbps >= 500) {
      return { label: "无损", tier: "lossless" };
    }
    if (estimatedKbps >= 270) {
      return { label: "320k", tier: "standard" };
    }
    if (estimatedKbps >= 165) {
      return { label: "192k", tier: "standard" };
    }
    if (estimatedKbps >= 64) {
      return { label: "128k", tier: "standard" };
    }
  }

  return null;
}
