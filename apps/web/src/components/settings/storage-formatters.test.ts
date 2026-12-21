import { describe, expect, it } from "vitest";
import {
  formatStorageBytes,
  formatStoragePercent,
  formatStorageTimestamp,
  getStorageProviderLabel,
  getStorageQualityLabel,
  resolveCacheDirectoryPath
} from "./storage-formatters";

describe("storage-formatters", () => {
  it("formats byte values cleanly across B, KB, MB and GB", () => {
    expect(formatStorageBytes(0)).toBe("0 B");
    expect(formatStorageBytes(512)).toBe("512 B");
    expect(formatStorageBytes(1536)).toBe("1.5 KB");
    expect(formatStorageBytes(12.5 * 1024 ** 2)).toBe("12.5 MB");
    expect(formatStorageBytes(2.25 * 1024 ** 3)).toBe("2.25 GB");
  });

  it("formats storage percentages including small non-zero shares", () => {
    expect(formatStoragePercent(0, 100)).toBe("0%");
    expect(formatStoragePercent(1, 1000)).toBe("<1%");
    expect(formatStoragePercent(50, 100)).toBe("50%");
    expect(formatStoragePercent(999, 1000)).toBe("99%");
    expect(formatStoragePercent(1000, 1000)).toBe("100%");
  });

  it("resolves cache paths preserving Windows or POSIX path separators", () => {
    expect(resolveCacheDirectoryPath(null)).toBe(".soqaro/cache/audio");
    expect(resolveCacheDirectoryPath(String.raw`E:\game\Soqaro`)).toBe(
      String.raw`E:\game\Soqaro\.soqaro\cache\audio`
    );
    expect(resolveCacheDirectoryPath("/data/user/0/com.soqaro.app/files/")).toBe(
      "/data/user/0/com.soqaro.app/files/.soqaro/cache/audio"
    );
    expect(resolveCacheDirectoryPath("MyMusic")).toBe("MyMusic/.soqaro/cache/audio");
  });

  it("formats timestamps concisely relative to current date", () => {
    const now = new Date(2026, 11, 21, 14, 30, 0).getTime();
    const today = new Date(2026, 11, 21, 9, 5, 0).getTime();
    const yesterday = new Date(2026, 11, 20, 21, 45, 0).getTime();
    const earlierYear = new Date(2025, 4, 3, 12, 0, 0).getTime();

    expect(formatStorageTimestamp(0, now)).toBe("—");
    expect(formatStorageTimestamp(today, now)).toBe("今天 09:05");
    expect(formatStorageTimestamp(yesterday, now)).toBe("昨天 21:45");
    expect(formatStorageTimestamp(earlierYear, now)).toBe("2025-05-03");
  });

  it("maps provider and quality labels accurately", () => {
    expect(getStorageProviderLabel("netease")).toBe("网易云音乐");
    expect(getStorageProviderLabel("qqmusic")).toBe("QQ 音乐");
    expect(getStorageProviderLabel("bilibili")).toBe("哔哩哔哩");
    expect(getStorageProviderLabel("alist")).toBe("AList");
    expect(getStorageProviderLabel("other")).toBe("其他来源");

    expect(getStorageQualityLabel("hires")).toBe("Hi-Res");
    expect(getStorageQualityLabel("lossless")).toBe("无损");
    expect(getStorageQualityLabel("exhigh")).toBe("极高 320k");
    expect(getStorageQualityLabel("unknown")).toBe("未标记");
  });
});
