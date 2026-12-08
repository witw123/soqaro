import { describe, expect, it } from "vitest";
import {
  extractApiErrorMessage,
  resolveTrackAudioStreamUrl
} from "./soqaro-api";

describe("soqaro-api helpers", () => {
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

  it("resolves direct streaming proxy URLs for all upstream providers", () => {
    expect(
      resolveTrackAudioStreamUrl(
        { sourceType: "netease", sourceRef: { provider: "netease", trackId: "186016" } },
        "exhigh"
      )
    ).toContain("/v1/providers/netease/tracks/186016/audio?quality=exhigh");

    expect(
      resolveTrackAudioStreamUrl(
        { sourceType: "qqmusic", sourceRef: { provider: "qqmusic", trackId: "0039MnYb0qxYhV" } },
        "lossless"
      )
    ).toContain("/v1/providers/qqmusic/tracks/0039MnYb0qxYhV/audio?quality=lossless");

    expect(
      resolveTrackAudioStreamUrl({
        sourceType: "bilibili",
        sourceRef: { provider: "bilibili", trackId: "BV1xx411c7mD:12345" }
      })
    ).toContain("/v1/providers/bilibili/tracks/BV1xx411c7mD%3A12345/audio");

    expect(
      resolveTrackAudioStreamUrl({
        sourceType: "alist",
        sourceRef: { provider: "alist", trackId: "https://alist.example.com/music/song.flac" }
      })
    ).toContain("/v1/storage/alist/stream?url=https%3A%2F%2Falist.example.com%2Fmusic%2Fsong.flac");
  });
});
