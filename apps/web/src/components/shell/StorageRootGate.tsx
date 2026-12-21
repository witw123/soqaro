"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { flushSync } from "react-dom";
import { Button } from "@/components/ui/button";
import { FolderIcon } from "@/components/icons/DiscoverIcons";
import {
  chooseLocalRootDirectory,
  initializeLocalRootStorage,
  localRootStorageChangedEvent,
  localRootStorageChangingEvent,
  requestLocalRootDirectoryPermission,
  supportsLocalRootDirectoryPicker
} from "@/features/library/local-root-storage";
import { hasNativeStorage } from "@/features/library/native-storage";
import { useActiveSession } from "@/features/session/use-session-identity";

export function StorageRootGate({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const activeSession = useActiveSession();
  // Only the signed-in app requires a writable storage root. Anonymous visitors
  // can browse the room directory freely; signing in brings up the gate until
  // disk root read/write access is confirmed, and signing out lowers it again.
  const required = Boolean(activeSession) && /^\/(app|rooms|room)(\/|$)/.test(pathname ?? "");
  const [ready, setReady] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const check = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      setReady(await initializeLocalRootStorage());
    } catch (cause) {
      setReady(false);
      setError(cause instanceof Error ? cause.message : "无法打开存储根目录。");
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    if (!required) {
      setReady(false);
      setError(null);
      return;
    }
    if (!ready && !switching) {
      void check();
    }
  }, [required, ready, switching, check]);

  useEffect(() => {
    // Release playback and page tasks before replacing the active storage root.
    const changing = () =>
      flushSync(() => {
        setSwitching(true);
        setReady(false);
        setBusy(true);
      });
    const changed = () => setSwitching(false);
    window.addEventListener(localRootStorageChangingEvent, changing);
    window.addEventListener(localRootStorageChangedEvent, changed);
    return () => {
      window.removeEventListener(localRootStorageChangingEvent, changing);
      window.removeEventListener(localRootStorageChangedEvent, changed);
    };
  }, []);

  if (!required || ready) return children;

  const native = hasNativeStorage();
  const pickerSupported = supportsLocalRootDirectoryPicker();

  const authorize = async () => {
    setBusy(true);
    setError(null);
    try {
      if (!(await requestLocalRootDirectoryPermission("readwrite"))) {
        await chooseLocalRootDirectory();
      }
      await check();
    } catch (cause) {
      if (!(cause instanceof DOMException && cause.name === "AbortError")) {
        setError(cause instanceof Error ? cause.message : "无法设置存储根目录。");
      }
      setBusy(false);
    }
  };

  return (
    <main className="mx-auto flex min-h-screen max-w-lg flex-col justify-center gap-4 px-6">
      <h1 className="text-xl font-semibold text-foreground">Soqaro</h1>
      <p className="text-sm text-foreground-muted" role="status">
        {busy ? "正在打开存储根目录…" : native ? "无法打开应用存储目录" : "尚未授权存储根目录"}
      </p>
      {error ? (
        <p className="break-words text-sm text-[var(--red-11)]" role="alert">
          {error}
        </p>
      ) : null}
      {!busy && native ? (
        <Button className="w-fit" onClick={() => void check()} size="sm" type="button" variant="outline">
          重试
        </Button>
      ) : null}
      {!busy && !native && pickerSupported ? (
        <Button className="w-fit gap-2" onClick={() => void authorize()} size="sm" type="button" variant="outline">
          <FolderIcon />
          选择或授权根目录
        </Button>
      ) : null}
      {!busy && !native && !pickerSupported ? (
        <p className="text-sm text-[var(--amber-11)]">
          当前浏览器不支持本地目录授权，请使用桌面版 Chrome、Edge 或 Soqaro 客户端。
        </p>
      ) : null}
    </main>
  );
}
