import { afterEach, describe, expect, it, vi } from "vitest";
import { formatNativeStorageRootName, getNativeStorageDirectory } from "./native-storage";

describe("native-storage root formatting", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("strips Windows verbatim prefix and normalizes UNC roots for display", () => {
    expect(formatNativeStorageRootName(String.raw`\\?\E:\game\Soqaro`)).toBe(
      String.raw`E:\game\Soqaro`
    );
    expect(formatNativeStorageRootName(String.raw`\\?\UNC\server\share\Soqaro`)).toBe(
      String.raw`\\server\share\Soqaro`
    );
    expect(formatNativeStorageRootName("/data/user/0/com.soqaro.app/files")).toBe(
      "/data/user/0/com.soqaro.app/files"
    );
  });

  it("reports formatted root path from Tauri local_storage command", async () => {
    const invoke = vi.fn(async () => ({ path: String.raw`\\?\C:\Users\demo\Soqaro` }));
    vi.stubGlobal("window", {
      __TAURI_INTERNALS__: {},
      __TAURI__: { core: { invoke } }
    });

    await expect(getNativeStorageDirectory()).resolves.toMatchObject({
      name: String.raw`C:\Users\demo\Soqaro`
    });
  });

  it("throws when native root path is empty", async () => {
    const invoke = vi.fn(async () => ({ path: "   " }));
    vi.stubGlobal("window", {
      __TAURI_INTERNALS__: {},
      __TAURI__: { core: { invoke } }
    });

    await expect(getNativeStorageDirectory()).rejects.toThrow("无法确定应用存储根目录");
  });
});
