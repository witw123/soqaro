import { capacitorPlugin, isCapacitorRuntime, isTauriRuntime } from "@/lib/desktop/tauri";
import type {
  RepositoryDirectoryHandle,
  RepositoryFileHandle,
  RepositoryFileMetadata
} from "./directory-handle";

type Entry = { name: string; kind: "file" | "directory"; size: number; modified: number };
type StorageReply = {
  path?: string;
  entry?: Entry;
  entries?: Entry[];
  data?: string;
};

const chunkSize = 256 * 1024;

function yieldToMainThread(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function decodeBase64Chunk(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const length = binary.length;
  const bytes = new Uint8Array(new ArrayBuffer(length));
  for (let index = 0; index < length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function encodeBase64Chunk(bytes: Uint8Array): string {
  const parts: string[] = [];
  for (let index = 0; index < bytes.length; index += 8192) {
    parts.push(String.fromCharCode(...bytes.subarray(index, index + 8192)));
  }
  return btoa(parts.join(""));
}

export function hasNativeStorage(): boolean {
  return isTauriRuntime() || isCapacitorRuntime();
}

async function storage(
  op: string,
  path = "",
  extra: Record<string, unknown> = {}
): Promise<StorageReply> {
  const request = { op, path, ...extra };
  try {
    if (isTauriRuntime()) {
      const win = window as unknown as {
        __TAURI__?: {
          core?: { invoke?: (command: string, args?: unknown) => Promise<StorageReply> };
          invoke?: (command: string, args?: unknown) => Promise<StorageReply>;
        };
        __TAURI_INTERNALS__?: {
          invoke?: (command: string, args?: unknown) => Promise<StorageReply>;
        };
      };
      const invoke =
        win.__TAURI__?.core?.invoke ??
        win.__TAURI__?.invoke ??
        win.__TAURI_INTERNALS__?.invoke;
      if (!invoke) throw new Error("桌面存储接口不可用，请更新客户端。");
      return await invoke("local_storage", { request });
    }
    const plugin = capacitorPlugin("LocalStorage");
    if (!plugin?.execute) throw new Error("原生存储接口不可用，请更新客户端。");
    return (await plugin.execute(request)) as StorageReply;
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    if (message === "Directory not found" || message === "File not found") {
      throw new DOMException(message, "NotFoundError");
    }
    throw cause instanceof Error ? cause : new Error(message);
  }
}

function childPath(parent: string, name: string): string {
  if (!name || /[/\\:\0]/.test(name) || name === "." || name === "..") {
    throw new Error("无效的仓库文件名。");
  }
  return parent ? `${parent}/${name}` : name;
}

class NativeFile implements RepositoryFileHandle {
  readonly kind = "file" as const;

  constructor(
    readonly name: string,
    private readonly path: string,
    private readonly knownSize?: number,
    private readonly knownModified?: number
  ) {}

  async getMetadata(): Promise<RepositoryFileMetadata> {
    if (typeof this.knownSize === "number" && typeof this.knownModified === "number") {
      return {
        size: this.knownSize,
        lastModified: this.knownModified
      };
    }
    const entry = (await storage("stat", this.path)).entry!;
    return {
      size: entry.size,
      lastModified: entry.modified
    };
  }

  async getSize(): Promise<number> {
    if (typeof this.knownSize === "number") {
      return this.knownSize;
    }
    return (await storage("stat", this.path)).entry!.size;
  }

  async getFile(): Promise<File> {
    const entry = (await storage("stat", this.path)).entry!;
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    let chunkIndex = 0;
    for (let offset = 0; offset < entry.size; offset += chunkSize) {
      const { data } = await storage("read", this.path, { offset, length: chunkSize });
      chunks.push(decodeBase64Chunk(data!));
      chunkIndex += 1;
      if (chunkIndex % 2 === 0) {
        await yieldToMainThread();
      }
    }
    return new File(chunks, this.name, { lastModified: entry.modified });
  }

  async createWritable() {
    const temporary = `${this.path}.writing-${crypto.randomUUID()}`;
    await storage("file", temporary, { create: true });
    return {
      write: async (data: Blob | string) => {
        const blob = typeof data === "string" ? new Blob([data]) : data;
        let chunkIndex = 0;
        for (let offset = 0; offset < blob.size; offset += chunkSize) {
          const bytes = new Uint8Array(
            await blob.slice(offset, offset + chunkSize).arrayBuffer()
          );
          await storage("write", temporary, { offset, data: encodeBase64Chunk(bytes) });
          chunkIndex += 1;
          if (chunkIndex % 2 === 0) {
            await yieldToMainThread();
          }
        }
      },
      close: async () => {
        await storage("commit", temporary, { target: this.path });
      },
      abort: async () => {
        await storage("remove", temporary);
      }
    };
  }
}

class NativeDirectory implements RepositoryDirectoryHandle {
  readonly kind = "directory" as const;

  constructor(
    readonly name: string,
    private readonly path: string
  ) {}

  async queryPermission(): Promise<PermissionState> {
    return "granted";
  }

  async requestPermission(): Promise<PermissionState> {
    return "granted";
  }

  async getDirectoryHandle(name: string, options?: { create?: boolean }) {
    const path = childPath(this.path, name);
    await storage("directory", path, { create: options?.create ?? false });
    return new NativeDirectory(name, path);
  }

  async getFileHandle(name: string, options?: { create?: boolean }) {
    const path = childPath(this.path, name);
    await storage("file", path, { create: options?.create ?? false });
    return new NativeFile(name, path);
  }

  async removeEntry(name: string, options?: { recursive?: boolean }) {
    await storage("remove", childPath(this.path, name), {
      recursive: options?.recursive ?? false
    });
  }

  async *values() {
    // At root level only expose the owned `.soqaro` directory so installation binaries are never scanned.
    if (!this.path) {
      try {
        await storage("directory", ".soqaro", { create: false });
        yield new NativeDirectory(".soqaro", ".soqaro");
      } catch {
        // .soqaro not created yet
      }
      return;
    }
    const entries = (await storage("list", this.path)).entries ?? [];
    for (const entry of entries) {
      const path = childPath(this.path, entry.name);
      yield entry.kind === "directory"
        ? new NativeDirectory(entry.name, path)
        : new NativeFile(entry.name, path, entry.size, entry.modified);
    }
  }
}

const verbatimPathPrefix = "\\\\?\\";
const verbatimUncPathPrefix = "\\\\?\\UNC\\";

/**
 * Windows `canonicalize()` returns verbatim long-path strings (`\\?\E:\...`).
 * Strip that Win32 prefix for display while keeping native storage calls on
 * relative `.soqaro/...` paths.
 */
export function formatNativeStorageRootName(path: string): string {
  const trimmed = path.trim();
  if (trimmed.startsWith(verbatimUncPathPrefix)) {
    return `\\\\${trimmed.slice(verbatimUncPathPrefix.length)}`;
  }
  if (trimmed.startsWith(verbatimPathPrefix)) {
    return trimmed.slice(verbatimPathPrefix.length);
  }
  return trimmed;
}

export async function getNativeStorageDirectory(): Promise<{
  name: string;
  handle: RepositoryDirectoryHandle;
}> {
  const { path } = await storage("root");
  if (!path?.trim()) {
    throw new Error("无法确定应用存储根目录。");
  }
  const rootName = formatNativeStorageRootName(path);
  return {
    name: rootName,
    handle: new NativeDirectory(rootName, "")
  };
}
