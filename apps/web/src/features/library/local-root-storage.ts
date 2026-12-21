"use client";

import type {
  RepositoryDirectoryHandle,
  RepositoryFileHandle
} from "./directory-handle";
import { getNativeStorageDirectory, hasNativeStorage } from "./native-storage";
import type { LocalPlaylistTrackRecord } from "@/features/playlist/local-playlist-mappers";
import { invokeTauri, isTauriRuntime } from "@/lib/desktop/tauri";
import { apiBaseUrl } from "@/lib/network/api-client";
import type { ProviderAudioQuality } from "@/lib/network/soqaro-api";

export const localRootStorageChangingEvent = "soqaro-local-root-storage-changing";
export const localRootStorageChangedEvent = "soqaro-local-root-storage-changed";

const HANDLE_DB_NAME = "soqaro-local-root-v1";
const HANDLE_STORE_NAME = "handles";
const HANDLE_RECORD_KEY = "root";
const REPOSITORY_DIR = ".soqaro";
const CACHE_AUDIO_SEGMENTS = [REPOSITORY_DIR, "cache", "audio"] as const;
export const LOCAL_CACHE_AUDIO_RELATIVE_PATH = ".soqaro/cache/audio";
export const MAX_CACHED_AUDIO_BYTES = 120 * 1024 * 1024;
const CACHED_AUDIO_EXTENSIONS = ["m4a", "mp3", "flac", "ogg", "webm", "wav", "aac", "opus"] as const;
const CACHED_AUDIO_QUALITIES = new Set<ProviderAudioQuality>([
  "standard",
  "high",
  "exhigh",
  "lossless",
  "hires"
]);
const KNOWN_CACHE_PROVIDERS = new Set(["netease", "qqmusic", "bilibili", "alist"]);

const AUDIO_FILE_EXTENSIONS = new Set([
  "mp3",
  "flac",
  "m4a",
  "wav",
  "ogg",
  "aac",
  "opus",
  "webm"
]);

const CACHE_AUDIO_PREFIX = ".soqaro/cache/audio/";

type DirectoryPickerWindow = Window & {
  showDirectoryPicker?: (options?: {
    mode?: "read" | "readwrite";
  }) => Promise<RepositoryDirectoryHandle>;
};

export type LocalRootStorageState = {
  supported: boolean;
  fixedRoot: boolean;
  directoryName: string | null;
  permission: PermissionState | null;
};

export type LocalStorageBucketStats = {
  fileCount: number;
  bytes: number;
};

export type StorageFormatBreakdown = {
  extension: string;
  fileCount: number;
  bytes: number;
};

export type StorageProviderBreakdown = {
  provider: string;
  fileCount: number;
  bytes: number;
};

export type StorageQualityBreakdown = {
  quality: ProviderAudioQuality | "unknown";
  fileCount: number;
  bytes: number;
};

export type StorageDirectoryBreakdown = {
  directory: string;
  fileCount: number;
  bytes: number;
};

export type CachedAudioFileEntry = {
  fileName: string;
  relativePath: string;
  provider: string;
  trackId: string;
  quality: ProviderAudioQuality | null;
  extension: string;
  bytes: number;
  lastModified: number;
};

export type LocalAudioFileEntry = {
  fileName: string;
  relativePath: string;
  directory: string;
  title: string;
  artist: string;
  extension: string;
  bytes: number;
  lastModified: number;
};

export type StorageResidueEntry = {
  relativePath: string;
  bytes: number;
  lastModified: number;
};

export type LocalRootStorageStats = {
  scannedAt: number;
  totalBytes: number;
  totalFileCount: number;
  cache: LocalStorageBucketStats & {
    maxSingleFileBytes: number;
    latestModified: number;
    byProvider: StorageProviderBreakdown[];
    byQuality: StorageQualityBreakdown[];
    byFormat: StorageFormatBreakdown[];
    files: CachedAudioFileEntry[];
  };
  local: LocalStorageBucketStats & {
    directoryCount: number;
    latestModified: number;
    byFormat: StorageFormatBreakdown[];
    byDirectory: StorageDirectoryBreakdown[];
    files: LocalAudioFileEntry[];
  };
  residue: LocalStorageBucketStats & {
    files: StorageResidueEntry[];
  };
};

export type LocalRootCleanResult = {
  deletedEntryCount: number;
  failedEntryCount: number;
};

export function supportsLocalRootDirectoryPicker(): boolean {
  return (
    typeof window !== "undefined" &&
    !hasNativeStorage() &&
    typeof (window as DirectoryPickerWindow).showDirectoryPicker === "function"
  );
}

export function getAudioFileExtension(fileName: string): string {
  const dotIndex = fileName.lastIndexOf(".");
  if (dotIndex <= 0 || dotIndex === fileName.length - 1) return "";
  return fileName.slice(dotIndex + 1).toLowerCase();
}

export function isSupportedAudioFileName(fileName: string): boolean {
  const ext = getAudioFileExtension(fileName);
  return ext.length > 0 && AUDIO_FILE_EXTENSIONS.has(ext);
}

