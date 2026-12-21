"use client";

export type ClientStorageCategoryEntry = {
  id: string;
  label: string;
  keyCount: number;
  bytes: number;
};

export type ClientCacheBucketEntry = {
  name: string;
  entryCount: number;
  knownBytes: number;
};

export type ClientIndexedDbEntry = {
  name: string;
  version: number | null;
  label: string;
};

export type OriginUsageDetailEntry = {
  key: string;
  label: string;
  bytes: number;
};

export type ClientRuntimeStorageStats = {
  localStorage: {
    keyCount: number;
    bytes: number;
    categories: ClientStorageCategoryEntry[];
  };
  sessionStorage: {
    keyCount: number;
    bytes: number;
  };
  cacheStorage: {
    supported: boolean;
    bucketCount: number;
    entryCount: number;
    knownBytes: number;
    buckets: ClientCacheBucketEntry[];
  };
  indexedDb: {
    supported: boolean;
    databaseCount: number;
    databases: ClientIndexedDbEntry[];
  };
  originQuota: {
    supported: boolean;
    usageBytes: number;
    quotaBytes: number;
    usageDetails: OriginUsageDetailEntry[];
  };
  totalBytes: number;
};

const textEncoder = typeof TextEncoder !== "undefined" ? new TextEncoder() : null;

export function measureUtf8Bytes(value: string): number {
  if (!value) return 0;
  if (textEncoder) {
    return textEncoder.encode(value).byteLength;
  }
  return value.length * 2;
}

export function classifyLocalStorageKey(key: string): { id: string; label: string } {
  if (
    key === "soqaro-settings-v1" ||
    key.startsWith("soqaro-desktop-lyrics")
  ) {
    return { id: "preferences", label: "界面与播放设置" };
  }
  if (key === "soqaro-session" || key === "soqaro-alist-config-v1") {
    return { id: "account", label: "账号与外部源配置" };
  }
  if (key.startsWith("soqaro_local_profile") || key === "soqaro-lyrics-offsets-v1") {
    return { id: "listening", label: "听歌画像与歌词偏移" };
  }
  if (
    key === "soqaro-last-room" ||
    key === "soqaro-playlists-version" ||
    key === "soqaro-app-cache-version" ||
    key.startsWith("soqaro-dismissed")
  ) {
    return { id: "runtime", label: "房间与运行状态" };
  }
  return { id: "other", label: "其他键值" };
}

function getIndexedDbLabel(name: string): string {
  if (name === "soqaro-local-root-v1") {
    return "本地目录授权句柄";
  }
  return "其他数据库";
}

function getUsageDetailLabel(key: string): string {
  switch (key) {
    case "indexedDB":
      return "IndexedDB";
    case "caches":
      return "Cache Storage";
    case "serviceWorkerRegistrations":
      return "Service Worker";
    case "fileSystem":
      return "浏览器文件系统";
    default:
      return key;
  }
}

export function inspectWebStorageArea(
  area: Storage | null | undefined,
  groupKeys: boolean
): {
  keyCount: number;
  bytes: number;
  categories: ClientStorageCategoryEntry[];
} {
  if (!area) {
    return { keyCount: 0, bytes: 0, categories: [] };
  }
  const categoryMap = new Map<string, ClientStorageCategoryEntry>();
  let keyCount = 0;
  let bytes = 0;

  try {
    const totalKeys = area.length;
    for (let i = 0; i < totalKeys; i += 1) {
      const key = area.key(i);
      if (key === null) continue;
      const value = area.getItem(key) ?? "";
      const itemBytes = measureUtf8Bytes(key) + measureUtf8Bytes(value);
      keyCount += 1;
      bytes += itemBytes;

      if (groupKeys) {
        const category = classifyLocalStorageKey(key);
        const existing = categoryMap.get(category.id);
        if (existing) {
          existing.keyCount += 1;
          existing.bytes += itemBytes;
        } else {
          categoryMap.set(category.id, {
            id: category.id,
            label: category.label,
            keyCount: 1,
            bytes: itemBytes
          });
        }
      }
    }
  } catch {
    return { keyCount: 0, bytes: 0, categories: [] };
  }

  const categories = Array.from(categoryMap.values()).sort(
    (a, b) => b.bytes - a.bytes || b.keyCount - a.keyCount
  );
  return { keyCount, bytes, categories };
}

