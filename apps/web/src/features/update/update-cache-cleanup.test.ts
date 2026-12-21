import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  APP_CACHE_VERSION_STORAGE_KEY,
  CHUNK_RELOAD_AT_SESSION_KEY,
  installStaleChunkRecovery,
  isStaleAssetError,
  runAppVersionCacheCleanupIfNeeded
} from "./update-cache-cleanup";

const clearLocalRootAudioCacheIfGrantedMock = vi.fn().mockResolvedValue({
  deletedEntryCount: 2,
  failedEntryCount: 0
});
const resolveCurrentAppVersionMock = vi.fn().mockResolvedValue("1.0.3");
const getCurrentAppVersionMock = vi.fn().mockReturnValue("1.0.3");

vi.mock("@/features/library/local-root-storage", () => ({
  clearLocalRootAudioCacheIfGranted: (...args: unknown[]) =>
    clearLocalRootAudioCacheIfGrantedMock(...args)
}));

vi.mock("./update-checker", () => ({
  resolveCurrentAppVersion: (...args: unknown[]) => resolveCurrentAppVersionMock(...args),
  getCurrentAppVersion: (...args: unknown[]) => getCurrentAppVersionMock(...args)
}));

function createStorageMock() {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    }
  };
}

describe("update-cache-cleanup", () => {
  let localStorageMock: ReturnType<typeof createStorageMock>;
  let sessionStorageMock: ReturnType<typeof createStorageMock>;
  let deletedCaches: string[];
  let unregisteredSwCount: number;
  let deletedDatabases: string[];
  const listeners = new Map<string, Set<EventListener>>();

  beforeEach(() => {
    vi.clearAllMocks();
    localStorageMock = createStorageMock();
    sessionStorageMock = createStorageMock();
    deletedCaches = [];
    unregisteredSwCount = 0;
    deletedDatabases = [];
    listeners.clear();

    resolveCurrentAppVersionMock.mockResolvedValue("1.0.3");
    getCurrentAppVersionMock.mockReturnValue("1.0.3");

    const cachesMock = {
      keys: vi.fn().mockResolvedValue(["next-data", "soqaro-static-v1"]),
      delete: vi.fn(async (key: string) => {
        deletedCaches.push(key);
        return true;
      })
    };

    const swMock = {
      getRegistrations: vi.fn().mockResolvedValue([
        {
          unregister: vi.fn(async () => {
            unregisteredSwCount += 1;
            return true;
          })
        }
      ])
    };

    const indexedDbMock = {
      databases: vi.fn().mockResolvedValue([
        { name: "soqaro-local-root-v1" },
        { name: "soqaro-audio-cache" },
        { name: "stale-custom-db" }
      ]),
      deleteDatabase: vi.fn((name: string) => {
        deletedDatabases.push(name);
        const req: { onsuccess?: () => void; onerror?: () => void; onblocked?: () => void } = {};
        queueMicrotask(() => req.onsuccess?.());
        return req;
      })
    };

    vi.stubGlobal("window", {
      localStorage: localStorageMock,
      sessionStorage: sessionStorageMock,
      caches: cachesMock,
      location: { reload: vi.fn() },
      addEventListener: vi.fn((type: string, handler: EventListener) => {
        const set = listeners.get(type) ?? new Set<EventListener>();
        set.add(handler);
        listeners.set(type, set);
      }),
      removeEventListener: vi.fn((type: string, handler: EventListener) => {
        listeners.get(type)?.delete(handler);
      })
    });
    vi.stubGlobal("navigator", { serviceWorker: swMock });
    vi.stubGlobal("indexedDB", indexedDbMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("purges stale caches on version upgrade while preserving user session, settings, and root handle DB", async () => {
    localStorageMock.setItem(APP_CACHE_VERSION_STORAGE_KEY, "1.0.2");
    localStorageMock.setItem("soqaro-session", '{"userId":"u1"}');
    localStorageMock.setItem("soqaro-settings-v1", '{"theme":"dark"}');
    localStorageMock.setItem("soqaro-alist-config-v1", '{"url":"https://pan.example.com"}');
    localStorageMock.setItem("soqaro-last-room", "room-old");
    localStorageMock.setItem("soqaro-desktop-lyrics-snapshot", '{"line":"stale"}');
    sessionStorageMock.setItem("soqaro-pending-room-snapshot", '{"room":"old"}');
    sessionStorageMock.setItem("soqaro-away-room", "room-old");

    const ran = await runAppVersionCacheCleanupIfNeeded();

    expect(ran).toBe(true);
    expect(localStorageMock.getItem(APP_CACHE_VERSION_STORAGE_KEY)).toBe("1.0.3");

    // Stale caches purged
    expect(deletedCaches).toEqual(["next-data", "soqaro-static-v1"]);
    expect(unregisteredSwCount).toBe(1);
    expect(deletedDatabases).toContain("soqaro-audio-cache");
    expect(deletedDatabases).toContain("stale-custom-db");
    expect(deletedDatabases).not.toContain("soqaro-local-root-v1");
    expect(clearLocalRootAudioCacheIfGrantedMock).toHaveBeenCalledTimes(1);
    expect(localStorageMock.getItem("soqaro-last-room")).toBeNull();
    expect(localStorageMock.getItem("soqaro-desktop-lyrics-snapshot")).toBeNull();
    expect(sessionStorageMock.getItem("soqaro-pending-room-snapshot")).toBeNull();
    expect(sessionStorageMock.getItem("soqaro-away-room")).toBeNull();

    // User state preserved
    expect(localStorageMock.getItem("soqaro-session")).toBe('{"userId":"u1"}');
    expect(localStorageMock.getItem("soqaro-settings-v1")).toBe('{"theme":"dark"}');
    expect(localStorageMock.getItem("soqaro-alist-config-v1")).toBe('{"url":"https://pan.example.com"}');
  });

  it("skips cleanup when the version stamp matches", async () => {
    localStorageMock.setItem(APP_CACHE_VERSION_STORAGE_KEY, "1.0.3");

    const ran = await runAppVersionCacheCleanupIfNeeded();

    expect(ran).toBe(false);
    expect(deletedCaches).toEqual([]);
    expect(clearLocalRootAudioCacheIfGrantedMock).not.toHaveBeenCalled();
  });

  it("detects stale chunk errors and enforces a reload cooldown", async () => {
    expect(isStaleAssetError(new Error("Loading chunk 42 failed"))).toBe(true);
    expect(isStaleAssetError("Failed to fetch dynamically imported module: /_next/static/a.js")).toBe(true);
    expect(isStaleAssetError(new Error("Network timeout"))).toBe(false);

    let now = 100_000;
    const reload = vi.fn();
    const dispose = installStaleChunkRecovery({
      now: () => now,
      reload
    });

    const rejectionHandlers = Array.from(listeners.get("unhandledrejection") ?? []);
    expect(rejectionHandlers.length).toBe(1);

    rejectionHandlers[0]!({
      reason: new Error("ChunkLoadError: Loading chunk app-layout failed")
    } as unknown as Event);

    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(reload).toHaveBeenCalledTimes(1);
    expect(sessionStorageMock.getItem(CHUNK_RELOAD_AT_SESSION_KEY)).toBe("100000");

    // Second error within cooldown must NOT reload again
    now += 5_000;
    const disposeSecond = installStaleChunkRecovery({
      now: () => now,
      reload
    });
    const nextHandlers = Array.from(listeners.get("unhandledrejection") ?? []);
    nextHandlers[nextHandlers.length - 1]!({
      reason: new Error("ChunkLoadError: Loading chunk app-layout failed")
    } as unknown as Event);

    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(reload).toHaveBeenCalledTimes(1);

    dispose();
    disposeSecond();
  });
});