export function parseCachedAudioFileName(fileName: string): {
  provider: string;
  trackId: string;
  quality: ProviderAudioQuality | null;
  extension: string;
} {
  const dotIndex = fileName.lastIndexOf(".");
  const stem = dotIndex > 0 ? fileName.slice(0, dotIndex) : fileName;
  const extension = getAudioFileExtension(fileName);
  const firstUnderscore = stem.indexOf("_");
  const lastUnderscore = stem.lastIndexOf("_");

  if (firstUnderscore > 0 && lastUnderscore > firstUnderscore) {
    const rawProvider = stem.slice(0, firstUnderscore).toLowerCase();
    const rawTrackId = stem.slice(firstUnderscore + 1, lastUnderscore);
    const rawQuality = stem.slice(lastUnderscore + 1).toLowerCase();

    if (
      KNOWN_CACHE_PROVIDERS.has(rawProvider) &&
      rawTrackId.length > 0 &&
      CACHED_AUDIO_QUALITIES.has(rawQuality as ProviderAudioQuality)
    ) {
      return {
        provider: rawProvider,
        trackId: rawTrackId,
        quality: rawQuality as ProviderAudioQuality,
        extension
      };
    }
  }

  return {
    provider: "other",
    trackId: stem,
    quality: null,
    extension
  };
}

export function inferAudioExtensionFromMime(mimeType: string | null | undefined): string {
  const normalized = (mimeType ?? "").split(";", 1)[0]?.trim().toLowerCase();
  switch (normalized) {
    case "audio/flac":
      return "flac";
    case "audio/mp4":
    case "audio/m4a":
    case "audio/x-m4a":
    case "audio/aac":
    case "video/mp4":
      return "m4a";
    case "audio/ogg":
      return "ogg";
    case "audio/wav":
    case "audio/x-wav":
      return "wav";
    case "audio/webm":
    case "video/webm":
      return "webm";
    default:
      return "mp3";
  }
}

export function parseAudioFileNameMetadata(fileName: string): {
  title: string;
  artist: string;
} {
  const withoutExt = fileName.replace(/\.[^.]+$/, "").trim();
  const dashSplit = withoutExt.split(/\s+-\s+/);
  if (dashSplit.length >= 2) {
    const artist = dashSplit[0]!.trim();
    const title = dashSplit.slice(1).join(" - ").trim();
    if (artist && title) {
      return { title, artist };
    }
  }
  return {
    title: withoutExt || fileName,
    artist: "本地歌曲"
  };
}

function shortStableHash(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function sanitizeCacheTrackId(trackId: string): string {
  const sanitized = trackId.replace(/[^a-z0-9_-]/gi, "_");
  if (sanitized.length <= 96) {
    return sanitized;
  }
  return `${sanitized.slice(0, 87)}_${shortStableHash(trackId)}`;
}

export function buildCachedAudioFilePrefix(
  provider: string,
  trackId: string,
  quality: ProviderAudioQuality
): string {
  const safeProvider = provider.replace(/[^a-z0-9_-]/gi, "_");
  const safeId = sanitizeCacheTrackId(trackId);
  const safeQuality = quality.replace(/[^a-z0-9_-]/gi, "_");
  return `${safeProvider}_${safeId}_${safeQuality}`;
}

export function buildCachedAudioFileName(
  provider: string,
  trackId: string,
  quality: ProviderAudioQuality,
  mimeType?: string | null
): string {
  const prefix = buildCachedAudioFilePrefix(provider, trackId, quality);
  const ext = inferAudioExtensionFromMime(mimeType);
  return `${prefix}.${ext}`;
}

export function isDirectCacheEligibleUrl(url: string, useCredentials: boolean): boolean {
  if (useCredentials) return false;
  const trimmed = url.trim();
  if (
    !trimmed ||
    trimmed.startsWith("/") ||
    trimmed.startsWith("blob:") ||
    trimmed.startsWith("data:")
  ) {
    return false;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }

  if (apiBaseUrl) {
    try {
      const apiOrigin = new URL(apiBaseUrl).origin;
      if (parsed.origin === apiOrigin && parsed.pathname.startsWith("/v1/")) {
        return false;
      }
    } catch {
      if (trimmed.startsWith(`${apiBaseUrl}/v1/`)) {
        return false;
      }
    }
  }

  if (typeof window !== "undefined" && window.location?.origin) {
    if (parsed.origin === window.location.origin && parsed.pathname.startsWith("/v1/")) {
      return false;
    }
  }

  if (parsed.protocol === "https:") {
    return true;
  }

  if (parsed.protocol === "http:") {
    const host = parsed.hostname.toLowerCase();
    return host === "127.0.0.1" || host === "localhost";
  }

  return false;
}

export function classifyLocalRootRelativePath(
  relativePath: string
): "cache" | "local" | null {
  const normalized = relativePath.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!normalized) return null;
  if (normalized.startsWith(CACHE_AUDIO_PREFIX)) {
    const rest = normalized.slice(CACHE_AUDIO_PREFIX.length);
    if (!rest || rest.includes("/")) return null;
    return isSupportedAudioFileName(rest) ? "cache" : null;
  }
  // Ignore all other paths under `.soqaro/` — no legacy repository/library compatibility.
  if (normalized.startsWith(".soqaro/")) {
    return null;
  }
  const fileName = normalized.split("/").pop() ?? normalized;
  return isSupportedAudioFileName(fileName) ? "local" : null;
}

function openHandleDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB is unavailable"));
      return;
    }
    const request = indexedDB.open(HANDLE_DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(HANDLE_STORE_NAME)) {
        db.createObjectStore(HANDLE_STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Failed to open handle database"));
  });
}

async function readStoredBrowserDirectoryHandle(): Promise<RepositoryDirectoryHandle | null> {
  try {
    const db = await openHandleDb();
    return await new Promise<RepositoryDirectoryHandle | null>((resolve) => {
      const tx = db.transaction(HANDLE_STORE_NAME, "readonly");
      const store = tx.objectStore(HANDLE_STORE_NAME);
      const req = store.get(HANDLE_RECORD_KEY);
      req.onsuccess = () => {
        const value = req.result as RepositoryDirectoryHandle | undefined;
        resolve(value && value.kind === "directory" ? value : null);
      };
      req.onerror = () => resolve(null);
      tx.oncomplete = () => db.close();
      tx.onerror = () => db.close();
    });
  } catch {
    return null;
  }
}

