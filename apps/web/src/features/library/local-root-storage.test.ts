import { describe, expect, it, vi } from "vitest";
import type { RepositoryDirectoryHandle, RepositoryFileHandle } from "./directory-handle";
import {
  buildCachedAudioFileName,
  classifyLocalRootRelativePath,
  collectLocalRootStorageStats,
  inferAudioExtensionFromMime,
  isDirectCacheEligibleUrl,
  isSupportedAudioFileName,
  parseAudioFileNameMetadata,
  parseCachedAudioFileName,
  scheduleDeferredAudioCache
} from "./local-root-storage";

describe("local-root-storage helpers", () => {
  it("recognizes supported audio file extensions", () => {
    expect(isSupportedAudioFileName("晴天.mp3")).toBe(true);
    expect(isSupportedAudioFileName("夜曲.FLAC")).toBe(true);
    expect(isSupportedAudioFileName("track.m4a")).toBe(true);
    expect(isSupportedAudioFileName("cover.jpg")).toBe(false);
    expect(isSupportedAudioFileName("lyrics.lrc")).toBe(false);
  });

  it("parses artist and title from local audio file names", () => {
    expect(parseAudioFileNameMetadata("周杰伦 - 晴天.flac")).toEqual({
      artist: "周杰伦",
      title: "晴天"
    });
    expect(parseAudioFileNameMetadata("纯音乐.mp3")).toEqual({
      artist: "本地歌曲",
      title: "纯音乐"
    });
  });

  it("only recognizes .soqaro/cache/audio and user root audio while ignoring all legacy directories", () => {
    expect(classifyLocalRootRelativePath(".soqaro/cache/audio/bilibili_BV1_exhigh.m4a")).toBe("cache");
    expect(classifyLocalRootRelativePath("周杰伦 - 稻香.mp3")).toBe("local");
    expect(classifyLocalRootRelativePath("sub/花海.m4a")).toBe("local");
    expect(classifyLocalRootRelativePath("notes.txt")).toBeNull();

    // Legacy directories and files must not be recognized or migrated.
    expect(classifyLocalRootRelativePath(".soqaro/cache/legacy.bin")).toBeNull();
    expect(classifyLocalRootRelativePath(".soqaro/cache/audio/nested/song.mp3")).toBeNull();
    expect(classifyLocalRootRelativePath(".soqaro/cache/audio/readme.txt")).toBeNull();
    expect(classifyLocalRootRelativePath(".soqaro/cache/artwork/cover.webp")).toBeNull();
    expect(classifyLocalRootRelativePath(".soqaro/cache/previews/a.mp3")).toBeNull();
    expect(classifyLocalRootRelativePath(".soqaro/library/audio/song.flac")).toBeNull();
    expect(classifyLocalRootRelativePath(".soqaro/library/sources/ab/abcdef.mp3")).toBeNull();
    expect(classifyLocalRootRelativePath(".soqaro/library/artwork/cover.jpg")).toBeNull();
    expect(classifyLocalRootRelativePath(".soqaro/library/lyrics/a.lrc")).toBeNull();
    expect(classifyLocalRootRelativePath(".soqaro/assets/playback/000000.opus")).toBeNull();
    expect(classifyLocalRootRelativePath(".soqaro/repository.json")).toBeNull();
  });

  it("builds sanitized cache file names and avoids collisions for long track ids", () => {
    expect(inferAudioExtensionFromMime("audio/mp4; codecs=mp4a.40.2")).toBe("m4a");
    expect(inferAudioExtensionFromMime("audio/flac")).toBe("flac");
    expect(inferAudioExtensionFromMime("audio/mpeg")).toBe("mp3");
    expect(
      buildCachedAudioFileName("bilibili", "BV1xx411c7mD:12345", "exhigh", "audio/mp4")
    ).toBe("bilibili_BV1xx411c7mD_12345_exhigh.m4a");

    const prefix = "https://alist.example.com/d/music/very/long/folder/structure/that/exceeds/ninety-six/chars/";
    const first = buildCachedAudioFileName("alist", `${prefix}track-one.flac`, "lossless", "audio/flac");
    const second = buildCachedAudioFileName("alist", `${prefix}track-two.flac`, "lossless", "audio/flac");
    expect(first).not.toBe(second);
    expect(first.endsWith("_lossless.flac")).toBe(true);
  });

  it("allows direct third-party HTTPS and desktop loopback URLs while blocking server proxy URLs", () => {
    expect(isDirectCacheEligibleUrl("https://m701.music.126.net/abc/song.mp3", false)).toBe(true);
    expect(isDirectCacheEligibleUrl("https://ws.stream.qqmusic.qq.com/song.m4a", false)).toBe(true);
    expect(isDirectCacheEligibleUrl("http://127.0.0.1:18421/bilibili/stream/token123", false)).toBe(true);

    // Server proxy routes and credentialed endpoints must never be cached via server traffic.
    expect(isDirectCacheEligibleUrl("https://soqaro.witw.top/v1/providers/bilibili/tracks/BV1/audio", true)).toBe(false);
    expect(isDirectCacheEligibleUrl("/v1/providers/bilibili/tracks/BV1/audio", false)).toBe(false);
    expect(isDirectCacheEligibleUrl("/v1/storage/alist/stream?url=https%3A%2F%2Fcdn.example%2Fa.mp3", false)).toBe(false);
    expect(isDirectCacheEligibleUrl("blob:https://soqaro.witw.top/uuid", false)).toBe(false);
    expect(isDirectCacheEligibleUrl("http://cdn.example.com/insecure.mp3", false)).toBe(false);
  });

  it("defers background caching until audio buffers comfortably and honors abort", () => {
    const listeners = new Map<string, Set<EventListener>>();
    let readyState = 1;
    const fakeAudio = {
      get readyState() {
        return readyState;
      },
      currentTime: 0,
      duration: 200,
      paused: false,
      buffered: {
        length: 0,
        start: () => 0,
        end: () => 0
      },
      addEventListener: (type: string, fn: EventListener) => {
        const set = listeners.get(type) ?? new Set<EventListener>();
        set.add(fn);
        listeners.set(type, set);
      },
      removeEventListener: (type: string, fn: EventListener) => {
        listeners.get(type)?.delete(fn);
      }
    } as unknown as HTMLAudioElement;

    const controller = new AbortController();
    const runCache = vi.fn();
    scheduleDeferredAudioCache(fakeAudio, runCache, controller.signal);

    // Must not start downloading concurrently while still loading initial metadata
    expect(runCache).not.toHaveBeenCalled();

    // Once browser reports canplaythrough (readyState 4), background cache begins once
    readyState = 4;
    for (const handler of listeners.get("canplaythrough") ?? []) {
      handler(new Event("canplaythrough"));
    }
    expect(runCache).toHaveBeenCalledTimes(1);

    // Aborted before ready must never run
    const abortedController = new AbortController();
    const cancelledRun = vi.fn();
    readyState = 1;
    scheduleDeferredAudioCache(fakeAudio, cancelledRun, abortedController.signal);
    abortedController.abort();
    readyState = 4;
    for (const handler of listeners.get("canplaythrough") ?? []) {
      handler(new Event("canplaythrough"));
    }
    expect(cancelledRun).not.toHaveBeenCalled();
  });

  it("parses provider, track id, quality and extension from cached audio filenames", () => {
    expect(parseCachedAudioFileName("netease_186016_exhigh.mp3")).toEqual({
      provider: "netease",
      trackId: "186016",
      quality: "exhigh",
      extension: "mp3"
    });
    expect(parseCachedAudioFileName("bilibili_BV197Yw65E4p_42354607695_lossless.m4a")).toEqual({
      provider: "bilibili",
      trackId: "BV197Yw65E4p_42354607695",
      quality: "lossless",
      extension: "m4a"
    });
    expect(parseCachedAudioFileName("qqmusic_001abc_hires.flac")).toEqual({
      provider: "qqmusic",
      trackId: "001abc",
      quality: "hires",
      extension: "flac"
    });
    expect(parseCachedAudioFileName("manual_custom_track.mp3")).toEqual({
      provider: "other",
      trackId: "manual_custom_track",
      quality: null,
      extension: "mp3"
    });
  });

  it("collects detailed provider, quality, format, directory and residue storage stats", async () => {
    type FakeFileNode = { size: number; lastModified: number };
    type FakeTree = { [name: string]: FakeTree | FakeFileNode };
    const isFakeFileNode = (node: FakeTree | FakeFileNode): node is FakeFileNode =>
      typeof (node as FakeFileNode).size === "number" &&
      typeof (node as FakeFileNode).lastModified === "number";

    const makeFile = (name: string, size: number, lastModified: number): RepositoryFileHandle => ({
      kind: "file",
      name,
      getMetadata: async () => ({ size, lastModified }),
      getSize: async () => size,
      getFile: async () => new File([new Uint8Array(size)], name, { lastModified }),
      createWritable: async () => {
        throw new Error("not used");
      }
    });

    const makeDir = (name: string, tree: FakeTree): RepositoryDirectoryHandle => ({
      kind: "directory",
      name,
      getDirectoryHandle: async () => {
        throw new Error("not used");
      },
      getFileHandle: async () => {
        throw new Error("not used");
      },
      removeEntry: async () => undefined,
      async *values() {
        for (const [childName, node] of Object.entries(tree)) {
          if (isFakeFileNode(node)) {
            yield makeFile(childName, node.size, node.lastModified);
          } else {
            yield makeDir(childName, node);
          }
        }
      }
    });

    const root = makeDir("MusicRoot", {
      ".soqaro": {
        cache: {
          audio: {
            "netease_1001_exhigh.mp3": { size: 4_000_000, lastModified: 1_700_000_000_000 },
            "bilibili_BV1_42_lossless.m4a": { size: 12_000_000, lastModified: 1_700_000_500_000 },
            "netease_1002_lossless.flac": { size: 28_000_000, lastModified: 1_700_000_200_000 },
            "netease_1003_exhigh.mp3.writing-tmp": { size: 512_000, lastModified: 1_700_000_300_000 }
          }
        },
        "stale.json": { size: 1024, lastModified: 1_699_000_000_000 }
      },
      "周杰伦 - 晴天.flac": { size: 32_000_000, lastModified: 1_700_000_100_000 },
      OST: {
        "Yoko - Track.mp3": { size: 8_000_000, lastModified: 1_700_000_400_000 }
      },
      "notes.txt": { size: 400, lastModified: 1_700_000_000_000 }
    });

    const stats = await collectLocalRootStorageStats(root);

    expect(stats.cache.fileCount).toBe(3);
    expect(stats.cache.bytes).toBe(44_000_000);
    expect(stats.cache.latestModified).toBe(1_700_000_500_000);
    expect(stats.cache.byProvider).toEqual([
      { provider: "netease", fileCount: 2, bytes: 32_000_000 },
      { provider: "bilibili", fileCount: 1, bytes: 12_000_000 }
    ]);
    expect(stats.cache.byQuality).toEqual([
      { quality: "lossless", fileCount: 2, bytes: 40_000_000 },
      { quality: "exhigh", fileCount: 1, bytes: 4_000_000 }
    ]);
    expect(stats.cache.byFormat).toEqual([
      { extension: "FLAC", fileCount: 1, bytes: 28_000_000 },
      { extension: "M4A", fileCount: 1, bytes: 12_000_000 },
      { extension: "MP3", fileCount: 1, bytes: 4_000_000 }
    ]);
    expect(stats.cache.files[0]?.fileName).toBe("netease_1002_lossless.flac");

    expect(stats.local.fileCount).toBe(2);
    expect(stats.local.bytes).toBe(40_000_000);
    expect(stats.local.directoryCount).toBe(2);
    expect(stats.local.byDirectory).toEqual([
      { directory: "", fileCount: 1, bytes: 32_000_000 },
      { directory: "OST", fileCount: 1, bytes: 8_000_000 }
    ]);

    expect(stats.residue.fileCount).toBe(2);
    expect(stats.residue.bytes).toBe(513_024);
    expect(stats.totalBytes).toBe(84_513_024);
    expect(stats.totalFileCount).toBe(7);
  });
});
