"use client";

import { clearLocalRootAudioCacheIfGranted } from "@/features/library/local-root-storage";
import { getCurrentAppVersion, resolveCurrentAppVersion } from "./update-checker";

export const APP_CACHE_VERSION_STORAGE_KEY = "soqaro-app-cache-version";
export const CHUNK_RELOAD_AT_SESSION_KEY = "soqaro-chunk-reload-at";
const CHUNK_RELOAD_COOLDOWN_MS = 30_000;
const IDB_DELETE_TIMEOUT_MS = 1_500;

/**
 * IndexedDB databases owned by the active storage model that must survive updates
 * (e.g. the Web File System Access API directory handle).
 */
const PRESERVED_INDEXED_DB_NAMES = new Set(["soqaro-local-root-v1"]);

/**
 * Legacy IndexedDB databases from older releases that should be purged on update.
 */
const LEGACY_INDEXED_DB_NAMES = [
  "SoqaroDatabase",
  "soqaro-local-audio",
  "soqaro-audio-cache",
  "soqaro-local-playlist",
  "soqaro-media-cache",
  "music-room-local-audio"
] as const;

/**
 * Transient client caches in localStorage that can go stale across releases.
 * Never touches `soqaro-session`, `soqaro-settings-v1`, `soqaro-alist-config-v1`,
 * or user listening profile entries.
 */
const TRANSIENT_LOCAL_STORAGE_KEYS = [
  "soqaro-last-room",
  "soqaro-playlists-version",
  "soqaro-desktop-lyrics-snapshot"
] as const;

const TRANSIENT_SESSION_STORAGE_KEYS = [
  "soqaro-pending-room-snapshot",
  "soqaro-away-room",
  "soqaro-away-room-resume",
  "soqaro-update-checked-session"
] as const;

const STALE_ASSET_PATTERNS = [
  /ChunkLoadError/i,
  /Loading chunk [\w-]+ failed/i,
  /Loading CSS chunk [\w-]+ failed/i,
  /Failed to fetch dynamically imported module/i,
  /Importing a module script failed/i,
  /error loading dynamically imported module/i,
  /Unable to preload CSS/i
];

export type ClearClientUpdateCachesOptions = {
  clearLocalDiskCache?: boolean;
  resetVersionStamp?: boolean;
};

async function clearWindowCaches(): Promise<void> {
  if (typeof window === "undefined" || !("caches" in window) || !window.caches) {
    return;
  }
  try {
    const keys = await window.caches.keys();
    await Promise.all(keys.map((key) => window.caches.delete(key).catch(() => false)));
  } catch {
    // Ignore Cache Storage failures in restricted WebViews
  }
}

async function unregisterServiceWorkers(): Promise<void> {
  if (
    typeof navigator === "undefined" ||
    !("serviceWorker" in navigator) ||
    typeof navigator.serviceWorker?.getRegistrations !== "function"
  ) {
    return;
  }
  try {
    const registrations = await navigator.serviceWorker.getRegistrations();
    await Promise.all(registrations.map((reg) => reg.unregister().catch(() => false)));
  } catch {
    // Ignore Service Worker failures in restricted WebViews
  }
}

function deleteIndexedDatabase(name: string): Promise<void> {
  if (typeof indexedDB === "undefined" || typeof indexedDB.deleteDatabase !== "function") {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    const timer =
      typeof setTimeout === "function" ? setTimeout(finish, IDB_DELETE_TIMEOUT_MS) : null;
    try {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = () => {
        if (timer !== null) clearTimeout(timer);
        finish();
      };
      request.onerror = () => {
        if (timer !== null) clearTimeout(timer);
        finish();
      };
      request.onblocked = () => {
        if (timer !== null) clearTimeout(timer);
        finish();
      };
    } catch {
      if (timer !== null) clearTimeout(timer);
      finish();
    }
  });
}

async function clearLegacyIndexedDatabases(): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  const targets = new Set<string>(LEGACY_INDEXED_DB_NAMES);

  const dbFactory = indexedDB as IDBFactory & {
    databases?: () => Promise<Array<{ name?: string }>>;
  };
  if (typeof dbFactory.databases === "function") {
    try {
      const listed = await dbFactory.databases();
      for (const entry of listed) {
        if (entry?.name && !PRESERVED_INDEXED_DB_NAMES.has(entry.name)) {
          targets.add(entry.name);
        }
      }
    } catch {
      // Fall back to known legacy database list
    }
  }

  for (const preserved of PRESERVED_INDEXED_DB_NAMES) {
    targets.delete(preserved);
  }

  await Promise.all(Array.from(targets, (name) => deleteIndexedDatabase(name)));
}

