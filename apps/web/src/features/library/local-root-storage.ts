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
const MAX_CACHED_AUDIO_BYTES = 120 * 1024 * 1024;
const CACHED_AUDIO_EXTENSIONS = ["m4a", "mp3", "flac", "ogg", "webm", "wav", "aac", "opus"] as const;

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

const OTHER_FILE_PREFIXES = [
  ".soqaro/library/artwork/",
  ".soqaro/library/lyrics/",
  ".soqaro/cache/artwork/",
  ".soqaro/cache/previews/"
];

const MANAGED_SAVED_AUDIO_PREFIXES = [
  ".soqaro/library/audio/",
  ".soqaro/library/sources/"
];

type DirectoryPickerWindow = Window & {
  showDirectoryPicker?: (options?: {
    mode?: "read" | "readwrite";
  }) => Promise<RepositoryDirectoryHandle>;
};

type NativeDownloadResponse = {
  dataBase64: string;
  contentType: string;
  contentLength: number;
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

export type LocalRootStorageStats = {
  cache: LocalStorageBucketStats;
  saved: LocalStorageBucketStats;
  other: LocalStorageBucketStats;
  external: LocalStorageBucketStats;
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

export function isSupportedAudioFileName(fileName: string): boolean {
  const dotIndex = fileName.lastIndexOf(".");
  if (dotIndex <= 0 || dotIndex === fileName.length - 1) return false;
  const ext = fileName.slice(dotIndex + 1).toLowerCase();
  return AUDIO_FILE_EXTENSIONS.has(ext);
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
  const cleaned = withoutExt.replace(/\s*\[[a-f0-9]{6,16}\]$/i, "").trim();
  const dashSplit = cleaned.split(/\s+-\s+/);
  if (dashSplit.length >= 2) {
    const artist = dashSplit[0]!.trim();
    const title = dashSplit.slice(1).join(" - ").trim();
    if (artist && title) {
      return { title, artist };
    }
  }
  return {
    title: cleaned || fileName,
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

export function buildCachedAudioFileName(
  provider: string,
  trackId: string,
  quality: ProviderAudioQuality,
  mimeType?: string | null
): string {
  const safeProvider = provider.replace(/[^a-z0-9_-]/gi, "_");
  const safeId = sanitizeCacheTrackId(trackId);
  const safeQuality = quality.replace(/[^a-z0-9_-]/gi, "_");
  const ext = inferAudioExtensionFromMime(mimeType);
  return `${safeProvider}_${safeId}_${safeQuality}.${ext}`;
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
): "cache" | "saved" | "other" | "external" | null {
  const normalized = relativePath.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!normalized) return null;
  if (OTHER_FILE_PREFIXES.some((prefix) => normalized.startsWith(prefix))) {
    return "other";
  }
  if (normalized.startsWith(".soqaro/cache/")) {
    return "cache";
  }
  if (MANAGED_SAVED_AUDIO_PREFIXES.some((prefix) => normalized.startsWith(prefix))) {
    return "saved";
  }
  if (normalized.startsWith(".soqaro/")) {
    return null;
  }
  const fileName = normalized.split("/").pop() ?? normalized;
  return isSupportedAudioFileName(fileName) ? "external" : null;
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

async function getFileSize(fileHandle: RepositoryFileHandle): Promise<number> {
  if (typeof fileHandle.getSize === "function") {
    try {
      return await fileHandle.getSize();
    } catch {
      // Fallback to getFile()
    }
  }
  try {
    const file = await fileHandle.getFile();
    return file.size;
  } catch {
    return 0;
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

export async function getLocalRootStorageStats(
  signal?: AbortSignal
): Promise<LocalRootStorageStats> {
  const stats: LocalRootStorageStats = {
    cache: { fileCount: 0, bytes: 0 },
    saved: { fileCount: 0, bytes: 0 },
    other: { fileCount: 0, bytes: 0 },
    external: { fileCount: 0, bytes: 0 }
  };

  const root = await getActiveRootDirectory();
  if (!root) return stats;
  const permission = await queryHandlePermission(root.handle, "read");
  if (permission !== "granted") return stats;

  await walkDirectoryFiles(
    root.handle,
    "",
    async (relativePath, fileHandle) => {
      const bucket = classifyLocalRootRelativePath(relativePath);
      if (!bucket) return;
      const bytes = await getFileSize(fileHandle);
      stats[bucket].fileCount += 1;
      stats[bucket].bytes += bytes;
    },
    signal
  );

  return stats;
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

export async function clearLocalRootAudioCache(): Promise<LocalRootCleanResult> {
  const root = await getActiveRootDirectory();
  if (!root) return { deletedEntryCount: 0, failedEntryCount: 0 };
  if (!(await requestHandlePermission(root.handle, "readwrite"))) {
    throw new Error("需要本地目录写入权限才能清理缓存。");
  }

  let deletedEntryCount = 0;
  let failedEntryCount = 0;
  const cacheDir = await ensureSubdirectory(root.handle, [REPOSITORY_DIR, "cache"], false);
  if (cacheDir && typeof cacheDir.values === "function") {
    const names: string[] = [];
    for await (const entry of cacheDir.values()) {
      // Preserve artwork/previews which belong to the `other` category.
      if (entry.name === "artwork" || entry.name === "previews") continue;
      names.push(entry.name);
    }
    for (const name of names) {
      try {
        await cacheDir.removeEntry(name, { recursive: true });
        deletedEntryCount += 1;
      } catch {
        failedEntryCount += 1;
      }
    }
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(localRootStorageChangedEvent));
  }
  return { deletedEntryCount, failedEntryCount };
}

export async function clearLocalRootSavedAudio(): Promise<LocalRootCleanResult> {
  const root = await getActiveRootDirectory();
  if (!root) return { deletedEntryCount: 0, failedEntryCount: 0 };
  if (!(await requestHandlePermission(root.handle, "readwrite"))) {
    throw new Error("需要本地目录写入权限才能清理本地歌曲。");
  }

  let deletedEntryCount = 0;
  let failedEntryCount = 0;

  // Only remove Soqaro-managed audio files inside `.soqaro/library/*`.
  // User-owned audio files placed directly in the selected root directory are never deleted.
  const managedPaths: ReadonlyArray<readonly string[]> = [
    [REPOSITORY_DIR, "library", "audio"],
    [REPOSITORY_DIR, "library", "sources"]
  ];

  for (const segments of managedPaths) {
    const dir = await ensureSubdirectory(root.handle, segments, false);
    if (!dir) continue;
    const managedResult = await clearDirectoryChildren(dir);
    deletedEntryCount += managedResult.deletedEntryCount;
    failedEntryCount += managedResult.failedEntryCount;
  }

  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(localRootStorageChangedEvent));
  }
  return { deletedEntryCount, failedEntryCount };
}

export async function clearLocalRootOtherFiles(): Promise<LocalRootCleanResult> {
  const root = await getActiveRootDirectory();
  if (!root) return { deletedEntryCount: 0, failedEntryCount: 0 };
  if (!(await requestHandlePermission(root.handle, "readwrite"))) {
    throw new Error("需要本地目录写入权限才能清理辅助文件。");
  }

  const targetPaths: ReadonlyArray<readonly string[]> = [
    [REPOSITORY_DIR, "library", "artwork"],
    [REPOSITORY_DIR, "library", "lyrics"],
    [REPOSITORY_DIR, "cache", "artwork"],
    [REPOSITORY_DIR, "cache", "previews"]
  ];

  let deletedEntryCount = 0;
  let failedEntryCount = 0;
  for (const segments of targetPaths) {
    const dir = await ensureSubdirectory(root.handle, segments, false);
    if (!dir) continue;
    const res = await clearDirectoryChildren(dir);
    deletedEntryCount += res.deletedEntryCount;
    failedEntryCount += res.failedEntryCount;
  }

  if (typeof window !== "undefined") {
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
      const bucket = classifyLocalRootRelativePath(relativePath);
      if (bucket !== "saved" && bucket !== "external") return;
      const meta = parseAudioFileNameMetadata(fileHandle.name);
      let modifiedIso = new Date().toISOString();
      try {
        const file = await fileHandle.getFile();
        if (file.lastModified > 0) {
          modifiedIso = new Date(file.lastModified).toISOString();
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

function decodeBase64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

async function fetchDirectAudioBlobWithoutServerProxy(input: {
  url: string;
  mimeType?: string | null;
  signal?: AbortSignal;
}): Promise<{ blob: Blob; mimeType: string | null } | null> {
  if (input.signal?.aborted) return null;

  // On Tauri desktop, download third-party HTTPS CDN streams via native Rust reqwest
  // so CORS is bypassed locally without routing any bytes through the Soqaro server.
  if (isTauriRuntime() && input.url.startsWith("https://")) {
    const downloaded = await invokeTauri<NativeDownloadResponse>("download_direct_native", {
      url: input.url,
      concurrentParts: 1
    });
    if (input.signal?.aborted) return null;
    if (
      !downloaded?.dataBase64 ||
      downloaded.contentLength <= 0 ||
      downloaded.contentLength > MAX_CACHED_AUDIO_BYTES
    ) {
      return null;
    }
    const bytes = decodeBase64ToBytes(downloaded.dataBase64);
    const mimeType = input.mimeType ?? (downloaded.contentType || null);
    return {
      blob: new Blob([bytes], { type: mimeType ?? "application/octet-stream" }),
      mimeType
    };
  }

  // On desktop loopback (e.g. local Bilibili proxy) or Web direct CDN URLs,
  // fetch directly from the source with `cache: "no-store"` so browser HTTP cache is bypassed.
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