async function inspectCacheStorage(signal?: AbortSignal): Promise<{
  supported: boolean;
  bucketCount: number;
  entryCount: number;
  knownBytes: number;
  buckets: ClientCacheBucketEntry[];
}> {
  if (typeof window === "undefined" || !("caches" in window) || !window.caches) {
    return { supported: false, bucketCount: 0, entryCount: 0, knownBytes: 0, buckets: [] };
  }

  try {
    const names = await window.caches.keys();
    if (signal?.aborted) {
      return { supported: true, bucketCount: 0, entryCount: 0, knownBytes: 0, buckets: [] };
    }

    const buckets: ClientCacheBucketEntry[] = [];
    let totalEntries = 0;
    let totalKnownBytes = 0;

    for (const name of names) {
      if (signal?.aborted) break;
      try {
        const cache = await window.caches.open(name);
        const requests = await cache.keys();
        let knownBytes = 0;
        for (const request of requests) {
          if (signal?.aborted) break;
          try {
            const response = await cache.match(request);
            const lengthHeader = response?.headers.get("content-length");
            const parsedLength = lengthHeader ? Number(lengthHeader) : 0;
            if (Number.isFinite(parsedLength) && parsedLength > 0) {
              knownBytes += parsedLength;
            }
          } catch {
            // Skip unreadable entry
          }
        }
        totalEntries += requests.length;
        totalKnownBytes += knownBytes;
        buckets.push({
          name,
          entryCount: requests.length,
          knownBytes
        });
      } catch {
        // Skip unreadable cache bucket
      }
    }

    buckets.sort((a, b) => b.knownBytes - a.knownBytes || b.entryCount - a.entryCount);
    return {
      supported: true,
      bucketCount: buckets.length,
      entryCount: totalEntries,
      knownBytes: totalKnownBytes,
      buckets
    };
  } catch {
    return { supported: false, bucketCount: 0, entryCount: 0, knownBytes: 0, buckets: [] };
  }
}

async function inspectIndexedDatabases(): Promise<{
  supported: boolean;
  databaseCount: number;
  databases: ClientIndexedDbEntry[];
}> {
  if (typeof indexedDB === "undefined") {
    return { supported: false, databaseCount: 0, databases: [] };
  }
  const factory = indexedDB as IDBFactory & {
    databases?: () => Promise<Array<{ name?: string; version?: number }>>;
  };
  if (typeof factory.databases !== "function") {
    return { supported: false, databaseCount: 0, databases: [] };
  }
  try {
    const listed = await factory.databases();
    const databases = listed
      .filter((entry): entry is { name: string; version?: number } => Boolean(entry?.name))
      .map((entry) => ({
        name: entry.name,
        version: typeof entry.version === "number" ? entry.version : null,
        label: getIndexedDbLabel(entry.name)
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
    return {
      supported: true,
      databaseCount: databases.length,
      databases
    };
  } catch {
    return { supported: false, databaseCount: 0, databases: [] };
  }
}

async function inspectOriginQuota(): Promise<{
  supported: boolean;
  usageBytes: number;
  quotaBytes: number;
  usageDetails: OriginUsageDetailEntry[];
}> {
  if (
    typeof navigator === "undefined" ||
    !navigator.storage ||
    typeof navigator.storage.estimate !== "function"
  ) {
    return { supported: false, usageBytes: 0, quotaBytes: 0, usageDetails: [] };
  }
  try {
    const estimate = (await navigator.storage.estimate()) as StorageEstimate & {
      usageDetails?: Record<string, number>;
    };
    const usageBytes = typeof estimate.usage === "number" && Number.isFinite(estimate.usage)
      ? Math.max(0, estimate.usage)
      : 0;
    const quotaBytes = typeof estimate.quota === "number" && Number.isFinite(estimate.quota)
      ? Math.max(0, estimate.quota)
      : 0;
    const usageDetails = Object.entries(estimate.usageDetails ?? {})
      .filter(([, value]) => typeof value === "number" && Number.isFinite(value) && value > 0)
      .map(([key, bytes]) => ({
        key,
        label: getUsageDetailLabel(key),
        bytes
      }))
      .sort((a, b) => b.bytes - a.bytes);
    return {
      supported: true,
      usageBytes,
      quotaBytes,
      usageDetails
    };
  } catch {
    return { supported: false, usageBytes: 0, quotaBytes: 0, usageDetails: [] };
  }
}

export async function inspectClientRuntimeStorage(
  signal?: AbortSignal
): Promise<ClientRuntimeStorageStats> {
  const localStats =
    typeof window !== "undefined"
      ? inspectWebStorageArea(window.localStorage, true)
      : { keyCount: 0, bytes: 0, categories: [] };
  const sessionStats =
    typeof window !== "undefined"
      ? inspectWebStorageArea(window.sessionStorage, false)
      : { keyCount: 0, bytes: 0, categories: [] };

  const [cacheStorage, indexedDb, originQuota] = await Promise.all([
    inspectCacheStorage(signal),
    inspectIndexedDatabases(),
    inspectOriginQuota()
  ]);

  const bucketUsage = originQuota.supported
    ? Math.max(originQuota.usageBytes, cacheStorage.knownBytes)
    : cacheStorage.knownBytes;

  return {
    localStorage: localStats,
    sessionStorage: {
      keyCount: sessionStats.keyCount,
      bytes: sessionStats.bytes
    },
    cacheStorage,
    indexedDb,
    originQuota,
    totalBytes: localStats.bytes + sessionStats.bytes + bucketUsage
  };
}
