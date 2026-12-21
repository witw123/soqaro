import { LOCAL_CACHE_AUDIO_RELATIVE_PATH } from "@/features/library/local-root-storage";
import type { ProviderAudioQuality } from "@/lib/network/soqaro-api";

export function formatStorageBytes(value: number): string {
  const safe = Number.isFinite(value) && value > 0 ? value : 0;
  if (safe < 1024) return `${Math.round(safe)} B`;
  if (safe < 1024 ** 2) return `${(safe / 1024).toFixed(1)} KB`;
  if (safe < 1024 ** 3) return `${(safe / 1024 ** 2).toFixed(1)} MB`;
  return `${(safe / 1024 ** 3).toFixed(2)} GB`;
}

export function formatStoragePercent(part: number, total: number): string {
  if (!Number.isFinite(part) || !Number.isFinite(total) || total <= 0 || part <= 0) {
    return "0%";
  }
  const ratio = (part / total) * 100;
  if (ratio < 1) return "<1%";
  if (ratio >= 99.5 && part < total) return "99%";
  return `${Math.round(ratio)}%`;
}

function padTwo(value: number): string {
  return String(value).padStart(2, "0");
}

export function formatStorageClock(timestampMs: number): string {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) return "";
  const date = new Date(timestampMs);
  return `${padTwo(date.getHours())}:${padTwo(date.getMinutes())}:${padTwo(date.getSeconds())}`;
}

export function formatStorageTimestamp(timestampMs: number, nowMs = Date.now()): string {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) return "—";
  const date = new Date(timestampMs);
  const now = new Date(nowMs);
  const timeText = `${padTwo(date.getHours())}:${padTwo(date.getMinutes())}`;

  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfDate = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const dayDiff = Math.round((startOfToday - startOfDate) / 86_400_000);

  if (dayDiff === 0) return `今天 ${timeText}`;
  if (dayDiff === 1) return `昨天 ${timeText}`;
  if (date.getFullYear() === now.getFullYear()) {
    return `${padTwo(date.getMonth() + 1)}-${padTwo(date.getDate())} ${timeText}`;
  }
  return `${date.getFullYear()}-${padTwo(date.getMonth() + 1)}-${padTwo(date.getDate())}`;
}

export function resolveCacheDirectoryPath(rootName: string | null): string {
  if (!rootName) return LOCAL_CACHE_AUDIO_RELATIVE_PATH;
  const trimmed = rootName.replace(/[\\/]+$/, "");
  if (trimmed.includes("\\")) {
    return `${trimmed}\\${LOCAL_CACHE_AUDIO_RELATIVE_PATH.replace(/\//g, "\\")}`;
  }
  return `${trimmed}/${LOCAL_CACHE_AUDIO_RELATIVE_PATH}`;
}

export function getStorageProviderLabel(provider: string): string {
  switch (provider.toLowerCase()) {
    case "netease":
      return "网易云音乐";
    case "qqmusic":
      return "QQ 音乐";
    case "bilibili":
      return "哔哩哔哩";
    case "alist":
      return "AList";
    default:
      return "其他来源";
  }
}

export function getStorageQualityLabel(
  quality: ProviderAudioQuality | "unknown" | null
): string {
  switch (quality) {
    case "hires":
      return "Hi-Res";
    case "lossless":
      return "无损";
    case "exhigh":
      return "极高 320k";
    case "high":
      return "较高 192k";
    case "standard":
      return "标准 128k";
    default:
      return "未标记";
  }
}

export function getStorageProviderTone(provider: string): string {
  switch (provider.toLowerCase()) {
    case "netease":
      return "var(--red-9)";
    case "qqmusic":
      return "var(--green-9)";
    case "bilibili":
      return "var(--blue-9)";
    case "alist":
      return "var(--amber-9)";
    default:
      return "var(--slate-9)";
  }
}
