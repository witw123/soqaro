import { afterEach, describe, expect, it, vi } from "vitest";
import {
  classifyLocalStorageKey,
  inspectClientRuntimeStorage,
  inspectWebStorageArea
} from "./client-storage-stats";

function createFakeStorage(entries: Record<string, string>): Storage {
  const keys = Object.keys(entries);
  return {
    get length() {
      return keys.length;
    },
    clear: () => undefined,
    getItem: (key: string) => entries[key] ?? null,
    key: (index: number) => keys[index] ?? null,
    removeItem: () => undefined,
    setItem: () => undefined
  };
}

describe("client-storage-stats", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("classifies known Soqaro localStorage keys into readable categories", () => {
    expect(classifyLocalStorageKey("soqaro-settings-v1").id).toBe("preferences");
    expect(classifyLocalStorageKey("soqaro-desktop-lyrics-position").id).toBe("preferences");
    expect(classifyLocalStorageKey("soqaro-session").id).toBe("account");
    expect(classifyLocalStorageKey("soqaro-alist-config-v1").id).toBe("account");
    expect(classifyLocalStorageKey("soqaro_local_profile_u1").id).toBe("listening");
    expect(classifyLocalStorageKey("soqaro-lyrics-offsets-v1").id).toBe("listening");
    expect(classifyLocalStorageKey("soqaro-last-room").id).toBe("runtime");
    expect(classifyLocalStorageKey("custom-key").id).toBe("other");
  });

  it("measures UTF-8 bytes and groups localStorage categories sorted by size", () => {
    const storage = createFakeStorage({
      "soqaro-settings-v1": JSON.stringify({ theme: "dark", layout: { uiScale: 1 } }),
      "soqaro-last-room": "ROOM01",
      "soqaro-lyrics-offsets-v1": JSON.stringify({ "netease:1": 250 })
    });

    const stats = inspectWebStorageArea(storage, true);
    expect(stats.keyCount).toBe(3);
    expect(stats.bytes).toBeGreaterThan(0);
    expect(stats.categories.map((cat) => cat.id)).toEqual([
      "preferences",
      "listening",
      "runtime"
    ]);
  });

  it("aggregates web storage, cache storage, IndexedDB and origin quota estimates", async () => {
    const local = createFakeStorage({
      "soqaro-settings-v1": '{"theme":"dark"}'
    });
    const session = createFakeStorage({
      "soqaro-away-room": "KUIFOJ"
    });
    const fakeCache = {
      keys: async () => [{ url: "https://soqaro.witw.top/chunk.js" }],
      match: async () => ({
        headers: new Headers({ "content-length": "2048" })
      })
    };

    vi.stubGlobal("window", {
      localStorage: local,
      sessionStorage: session,
      caches: {
        keys: async () => ["next-static-v1"],
        open: async () => fakeCache
      }
    });
    vi.stubGlobal("indexedDB", {
      databases: async () => [{ name: "soqaro-local-root-v1", version: 1 }]
    });
    vi.stubGlobal("navigator", {
      storage: {
        estimate: async () => ({
          usage: 8192,
          quota: 1024 * 1024 * 1024,
          usageDetails: { indexedDB: 6144, caches: 2048 }
        })
      }
    });

    const stats = await inspectClientRuntimeStorage();
    expect(stats.localStorage.keyCount).toBe(1);
    expect(stats.sessionStorage.keyCount).toBe(1);
    expect(stats.cacheStorage.supported).toBe(true);
    expect(stats.cacheStorage.bucketCount).toBe(1);
    expect(stats.cacheStorage.entryCount).toBe(1);
    expect(stats.cacheStorage.knownBytes).toBe(2048);
    expect(stats.indexedDb.databaseCount).toBe(1);
    expect(stats.indexedDb.databases[0]).toEqual({
      name: "soqaro-local-root-v1",
      version: 1,
      label: "本地目录授权句柄"
    });
    expect(stats.originQuota.supported).toBe(true);
    expect(stats.originQuota.usageBytes).toBe(8192);
    expect(stats.totalBytes).toBe(stats.localStorage.bytes + stats.sessionStorage.bytes + 8192);
  });
});
