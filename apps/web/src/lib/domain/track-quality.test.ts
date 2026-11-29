import { describe, expect, it } from "vitest";
import {
  canAdjustAudioQualityForTrack,
  resolveTrackQualityDisplay
} from "./track-quality";

describe("track-quality", () => {
  it("only allows audio quality adjustment for NetEase, QQ Music, or idle player", () => {
    expect(canAdjustAudioQualityForTrack(null)).toBe(true);
    expect(canAdjustAudioQualityForTrack({ sourceType: "netease", sourceRef: { provider: "netease", trackId: "123" } })).toBe(true);
    expect(canAdjustAudioQualityForTrack({ sourceType: "qqmusic", sourceRef: { provider: "qqmusic", trackId: "abc" } })).toBe(true);
    expect(canAdjustAudioQualityForTrack({ sourceType: "bilibili", sourceRef: { provider: "bilibili", trackId: "BV1" } })).toBe(false);
    expect(canAdjustAudioQualityForTrack({ sourceType: "local_upload" })).toBe(false);
    expect(canAdjustAudioQualityForTrack({ sourceType: "alist", sourceRef: { provider: "alist", trackId: "/a.flac" } })).toBe(false);
  });

  it("formats lossless, Hi-Res, bitrate, and fallback size-derived track quality labels", () => {
    expect(resolveTrackQualityDisplay({ mimeType: "audio/flac", bitrate: 1_800_000 })).toEqual({
      label: "Hi-Res",
      tier: "hires"
    });
    expect(resolveTrackQualityDisplay({ codec: "FLAC", bitrate: 950_000 })).toEqual({
      label: "无损",
      tier: "lossless"
    });
    expect(resolveTrackQualityDisplay({ bitrate: 320_000, mimeType: "audio/mpeg" })).toEqual({
      label: "320k",
      tier: "standard"
    });
    expect(resolveTrackQualityDisplay({ bitrate: 192_000, mimeType: "audio/mpeg" })).toEqual({
      label: "192k",
      tier: "standard"
    });
    expect(resolveTrackQualityDisplay({ bitrate: 128_000, mimeType: "audio/mpeg" })).toEqual({
      label: "128k",
      tier: "standard"
    });
    expect(resolveTrackQualityDisplay({ quality: "lossless" })).toEqual({
      label: "无损",
      tier: "lossless"
    });
    expect(resolveTrackQualityDisplay({ quality: "exhigh" })).toEqual({
      label: "320k",
      tier: "standard"
    });
    expect(
      resolveTrackQualityDisplay({
        mimeType: "audio/mpeg",
        bitrate: null,
        sizeBytes: 9_600_000,
        durationMs: 240_000
      })
    ).toEqual({
      label: "320k",
      tier: "standard"
    });
  });
});