async function writeStoredBrowserDirectoryHandle(handle: RepositoryDirectoryHandle): Promise<void> {
  const db = await openHandleDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(HANDLE_STORE_NAME, "readwrite");
    const store = tx.objectStore(HANDLE_STORE_NAME);
    store.put(handle, HANDLE_RECORD_KEY);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error ?? new Error("Failed to save directory handle"));
    };
  });
}

let cachedNativeRoot: Promise<{ name: string; handle: RepositoryDirectoryHandle }> | null = null;

async function getActiveRootDirectory(): Promise<{
  name: string;
  handle: RepositoryDirectoryHandle;
  fixedRoot: boolean;
} | null> {
  if (hasNativeStorage()) {
    cachedNativeRoot ??= getNativeStorageDirectory().catch((error) => {
      cachedNativeRoot = null;
      throw error;
    });
    const native = await cachedNativeRoot;
    return { ...native, fixedRoot: true };
  }

  const browserHandle = await readStoredBrowserDirectoryHandle();
  if (!browserHandle) return null;
  return {
    name: browserHandle.name,
    handle: browserHandle,
    fixedRoot: false
  };
}

async function queryHandlePermission(
  handle: RepositoryDirectoryHandle,
  mode: "read" | "readwrite" = "readwrite"
): Promise<PermissionState | null> {
  if (typeof handle.queryPermission !== "function") {
    return "granted";
  }
  try {
    return await handle.queryPermission({ mode });
  } catch {
    return null;
  }
}

async function requestHandlePermission(
  handle: RepositoryDirectoryHandle,
  mode: "read" | "readwrite" = "readwrite"
): Promise<boolean> {
  if (typeof handle.requestPermission !== "function") {
    return true;
  }
  try {
    const result = await handle.requestPermission({ mode });
    return result === "granted";
  } catch {
    return false;
  }
}

async function ensureSubdirectory(
  root: RepositoryDirectoryHandle,
  segments: readonly string[],
  create: boolean
): Promise<RepositoryDirectoryHandle | null> {
  let current = root;
  for (const segment of segments) {
    try {
      current = await current.getDirectoryHandle(segment, { create });
    } catch {
      return null;
    }
  }
  return current;
}

async function getFileMetadata(fileHandle: RepositoryFileHandle): Promise<{
  size: number;
  lastModified: number;
}> {
  if (typeof fileHandle.getMetadata === "function") {
    try {
      return await fileHandle.getMetadata();
    } catch {
      // Fall through to getSize / getFile
    }
  }
  try {
    const file = await fileHandle.getFile();
    return {
      size: file.size,
      lastModified: Number.isFinite(file.lastModified) ? file.lastModified : 0
    };
  } catch {
    if (typeof fileHandle.getSize === "function") {
      try {
        return { size: await fileHandle.getSize(), lastModified: 0 };
      } catch {
        return { size: 0, lastModified: 0 };
      }
    }
    return { size: 0, lastModified: 0 };
  }
}

async function walkDirectoryFiles(
  directory: RepositoryDirectoryHandle,
  prefix: string,
  onFile: (relativePath: string, fileHandle: RepositoryFileHandle) => Promise<void> | void,
  signal?: AbortSignal
): Promise<void> {
  if (signal?.aborted || typeof directory.values !== "function") return;
  for await (const entry of directory.values()) {
    if (signal?.aborted) return;
    const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.kind === "directory") {
      await walkDirectoryFiles(entry, relativePath, onFile, signal);
    } else if (entry.kind === "file") {
      await onFile(relativePath, entry);
    }
  }
}

/**
 * Verifies that a writable local disk root directory is configured and ready.
 * Never falls back to OPFS or browser media storage.
 */
export async function initializeLocalRootStorage(): Promise<boolean> {
  if (hasNativeStorage()) {
    const root = await getActiveRootDirectory();
    if (!root) {
      throw new Error("无法打开应用存储根目录。");
    }
    await root.handle.getDirectoryHandle(REPOSITORY_DIR, { create: true });
    return true;
  }

  const root = await getActiveRootDirectory();
  if (!root) return false;

  const permission = await queryHandlePermission(root.handle, "readwrite");
  if (permission !== "granted") {
    return false;
  }

  await root.handle.getDirectoryHandle(REPOSITORY_DIR, { create: true });
  return true;
}

export async function getLocalRootStorageState(): Promise<LocalRootStorageState> {
  const fixedRoot = hasNativeStorage();
  const supported = supportsLocalRootDirectoryPicker();
  try {
    const root = await getActiveRootDirectory();
    if (!root) {
      return {
        supported,
        fixedRoot,
        directoryName: null,
        permission: null
      };
    }
    const permission = await queryHandlePermission(root.handle, "readwrite");
    return {
      supported,
      fixedRoot,
      directoryName: root.name,
      permission
    };
  } catch {
    return {
      supported,
      fixedRoot,
      directoryName: null,
      permission: null
    };
  }
}

export async function chooseLocalRootDirectory(): Promise<string> {
  if (hasNativeStorage()) {
    throw new Error("客户端使用固定的应用根目录，不能更改。");
  }
  const picker =
    typeof window === "undefined"
      ? undefined
      : (window as DirectoryPickerWindow).showDirectoryPicker;
  if (!picker) {
    throw new Error("当前浏览器不支持选择本地文件夹，请使用 Chrome 或 Edge。");
  }

  const handle = await picker({ mode: "readwrite" });
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(localRootStorageChangingEvent));
  }
  try {
    await writeStoredBrowserDirectoryHandle(handle);
    // Ensure `.soqaro` marker folder exists on disk immediately.
    await handle.getDirectoryHandle(REPOSITORY_DIR, { create: true });
    return handle.name;
  } finally {
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event(localRootStorageChangedEvent));
    }
  }
}

