import { describe, expect, it } from "vitest";
import {
  buildCachedAudioFileName,
  classifyLocalRootRelativePath,
  inferAudioExtensionFromMime,
  isDirectCacheEligibleUrl,
  isSupportedAudioFileName,
  parseAudioFileNameMetadata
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
    expect(parseAudioFileNameMetadata("周杰伦 - 晴天 [a1b2c3d4].flac")).toEqual({
      artist: "周杰伦",
      title: "晴天"
    });
    expect(parseAudioFileNameMetadata("纯音乐 [deadbeef].mp3")).toEqual({
      artist: "本地歌曲",
      title: "纯音乐"
    });
  });

  it("classifies files inside the root directory into cache, saved, external, and other", () => {
    expect(classifyLocalRootRelativePath(".soqaro/cache/audio/bilibili_BV1_exhigh.m4a")).toBe("cache");
    expect(classifyLocalRootRelativePath(".soqaro/cache/legacy.bin")).toBe("cache");
    expect(classifyLocalRootRelativePath(".soqaro/library/audio/song.flac")).toBe("saved");
    expect(classifyLocalRootRelativePath(".soqaro/library/sources/ab/abcdef.mp3")).toBe("saved");
    expect(classifyLocalRootRelativePath("周杰伦 - 稻香.mp3")).toBe("external");
    expect(classifyLocalRootRelativePath("sub/花海.m4a")).toBe("external");
    expect(classifyLocalRootRelativePath("notes.txt")).toBeNull();
    expect(classifyLocalRootRelativePath(".soqaro/library/artwork/cover.jpg")).toBe("other");
    expect(classifyLocalRootRelativePath(".soqaro/cache/artwork/cover.webp")).toBe("other");
    expect(classifyLocalRootRelativePath(".soqaro/library/lyrics/a.lrc")).toBe("other");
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
});
