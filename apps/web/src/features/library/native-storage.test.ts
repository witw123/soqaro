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

  it("reuses size and modified metadata from list responses without extra stat IPC calls", async () => {
    const invoke = vi.fn(async (_cmd: string, args: { request: { op: string; path: string } }) => {
      const { op, path } = args.request;
      if (op === "root") return { path: String.raw`\\?\E:\Soqaro` };
      if (op === "directory") return {};
      if (op === "list" && path === ".soqaro") {
        return {
          entries: [{ name: "cache", kind: "directory", size: 0, modified: 100 }]
        };
      }
      if (op === "list" && path === ".soqaro/cache") {
        return {
          entries: [
            { name: "netease_1_exhigh.mp3", kind: "file", size: 4_194_304, modified: 1_700_000_123 }
          ]
        };
      }
      throw new Error(`Unexpected IPC op=${op} path=${path}`);
    });
    vi.stubGlobal("window", {
      __TAURI_INTERNALS__: {},
      __TAURI__: { core: { invoke } }
    });

    const { handle } = await getNativeStorageDirectory();
    const repoDir = await handle.getDirectoryHandle(".soqaro");
    const cacheDir = await repoDir.getDirectoryHandle("cache");
    const files = [];
    for await (const entry of cacheDir.values!()) {
      if (entry.kind === "file") {
        files.push(await entry.getMetadata!());
      }
    }

    expect(files).toEqual([{ size: 4_194_304, lastModified: 1_700_000_123 }]);
    expect(invoke.mock.calls.some((call) => call[1].request.op === "stat")).toBe(false);
  });
});
