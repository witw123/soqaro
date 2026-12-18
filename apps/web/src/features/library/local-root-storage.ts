"use client";

import type {
  RepositoryDirectoryHandle,
  RepositoryFileHandle
} from "./directory-handle";
import { getNativeStorageDirectory, hasNativeStorage } from "./native-storage";
import type { LocalPlaylistTrackRecord } from "@/features/playlist/local-playlist-mappers";
import type { ProviderAudioQuality } from "@/lib/network/soqaro-api";

export const localRootStorageChangedEvent = "soqaro-local-root-storage-changed";

const HANDLE_DB_NAME = "soqaro-local-root-v1";
const HANDLE_STORE_NAME = "handles";
const HANDLE_RECORD_KEY = "root";
const REPOSITORY_DIR = ".soqaro";
const CACHE_AUDIO_SEGMENTS = [REPOSITORY_DIR, "cache", "audio"] as const;
const MAX_CACHED_AUDIO_BYTES = 120 * 1024 * 1024;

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

export type LocalRootStorageStats = {
  cache: LocalStorageBucketStats;
  saved: LocalStorageBucketStats;
  other: LocalStorageBucketStats;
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

export function buildCachedAudioFileName(
  provider: string,
  trackId: string,
  quality: ProviderAudioQuality,
  mimeType?: string | null
): string {
  const safeProvider = provider.replace(/[^a-z0-9_-]/gi, "_");
  const safeId = trackId.replace(/[^a-z0-9_-]/gi, "_").slice(0, 96);
  const safeQuality = quality.replace(/[^a-z0-9_-]/gi, "_");
  const ext = inferAudioExtensionFromMime(mimeType);
  return `${safeProvider}_${safeId}_${safeQuality}.${ext}`;
}

export function classifyLocalRootRelativePath(
  relativePath: string
): "cache" | "saved" | "other" | null {
  const normalized = relativePath.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!normalized) return null;
  if (OTHER_FILE_PREFIXES.some((prefix) => normalized.startsWith(prefix))) {
    return "other";
  }
  if (normalized.startsWith(".soqaro/cache/")) {
    return "cache";
  }
  if (normalized.startsWith(".soqaro/library/audio/")) {
    return "saved";
  }
  if (normalized.startsWith(".soqaro/")) {
    return null;
  }
  const fileName = normalized.split("/").pop() ?? normalized;
  return isSupportedAudioFileName(fileName) ? "saved" : null;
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
  mode: "read" | "readwrite" = "read"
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
    const permission = await queryHandlePermission(root.handle, "read");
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
  await writeStoredBrowserDirectoryHandle(handle);
  // Ensure `.soqaro` marker folder exists so the directory layout matches desktop/legacy roots.
  await ensureSubdirectory(handle, [REPOSITORY_DIR], true);
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(localRootStorageChangedEvent));
  }
  return handle.name;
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
    other: { fileCount: 0, bytes: 0 }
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

  // 1. Managed audio directory inside .soqaro/library/audio
  const managedAudioDir = await ensureSubdirectory(
    root.handle,
    [REPOSITORY_DIR, "library", "audio"],
    false
  );
  if (managedAudioDir) {
    const managedResult = await clearDirectoryChildren(managedAudioDir);
    deletedEntryCount += managedResult.deletedEntryCount;
    failedEntryCount += managedResult.failedEntryCount;
  }

  // 2. Top-level audio files inside user-selected browser root (never touched on fixed desktop root)
  if (!root.fixedRoot && typeof root.handle.values === "function") {
    const topLevelAudioNames: string[] = [];
    for await (const entry of root.handle.values()) {
      if (entry.kind === "file" && isSupportedAudioFileName(entry.name)) {
        topLevelAudioNames.push(entry.name);
      }
    }
    for (const name of topLevelAudioNames) {
      try {
        await root.handle.removeEntry(name);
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
      if (classifyLocalRootRelativePath(relativePath) !== "saved") return;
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

  const candidateExts = ["m4a", "mp3", "flac", "ogg", "webm", "wav"] as const;
  const safeProvider = provider.replace(/[^a-z0-9_-]/gi, "_");
  const safeId = trackId.replace(/[^a-z0-9_-]/gi, "_").slice(0, 96);
  const safeQuality = quality.replace(/[^a-z0-9_-]/gi, "_");

  for (const ext of candidateExts) {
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
      return true;
    } catch {
      await writable.abort().catch(() => undefined);
      return false;
    }
  } catch {
    return false;
  }
}

export async function cacheDirectStreamToLocalRoot(input: {
  provider: string;
  trackId: string;
  quality: ProviderAudioQuality;
  url: string;
  useCredentials: boolean;
  mimeType?: string | null;
  signal?: AbortSignal;
}): Promise<void> {
  // Skip if no writable local root directory is currently authorized.
  const root = await getActiveRootDirectory();
  if (!root) return;
  const permission = await queryHandlePermission(root.handle, "readwrite");
  if (permission !== "granted") return;

  // Skip if already cached.
  const existing = await readCachedTrackAudioFile(input.provider, input.trackId, input.quality);
  if (existing) return;

  try {
    const res = await fetch(input.url, {
      credentials: input.useCredentials ? "include" : "omit",
      signal: input.signal
    });
    if (!res.ok) return;
    const contentLength = Number(res.headers.get("content-length") ?? "0");
    if (contentLength > MAX_CACHED_AUDIO_BYTES) return;
    const blob = await res.blob();
    if (input.signal?.aborted || blob.size === 0) return;
    await writeCachedTrackAudioBlob({
      provider: input.provider,
      trackId: input.trackId,
      quality: input.quality,
      blob,
      mimeType: input.mimeType ?? res.headers.get("content-type")
    });
  } catch {
    // Ignore CORS-blocked third-party CDN fetches; direct <audio> playback stays unaffected.
  }
}