export async function requestLocalRootDirectoryPermission(
  mode: "read" | "readwrite" = "readwrite"
): Promise<boolean> {
  const root = await getActiveRootDirectory();
  if (!root) return false;
  const granted = await requestHandlePermission(root.handle, mode);
  if (granted && typeof window !== "undefined") {
    window.dispatchEvent(new Event(localRootStorageChangedEvent));
  }
  return granted;
}

function createEmptyLocalRootStorageStats(scannedAt = Date.now()): LocalRootStorageStats {
  return {
    scannedAt,
    totalBytes: 0,
    totalFileCount: 0,
    cache: {
      fileCount: 0,
      bytes: 0,
      maxSingleFileBytes: MAX_CACHED_AUDIO_BYTES,
      latestModified: 0,
      byProvider: [],
      byQuality: [],
      byFormat: [],
      files: []
    },
    local: {
      fileCount: 0,
      bytes: 0,
      directoryCount: 0,
      latestModified: 0,
      byFormat: [],
      byDirectory: [],
      files: []
    },
    residue: {
      fileCount: 0,
      bytes: 0,
      files: []
    }
  };
}

function addBucketCount(
  map: Map<string, { fileCount: number; bytes: number }>,
  key: string,
  bytes: number
): void {
  const existing = map.get(key);
  if (existing) {
    existing.fileCount += 1;
    existing.bytes += bytes;
  } else {
    map.set(key, { fileCount: 1, bytes });
  }
}

export async function collectLocalRootStorageStats(
  rootHandle: RepositoryDirectoryHandle,
  signal?: AbortSignal
): Promise<LocalRootStorageStats> {
  const stats = createEmptyLocalRootStorageStats();
  const cacheProviderMap = new Map<string, { fileCount: number; bytes: number }>();
  const cacheQualityMap = new Map<string, { fileCount: number; bytes: number }>();
  const cacheFormatMap = new Map<string, { fileCount: number; bytes: number }>();
  const localFormatMap = new Map<string, { fileCount: number; bytes: number }>();
  const localDirectoryMap = new Map<string, { fileCount: number; bytes: number }>();

  await walkDirectoryFiles(
    rootHandle,
    "",
    async (relativePath, fileHandle) => {
      const normalized = relativePath.replace(/\\/g, "/").replace(/^\/+/, "");
      const bucket = classifyLocalRootRelativePath(normalized);
      if (bucket === "cache") {
        const meta = await getFileMetadata(fileHandle);
        const parsed = parseCachedAudioFileName(fileHandle.name);
        const extUpper = (parsed.extension || "UNKNOWN").toUpperCase();
        const qualityKey = parsed.quality ?? "unknown";

        stats.cache.fileCount += 1;
        stats.cache.bytes += meta.size;
        if (meta.lastModified > stats.cache.latestModified) {
          stats.cache.latestModified = meta.lastModified;
        }
        addBucketCount(cacheProviderMap, parsed.provider, meta.size);
        addBucketCount(cacheQualityMap, qualityKey, meta.size);
        addBucketCount(cacheFormatMap, extUpper, meta.size);
        stats.cache.files.push({
          fileName: fileHandle.name,
          relativePath: normalized,
          provider: parsed.provider,
          trackId: parsed.trackId,
          quality: parsed.quality,
          extension: extUpper,
          bytes: meta.size,
          lastModified: meta.lastModified
        });
        return;
      }

      if (bucket === "local") {
        const meta = await getFileMetadata(fileHandle);
        const slashIndex = normalized.lastIndexOf("/");
        const directory = slashIndex > 0 ? normalized.slice(0, slashIndex) : "";
        const extUpper = (getAudioFileExtension(fileHandle.name) || "UNKNOWN").toUpperCase();
        const parsedMeta = parseAudioFileNameMetadata(fileHandle.name);

        stats.local.fileCount += 1;
        stats.local.bytes += meta.size;
        if (meta.lastModified > stats.local.latestModified) {
          stats.local.latestModified = meta.lastModified;
        }
        addBucketCount(localFormatMap, extUpper, meta.size);
        addBucketCount(localDirectoryMap, directory, meta.size);
        stats.local.files.push({
          fileName: fileHandle.name,
          relativePath: normalized,
          directory,
          title: parsedMeta.title,
          artist: parsedMeta.artist,
          extension: extUpper,
          bytes: meta.size,
          lastModified: meta.lastModified
        });
        return;
      }

      if (normalized.startsWith(`${REPOSITORY_DIR}/`)) {
        const meta = await getFileMetadata(fileHandle);
        stats.residue.fileCount += 1;
        stats.residue.bytes += meta.size;
        stats.residue.files.push({
          relativePath: normalized,
          bytes: meta.size,
          lastModified: meta.lastModified
        });
      }
    },
    signal
  );

  stats.cache.byProvider = Array.from(cacheProviderMap.entries())
    .map(([provider, item]) => ({ provider, ...item }))
    .sort((a, b) => b.bytes - a.bytes || b.fileCount - a.fileCount);
  stats.cache.byQuality = Array.from(cacheQualityMap.entries())
    .map(([quality, item]) => ({
      quality: quality as ProviderAudioQuality | "unknown",
      ...item
    }))
    .sort((a, b) => b.bytes - a.bytes || b.fileCount - a.fileCount);
  stats.cache.byFormat = Array.from(cacheFormatMap.entries())
    .map(([extension, item]) => ({ extension, ...item }))
    .sort((a, b) => b.bytes - a.bytes || b.fileCount - a.fileCount);
  stats.cache.files.sort((a, b) => b.bytes - a.bytes || b.lastModified - a.lastModified);

  stats.local.byFormat = Array.from(localFormatMap.entries())
    .map(([extension, item]) => ({ extension, ...item }))
    .sort((a, b) => b.bytes - a.bytes || b.fileCount - a.fileCount);
  stats.local.byDirectory = Array.from(localDirectoryMap.entries())
    .map(([directory, item]) => ({ directory, ...item }))
    .sort((a, b) => b.bytes - a.bytes || b.fileCount - a.fileCount);
  stats.local.directoryCount = stats.local.byDirectory.length;
  stats.local.files.sort((a, b) => b.bytes - a.bytes || a.title.localeCompare(b.title, "zh-Hans-CN"));

  stats.residue.files.sort((a, b) => b.bytes - a.bytes);

  stats.totalBytes = stats.cache.bytes + stats.local.bytes + stats.residue.bytes;
  stats.totalFileCount = stats.cache.fileCount + stats.local.fileCount + stats.residue.fileCount;
  stats.scannedAt = Date.now();
  return stats;
}

