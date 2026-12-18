import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyAudioSource,
  extractApiErrorMessage,
  hasPlayableTrackSource,
  parseBilibiliTrackRef,
  resolveTrackDirectPlaybackSource,
  soqaroApi
} from "./soqaro-api";

describe("soqaro-api helpers", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("extracts a string message from a json error payload", () => {
    expect(
      extractApiErrorMessage('{"statusCode":500,"message":"Internal server error"}')
    ).toBe("Internal server error");
  });

  it("extracts an array message from a json error payload", () => {
    expect(
      extractApiErrorMessage(
        '{"statusCode":400,"message":["title should not be empty","trackIds must be an array"]}'
      )
    ).toBe("title should not be empty, trackIds must be an array");
  });

  it("falls back to plain text for non-json payloads", () => {
    expect(extractApiErrorMessage("Playback state version conflict.")).toBe(
      "Playback state version conflict."
    );
  });

  it("checks whether a track has a playable upstream source reference", () => {
    expect(
      hasPlayableTrackSource({
        sourceType: "netease",
        sourceRef: { provider: "netease", trackId: "186016" }
      })
    ).toBe(true);
    expect(
      hasPlayableTrackSource({
        sourceType: "alist",
        sourceRef: { provider: "alist", trackId: "https://alist.example.com/music/song.flac" }
      })
    ).toBe(true);
    expect(
      hasPlayableTrackSource({
        sourceType: "alist",
        sourceRef: { provider: "alist", trackId: "invalid-relative-path" }
      })
    ).toBe(false);
    expect(hasPlayableTrackSource(null)).toBe(false);
  });

  it("resolves direct upstream CDN URLs for NetEase, QQ Music, and Alist, and keeps proxy for Bilibili", async () => {
    const neteaseSpy = vi.spyOn(soqaroApi, "resolveNeteaseAudio").mockResolvedValue({
      provider: "netease",
      providerTrackId: "186016",
      url: "https://m701.music.126.net/direct/186016.mp3",
      mimeType: "audio/mpeg",
      fileType: "mp3"
    });
    const qqSpy = vi.spyOn(soqaroApi, "resolveQqMusicAudio").mockResolvedValue({
      provider: "qqmusic",
      providerTrackId: "0039MnYb0qxYhV",
      url: "https://isure.stream.qqmusic.qq.com/direct/song.flac",
      mimeType: "audio/flac",
      fileType: "flac"
    });

    const neteaseSource = await resolveTrackDirectPlaybackSource(
      { sourceType: "netease", sourceRef: { provider: "netease", trackId: "186016" } },
      "exhigh"
    );
    expect(neteaseSpy).toHaveBeenCalledWith("186016", "exhigh", undefined);
    expect(neteaseSource).toEqual({
      url: "https://m701.music.126.net/direct/186016.mp3",
      useCredentials: false,
      mimeType: "audio/mpeg"
    });

    const qqSource = await resolveTrackDirectPlaybackSource(
      { sourceType: "qqmusic", sourceRef: { provider: "qqmusic", trackId: "0039MnYb0qxYhV" } },
      "lossless"
    );
    expect(qqSpy).toHaveBeenCalledWith("0039MnYb0qxYhV", "lossless", undefined);
    expect(qqSource).toEqual({
      url: "https://isure.stream.qqmusic.qq.com/direct/song.flac",
      useCredentials: false,
      mimeType: "audio/flac"
    });

    const alistSource = await resolveTrackDirectPlaybackSource({
      sourceType: "alist",
      sourceRef: { provider: "alist", trackId: "https://alist.example.com/music/song.flac" }
    });
    expect(alistSource).toEqual({
      url: "https://alist.example.com/music/song.flac",
      useCredentials: false
    });

    const bilibiliSource = await resolveTrackDirectPlaybackSource(
      {
        sourceType: "bilibili",
        sourceRef: { provider: "bilibili", trackId: "BV1xx411c7mD:12345" }
      },
      "high"
    );
    expect(bilibiliSource?.useCredentials).toBe(true);
    expect(bilibiliSource?.url).toContain(
      "/v1/providers/bilibili/tracks/BV1xx411c7mD%3A12345/audio?quality=high"
    );
    expect(parseBilibiliTrackRef("BV1xx411c7mD:12345")).toEqual({
      bvid: "BV1xx411c7mD",
      cid: 12345
    });
    expect(parseBilibiliTrackRef("BV1xx411c7mD")).toEqual({
      bvid: "BV1xx411c7mD"
    });
  });

  it("uses Tauri desktop loopback Bilibili proxy when running in Tauri runtime", async () => {
    const invoke = vi.fn().mockResolvedValue({
      streamUrl: "http://127.0.0.1:45678/bilibili/stream/token123",
      audioId: 30280,
      mimeType: "audio/mp4",
      muxedPreview: false,
      cid: 12345
    });
    const globalWithWindow = globalThis as unknown as {
      window?: Record<string, unknown>;
    };
    const previousWindow = globalWithWindow.window;
    globalWithWindow.window = {
      __TAURI__: { core: { invoke } }
    };

    try {
      const source = await resolveTrackDirectPlaybackSource(
        {
          sourceType: "bilibili",
          sourceRef: { provider: "bilibili", trackId: "BV1xx411c7mD:12345" }
        },
        "exhigh"
      );
      expect(invoke).toHaveBeenCalledWith("prepare_bilibili_audio", {
        bvid: "BV1xx411c7mD",
        cid: 12345,
        quality: "exhigh"
      });
      expect(source).toEqual({
        url: "http://127.0.0.1:45678/bilibili/stream/token123",
        useCredentials: false,
        mimeType: "audio/mp4"
      });
    } finally {
      if (previousWindow === undefined) {
        delete globalWithWindow.window;
      } else {
        globalWithWindow.window = previousWindow;
      }
    }
  });

  it("configures or clears crossOrigin on the audio element based on useCredentials", () => {
    const removeAttribute = vi.fn();
    const audio = {
      crossOrigin: "use-credentials" as string | null,
      src: "",
      removeAttribute
    } as unknown as HTMLAudioElement;

    applyAudioSource(audio, {
      url: "https://m701.music.126.net/direct/186016.mp3",
      useCredentials: false
    });
    expect(removeAttribute).toHaveBeenCalledWith("crossorigin");
    expect(audio.crossOrigin).toBeNull();
    expect(audio.src).toBe("https://m701.music.126.net/direct/186016.mp3");

    applyAudioSource(audio, {
      url: "http://localhost:3001/v1/providers/bilibili/tracks/BV1xx411c7mD/audio",
      useCredentials: true
    });
    expect(audio.crossOrigin).toBe("use-credentials");
    expect(audio.src).toBe("http://localhost:3001/v1/providers/bilibili/tracks/BV1xx411c7mD/audio");
  });
});