function clearTransientStorage(resetVersionStamp: boolean): void {
  if (typeof window === "undefined") return;
  try {
    for (const key of TRANSIENT_LOCAL_STORAGE_KEYS) {
      window.localStorage.removeItem(key);
    }
    if (resetVersionStamp) {
      window.localStorage.removeItem(APP_CACHE_VERSION_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors
  }

  try {
    for (const key of TRANSIENT_SESSION_STORAGE_KEYS) {
      window.sessionStorage.removeItem(key);
    }
  } catch {
    // Ignore storage errors
  }
}

/**
 * Clears browser/WebView runtime caches, legacy IndexedDB stores, transient
 * navigation/room state, and (optionally) `.soqaro/cache/audio` on disk.
 * Preserves user login session, app settings, Alist config, and local directory handle.
 */
export async function clearClientUpdateCaches(
  options: ClearClientUpdateCachesOptions = {}
): Promise<void> {
  const { clearLocalDiskCache = true, resetVersionStamp = false } = options;

  clearTransientStorage(resetVersionStamp);

  const tasks: Array<Promise<unknown>> = [
    clearWindowCaches(),
    unregisterServiceWorkers(),
    clearLegacyIndexedDatabases()
  ];
  if (clearLocalDiskCache) {
    tasks.push(clearLocalRootAudioCacheIfGranted().catch(() => undefined));
  }
  await Promise.allSettled(tasks);
}

export async function resolveRuntimeCacheStamp(): Promise<string> {
  const webVersion = getCurrentAppVersion();
  const shellVersion = await resolveCurrentAppVersion().catch(() => webVersion);
  return shellVersion === webVersion ? webVersion : `${shellVersion}::${webVersion}`;
}

/**
 * Detects software or web-bundle version changes on startup and automatically
 * purges stale runtime/disk caches before they can cause hydration or playback errors.
 */
export async function runAppVersionCacheCleanupIfNeeded(): Promise<boolean> {
  if (typeof window === "undefined") return false;

  const currentStamp = await resolveRuntimeCacheStamp();
  let previousStamp: string | null = null;
  try {
    previousStamp = window.localStorage.getItem(APP_CACHE_VERSION_STORAGE_KEY);
  } catch {
    return false;
  }

  if (previousStamp === currentStamp) {
    return false;
  }

  await clearClientUpdateCaches({ clearLocalDiskCache: true });

  try {
    window.localStorage.setItem(APP_CACHE_VERSION_STORAGE_KEY, currentStamp);
  } catch {
    // Ignore storage quota errors
  }
  return true;
}

export function isStaleAssetError(error: unknown): boolean {
  if (!error) return false;
  const parts: string[] = [];
  if (typeof error === "string") {
    parts.push(error);
  } else if (error instanceof Error) {
    parts.push(error.name, error.message);
  } else if (typeof error === "object") {
    const record = error as { name?: unknown; message?: unknown };
    if (typeof record.name === "string") parts.push(record.name);
    if (typeof record.message === "string") parts.push(record.message);
  }
  const combined = parts.join(" ");
  return STALE_ASSET_PATTERNS.some((pattern) => pattern.test(combined));
}

function isNextStaticAssetElement(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  const element = target as { tagName?: string; src?: string; href?: string; rel?: string };
  const tag = element.tagName?.toUpperCase();
  if (tag === "SCRIPT" && typeof element.src === "string") {
    return element.src.includes("/_next/static/");
  }
  if (
    tag === "LINK" &&
    element.rel?.toLowerCase() === "stylesheet" &&
    typeof element.href === "string"
  ) {
    return element.href.includes("/_next/static/");
  }
  return false;
}

/**
 * Recovers automatically from stale JS/CSS chunks after a deployment by purging
 * client caches and triggering a single cooldown-guarded page reload.
 */
export function installStaleChunkRecovery(options?: {
  now?: () => number;
  reload?: () => void;
}): () => void {
  if (typeof window === "undefined") {
    return () => undefined;
  }

  const getNow = options?.now ?? (() => Date.now());
  const triggerReload = options?.reload ?? (() => window.location.reload());
  let reloading = false;

  const recoverOnce = () => {
    if (reloading) return;
    const now = getNow();
    try {
      const lastReloadRaw = window.sessionStorage.getItem(CHUNK_RELOAD_AT_SESSION_KEY);
      const lastReloadAt = lastReloadRaw ? Number(lastReloadRaw) : 0;
      if (Number.isFinite(lastReloadAt) && lastReloadAt > 0 && now - lastReloadAt < CHUNK_RELOAD_COOLDOWN_MS) {
        return;
      }
      window.sessionStorage.setItem(CHUNK_RELOAD_AT_SESSION_KEY, String(now));
    } catch {
      // Proceed even if sessionStorage is unavailable
    }

    reloading = true;
    void clearClientUpdateCaches({
      clearLocalDiskCache: false,
      resetVersionStamp: true
    }).finally(() => {
      triggerReload();
    });
  };

  const handleError = (event: ErrorEvent) => {
    if (isStaleAssetError(event.error ?? event.message) || isNextStaticAssetElement(event.target)) {
      recoverOnce();
    }
  };

  const handleUnhandledRejection = (event: PromiseRejectionEvent) => {
    if (isStaleAssetError(event.reason)) {
      recoverOnce();
    }
  };

  window.addEventListener("error", handleError, true);
  window.addEventListener("unhandledrejection", handleUnhandledRejection);

  return () => {
    window.removeEventListener("error", handleError, true);
    window.removeEventListener("unhandledrejection", handleUnhandledRejection);
  };
}