export async function getLocalRootStorageStats(
  signal?: AbortSignal
): Promise<LocalRootStorageStats> {
  const root = await getActiveRootDirectory();
  if (!root) return createEmptyLocalRootStorageStats();
  const permission = await queryHandlePermission(root.handle, "read");
  if (permission !== "granted") return createEmptyLocalRootStorageStats();

  return collectLocalRootStorageStats(root.handle, signal);
}

async function clearDirectoryChildren(
  dir: RepositoryDirectoryHandle
): Promise<LocalRootCleanResult> {
  let deletedEntryCount = 0;
  let failedEntryCount = 0;
  if (typeof dir.values !== "function") {
    return { deletedEntryCount, failedEntryCount };
  }

  const entryNames: string[] = [];
  for await (const entry of dir.values()) {
    entryNames.push(entry.name);
  }
  for (const name of entryNames) {
    try {
      await dir.removeEntry(name, { recursive: true });
      deletedEntryCount += 1;
    } catch {
      failedEntryCount += 1;
    }
  }
  return { deletedEntryCount, failedEntryCount };
}

async function clearSoqaroResidueInRoot(
  rootHandle: RepositoryDirectoryHandle
): Promise<LocalRootCleanResult> {
  let deletedEntryCount = 0;
  let failedEntryCount = 0;

  const repoDir = await ensureSubdirectory(rootHandle, [REPOSITORY_DIR], false);
  if (!repoDir) {
    return { deletedEntryCount, failedEntryCount };
  }

  if (typeof repoDir.values === "function") {
    const repoNames: string[] = [];
    for await (const entry of repoDir.values()) {
      if (entry.name !== "cache") {
        repoNames.push(entry.name);
      }
    }
    for (const name of repoNames) {
      try {
        await repoDir.removeEntry(name, { recursive: true });
        deletedEntryCount += 1;
      } catch {
        failedEntryCount += 1;
      }
    }
  }

  const cacheDir = await ensureSubdirectory(repoDir, ["cache"], false);
  if (cacheDir) {
    if (typeof cacheDir.values === "function") {
      const cacheNames: string[] = [];
      for await (const entry of cacheDir.values()) {
        if (entry.name !== "audio") {
          cacheNames.push(entry.name);
        }
      }
      for (const name of cacheNames) {
        try {
          await cacheDir.removeEntry(name, { recursive: true });
          deletedEntryCount += 1;
        } catch {
          failedEntryCount += 1;
        }
      }
    }

    const audioDir = await ensureSubdirectory(cacheDir, ["audio"], false);
    if (audioDir && typeof audioDir.values === "function") {
      const staleAudioEntries: string[] = [];
      for await (const entry of audioDir.values()) {
        if (entry.kind === "directory" || !isSupportedAudioFileName(entry.name)) {
          staleAudioEntries.push(entry.name);
        }
      }
      for (const name of staleAudioEntries) {
        try {
          await audioDir.removeEntry(name, { recursive: true });
          deletedEntryCount += 1;
        } catch {
          failedEntryCount += 1;
        }
      }
    }
  }

  return { deletedEntryCount, failedEntryCount };
}

export async function clearLocalRootAudioCache(): Promise<LocalRootCleanResult> {
  const root = await getActiveRootDirectory();
  if (!root) return { deletedEntryCount: 0, failedEntryCount: 0 };
  if (!(await requestHandlePermission(root.handle, "readwrite"))) {
    throw new Error("需要本地目录写入权限才能清理缓存。");
  }

  const cacheAudioDir = await ensureSubdirectory(root.handle, CACHE_AUDIO_SEGMENTS, false);
  const audioClean = cacheAudioDir
    ? await clearDirectoryChildren(cacheAudioDir)
    : { deletedEntryCount: 0, failedEntryCount: 0 };
  const residueClean = await clearSoqaroResidueInRoot(root.handle);
  const result = {
    deletedEntryCount: audioClean.deletedEntryCount + residueClean.deletedEntryCount,
    failedEntryCount: audioClean.failedEntryCount + residueClean.failedEntryCount
  };

  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(localRootStorageChangedEvent));
  }
  return result;
}

export async function clearLocalRootResidue(): Promise<LocalRootCleanResult> {
  const root = await getActiveRootDirectory();
  if (!root) return { deletedEntryCount: 0, failedEntryCount: 0 };
  if (!(await requestHandlePermission(root.handle, "readwrite"))) {
    throw new Error("需要本地目录写入权限才能清理残留文件。");
  }

  const result = await clearSoqaroResidueInRoot(root.handle);
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(localRootStorageChangedEvent));
  }
  return result;
}

export async function deleteCachedAudioFile(fileName: string): Promise<boolean> {
  const trimmed = fileName.trim();
  if (!trimmed || /[/\\:\0]/.test(trimmed) || trimmed === "." || trimmed === "..") {
    throw new Error("无效的缓存文件名。");
  }
  const root = await getActiveRootDirectory();
  if (!root) return false;
  if (!(await requestHandlePermission(root.handle, "readwrite"))) {
    throw new Error("需要本地目录写入权限才能删除缓存文件。");
  }

  const cacheAudioDir = await ensureSubdirectory(root.handle, CACHE_AUDIO_SEGMENTS, false);
  if (!cacheAudioDir) return false;

  await cacheAudioDir.removeEntry(trimmed, { recursive: false });
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(localRootStorageChangedEvent));
  }
  return true;
}

export async function clearLocalRootAudioCacheByProvider(
  provider: string
): Promise<LocalRootCleanResult> {
  const targetProvider = provider.trim().toLowerCase();
  if (!targetProvider) {
    return { deletedEntryCount: 0, failedEntryCount: 0 };
  }
  const root = await getActiveRootDirectory();
  if (!root) return { deletedEntryCount: 0, failedEntryCount: 0 };
  if (!(await requestHandlePermission(root.handle, "readwrite"))) {
    throw new Error("需要本地目录写入权限才能清理缓存。");
  }

  const cacheAudioDir = await ensureSubdirectory(root.handle, CACHE_AUDIO_SEGMENTS, false);
  if (!cacheAudioDir || typeof cacheAudioDir.values !== "function") {
    return { deletedEntryCount: 0, failedEntryCount: 0 };
  }

  const matchingNames: string[] = [];
  for await (const entry of cacheAudioDir.values()) {
    if (entry.kind !== "file" || !isSupportedAudioFileName(entry.name)) continue;
    const parsed = parseCachedAudioFileName(entry.name);
    if (parsed.provider === targetProvider) {
      matchingNames.push(entry.name);
    }
  }

  let deletedEntryCount = 0;
  let failedEntryCount = 0;
  for (const name of matchingNames) {
    try {
      await cacheAudioDir.removeEntry(name, { recursive: false });
      deletedEntryCount += 1;
    } catch {
      failedEntryCount += 1;
    }
  }

  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(localRootStorageChangedEvent));
  }
  return { deletedEntryCount, failedEntryCount };
}

/**
 * Silently clears `.soqaro/cache/audio` and any stale non-current entries under `.soqaro/`
 * without triggering permission prompts. Used during automatic software update cleanup.
 */
export async function clearLocalRootAudioCacheIfGranted(): Promise<LocalRootCleanResult> {
  let deletedEntryCount = 0;
  let failedEntryCount = 0;

  let root: Awaited<ReturnType<typeof getActiveRootDirectory>>;
  try {
    root = await getActiveRootDirectory();
  } catch {
    return { deletedEntryCount: 0, failedEntryCount: 0 };
  }
  if (!root) return { deletedEntryCount: 0, failedEntryCount: 0 };

  const permission = await queryHandlePermission(root.handle, "readwrite");
  if (permission !== "granted") {
    return { deletedEntryCount: 0, failedEntryCount: 0 };
  }

  const repoDir = await ensureSubdirectory(root.handle, [REPOSITORY_DIR], false);
  if (!repoDir) {
    return { deletedEntryCount: 0, failedEntryCount: 0 };
  }

  // Remove any legacy entries directly under `.soqaro/` (only `cache` belongs here)
  if (typeof repoDir.values === "function") {
    const repoNames: string[] = [];
    for await (const entry of repoDir.values()) {
      if (entry.name !== "cache") {
        repoNames.push(entry.name);
      }
    }
    for (const name of repoNames) {
      try {
        await repoDir.removeEntry(name, { recursive: true });
        deletedEntryCount += 1;
      } catch {
        failedEntryCount += 1;
      }
    }
  }

  const cacheDir = await ensureSubdirectory(repoDir, ["cache"], false);
  if (cacheDir) {
    if (typeof cacheDir.values === "function") {
      const cacheNames: string[] = [];
      for await (const entry of cacheDir.values()) {
        if (entry.name !== "audio") {
          cacheNames.push(entry.name);
        }
      }
      for (const name of cacheNames) {
        try {
          await cacheDir.removeEntry(name, { recursive: true });
          deletedEntryCount += 1;
        } catch {
          failedEntryCount += 1;
        }
      }
    }

    const audioDir = await ensureSubdirectory(cacheDir, ["audio"], false);
    if (audioDir) {
      const audioClean = await clearDirectoryChildren(audioDir);
      deletedEntryCount += audioClean.deletedEntryCount;
      failedEntryCount += audioClean.failedEntryCount;
    }
  }

  if (deletedEntryCount > 0 && typeof window !== "undefined") {
    window.dispatchEvent(new Event(localRootStorageChangedEvent));
  }

  return { deletedEntryCount, failedEntryCount };
}

export async function scanLocalRootTracks(
  signal?: AbortSignal
): Promise<LocalPlaylistTrackRecord[]> {
  const root = await getActiveRootDirectory();
  if (!root) return [];
  const permission = await queryHandlePermission(root.handle, "read");
  if (permission !== "granted") return [];

  const records: LocalPlaylistTrackRecord[] = [];
  await walkDirectoryFiles(
    root.handle,
    "",
    async (relativePath, fileHandle) => {
      if (classifyLocalRootRelativePath(relativePath) !== "local") return;
      const meta = parseAudioFileNameMetadata(fileHandle.name);
      let modifiedIso = new Date().toISOString();
      try {
        const fileMeta = await getFileMetadata(fileHandle);
        if (fileMeta.lastModified > 0) {
          modifiedIso = new Date(fileMeta.lastModified).toISOString();
        }
      } catch {
        // Use current timestamp fallback
      }

      records.push({
        id: `local-file:${relativePath}`,
        title: meta.title,
        artist: meta.artist,
        album: null,
        durationMs: 0,
        artworkUrl: null,
        lyrics: null,
        provider: "alist",
        providerTrackId: `local:${relativePath}`,
        localRelativePath: relativePath,
        createdAt: modifiedIso,
        updatedAt: modifiedIso
      });
    },
    signal
  );

  records.sort((a, b) => a.title.localeCompare(b.title, "zh-Hans-CN"));
  return records;
}

async function resolveFileHandleByRelativePath(
  root: RepositoryDirectoryHandle,
  relativePath: string
): Promise<RepositoryFileHandle | null> {
  const parts = relativePath
    .replace(/\\/g, "/")
    .split("/")
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 0) return null;

  let currentDir = root;
  for (let i = 0; i < parts.length - 1; i += 1) {
    try {
      currentDir = await currentDir.getDirectoryHandle(parts[i]!, { create: false });
    } catch {
      return null;
    }
  }
  try {
    return await currentDir.getFileHandle(parts[parts.length - 1]!, { create: false });
  } catch {
    return null;
  }
}

export async function readLocalRootAudioFile(relativePath: string): Promise<File | null> {
  const root = await getActiveRootDirectory();
  if (!root) return null;
  const permission = await queryHandlePermission(root.handle, "read");
  if (permission !== "granted") return null;

  const fileHandle = await resolveFileHandleByRelativePath(root.handle, relativePath);
  if (!fileHandle) return null;
  try {
    return await fileHandle.getFile();
  } catch {
    return null;
  }
}

export async function readCachedTrackAudioFile(
  provider: string,
  trackId: string,
  quality: ProviderAudioQuality
): Promise<File | null> {
  const root = await getActiveRootDirectory();
  if (!root) return null;
  const permission = await queryHandlePermission(root.handle, "read");
  if (permission !== "granted") return null;

  const cacheAudioDir = await ensureSubdirectory(root.handle, CACHE_AUDIO_SEGMENTS, false);
  if (!cacheAudioDir) return null;

  const safeProvider = provider.replace(/[^a-z0-9_-]/gi, "_");
  const safeId = sanitizeCacheTrackId(trackId);
  const safeQuality = quality.replace(/[^a-z0-9_-]/gi, "_");

  for (const ext of CACHED_AUDIO_EXTENSIONS) {
    const fileName = `${safeProvider}_${safeId}_${safeQuality}.${ext}`;
    try {
      const handle = await cacheAudioDir.getFileHandle(fileName, { create: false });
      const file = await handle.getFile();
      if (file.size > 0) {
        return file;
      }
    } catch {
      // Not cached under this extension
    }
  }
  return null;
}

export async function writeCachedTrackAudioBlob(input: {
  provider: string;
  trackId: string;
  quality: ProviderAudioQuality;
  blob: Blob;
  mimeType?: string | null;
}): Promise<boolean> {
  if (input.blob.size === 0 || input.blob.size > MAX_CACHED_AUDIO_BYTES) {
    return false;
  }
  const root = await getActiveRootDirectory();
  if (!root) return false;
  const permission = await queryHandlePermission(root.handle, "readwrite");
  if (permission !== "granted") return false;

  const cacheAudioDir = await ensureSubdirectory(root.handle, CACHE_AUDIO_SEGMENTS, true);
  if (!cacheAudioDir) return false;

  const fileName = buildCachedAudioFileName(
    input.provider,
    input.trackId,
    input.quality,
    input.mimeType ?? input.blob.type
  );
  try {
    const fileHandle = await cacheAudioDir.getFileHandle(fileName, { create: true });
    const writable = await fileHandle.createWritable();
    try {
      await writable.write(input.blob);
      await writable.close();
      if (typeof window !== "undefined") {
        window.dispatchEvent(new Event(localRootStorageChangedEvent));
      }
      return true;
    } catch {
      await writable.abort().catch(() => undefined);
      return false;
    }
  } catch {
    return false;
  }
}

async function fetchDirectAudioBlobWithoutServerProxy(input: {
  url: string;
  mimeType?: string | null;
  signal?: AbortSignal;
}): Promise<{ blob: Blob; mimeType: string | null } | null> {
  if (input.signal?.aborted) return null;

  // Fetch directly from the upstream CDN with `cache: "no-store"` so browser HTTP cache is bypassed.
  const res = await fetch(input.url, {
    mode: "cors",
    credentials: "omit",
    cache: "no-store",
    signal: input.signal
  });
  if (!res.ok) return null;
  const contentLength = Number(res.headers.get("content-length") ?? "0");
  if (contentLength > MAX_CACHED_AUDIO_BYTES) return null;
  const blob = await res.blob();
  if (input.signal?.aborted || blob.size === 0 || blob.size > MAX_CACHED_AUDIO_BYTES) {
    return null;
  }
  return {
    blob,
    mimeType: input.mimeType ?? res.headers.get("content-type")
  };
}

const MIN_BUFFER_AHEAD_BEFORE_CACHE_SEC = 15;
const FALLBACK_CACHE_DEFER_MS = 4_000;

function hasComfortableAudioBuffer(audio: HTMLAudioElement): boolean {
  if (audio.readyState >= 4) return true;
  if (audio.readyState < 3) return false;
  const current = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
  const duration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
  for (let i = 0; i < audio.buffered.length; i += 1) {
    const start = audio.buffered.start(i);
    const end = audio.buffered.end(i);
    if (current >= start - 0.5 && current <= end + 0.5) {
      if (end - current >= MIN_BUFFER_AHEAD_BEFORE_CACHE_SEC) return true;
      if (duration > 0 && end >= duration - 1) return true;
    }
  }
  return false;
}

/**
 * Defers background full-file disk caching until `<audio>` has comfortably buffered
 * ahead, preventing download bandwidth contention and startup stutter.
 */
export function scheduleDeferredAudioCache(
  audio: HTMLAudioElement,
  runCache: () => void,
  signal: AbortSignal
): void {
  if (signal.aborted) return;

  let triggered = false;
  let fallbackTimer: ReturnType<typeof setTimeout> | null = null;

  const cleanup = () => {
    audio.removeEventListener("canplaythrough", handleCheck);
    audio.removeEventListener("progress", handleCheck);
    audio.removeEventListener("timeupdate", handleCheck);
    signal.removeEventListener("abort", cleanup);
    if (fallbackTimer !== null) {
      clearTimeout(fallbackTimer);
      fallbackTimer = null;
    }
  };

  const trigger = () => {
    if (triggered || signal.aborted) return;
    triggered = true;
    cleanup();
    runCache();
  };

  const handleCheck = () => {
    if (signal.aborted) {
      cleanup();
      return;
    }
    if (hasComfortableAudioBuffer(audio)) {
      trigger();
    }
  };

  if (hasComfortableAudioBuffer(audio)) {
    fallbackTimer = setTimeout(trigger, 500);
    signal.addEventListener("abort", cleanup, { once: true });
    return;
  }

  audio.addEventListener("canplaythrough", handleCheck);
  audio.addEventListener("progress", handleCheck);
  audio.addEventListener("timeupdate", handleCheck);
  signal.addEventListener("abort", cleanup, { once: true });

  fallbackTimer = setTimeout(() => {
    if (!signal.aborted && audio.readyState >= 3 && !audio.paused) {
      trigger();
    } else if (!signal.aborted) {
      fallbackTimer = setTimeout(() => {
        if (!signal.aborted && audio.readyState >= 2) {
          trigger();
        } else {
          cleanup();
        }
      }, FALLBACK_CACHE_DEFER_MS);
    }
  }, FALLBACK_CACHE_DEFER_MS);
}

const inFlightCacheWrites = new Map<string, Promise<boolean>>();

export async function cacheDirectStreamToLocalRoot(input: {
  provider: string;
  trackId: string;
  quality: ProviderAudioQuality;
  url: string;
  useCredentials: boolean;
  mimeType?: string | null;
  overwrite?: boolean;
  signal?: AbortSignal;
}): Promise<boolean> {
  // Never route cache writes through Soqaro server proxy endpoints.
  if (!isDirectCacheEligibleUrl(input.url, input.useCredentials)) {
    return false;
  }

  const dedupeKey = `${input.provider}:${input.trackId}:${input.quality}`;
  const existingWrite = inFlightCacheWrites.get(dedupeKey);
  if (existingWrite) {
    return existingWrite;
  }

  const writePromise = (async () => {
    if (input.signal?.aborted) return false;

    // On Tauri desktop, stream directly from upstream (or local Bilibili loopback)
    // to `<app_root>/.soqaro/cache/audio/` inside Rust with zero IPC payload and
    // zero JS main-thread Base64 overhead.
    if (isTauriRuntime()) {
      if (!input.overwrite) {
        const existing = await readCachedTrackAudioFile(input.provider, input.trackId, input.quality);
        if (existing) return true;
      }
      if (input.signal?.aborted) return false;
      try {
        const written = await invokeTauri<boolean>("cache_audio_to_local_storage", {
          url: input.url,
          filePrefix: buildCachedAudioFilePrefix(input.provider, input.trackId, input.quality),
          mimeType: input.mimeType ?? null
        });
        if (written && typeof window !== "undefined") {
          window.dispatchEvent(new Event(localRootStorageChangedEvent));
        }
        return Boolean(written);
      } catch {
        return false;
      }
    }

    // Skip if no writable local root directory is currently authorized.
    const root = await getActiveRootDirectory();
    if (!root) return false;
    const permission = await queryHandlePermission(root.handle, "readwrite");
    if (permission !== "granted") return false;

    // Skip if already cached on local disk unless explicitly overwriting a bad cache entry.
    if (!input.overwrite) {
      const existing = await readCachedTrackAudioFile(input.provider, input.trackId, input.quality);
      if (existing) return true;
    }

    try {
      const fetched = await fetchDirectAudioBlobWithoutServerProxy({
        url: input.url,
        mimeType: input.mimeType,
        signal: input.signal
      });
      if (!fetched) return false;
      return await writeCachedTrackAudioBlob({
        provider: input.provider,
        trackId: input.trackId,
        quality: input.quality,
        blob: fetched.blob,
        mimeType: fetched.mimeType
      });
    } catch {
      // Third-party CDNs without CORS headers cannot be read by browser JS;
      // never fall back to server proxy or browser storage.
      return false;
    }
  })().finally(() => {
    if (inFlightCacheWrites.get(dedupeKey) === writePromise) {
      inFlightCacheWrites.delete(dedupeKey);
    }
  });

  inFlightCacheWrites.set(dedupeKey, writePromise);
  return writePromise;
}
