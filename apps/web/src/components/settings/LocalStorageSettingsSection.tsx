"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, Copy, FolderOpen, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  chooseLocalRootDirectory,
  clearLocalRootAudioCache,
  clearLocalRootAudioCacheByProvider,
  clearLocalRootResidue,
  deleteCachedAudioFile,
  getLocalRootStorageState,
  getLocalRootStorageStats,
  localRootStorageChangedEvent,
  MAX_CACHED_AUDIO_BYTES,
  requestLocalRootDirectoryPermission,
  scanLocalRootTracks,
  type CachedAudioFileEntry,
  type LocalRootStorageState,
  type LocalRootStorageStats
} from "@/features/library/local-root-storage";
import {
  inspectClientRuntimeStorage,
  type ClientRuntimeStorageStats
} from "@/features/library/client-storage-stats";
import { clearClientUpdateCaches } from "@/features/update/update-cache-cleanup";
import { useWorkspacePageActive } from "@/features/workspace/page-activity";
import { isCapacitorRuntime, isTauriRuntime } from "@/lib/desktop/tauri";
import {
  CacheFilesDisclosure,
  LocalAudioFilesDisclosure,
  RuntimeStorageSection,
  StorageBreakdownList,
  StorageProportionBar,
  type ProportionSegment
} from "./StorageBreakdownPanels";
import {
  formatStorageBytes,
  formatStorageClock,
  formatStorageTimestamp,
  getStorageProviderLabel,
  getStorageProviderTone,
  getStorageQualityLabel,
  resolveCacheDirectoryPath
} from "./storage-formatters";

type ConfirmModalState =
  | { kind: "clean-cache" }
  | { kind: "clean-provider"; provider: string; fileCount: number; bytes: number }
  | { kind: "delete-file"; file: CachedAudioFileEntry }
  | { kind: "clean-residue"; fileCount: number; bytes: number }
  | { kind: "clean-runtime" }
  | null;

type PendingAction =
  | "refresh"
  | "choose"
  | "scan"
  | "authorize"
  | "clean-cache"
  | "clean-provider"
  | "delete-file"
  | "clean-residue"
  | "clean-runtime"
  | null;

function getStorageModeLabel(state: LocalRootStorageState | null): string {
  if (isTauriRuntime()) return "桌面客户端固定根目录";
  if (isCapacitorRuntime()) return "移动客户端固定根目录";
  if (state?.fixedRoot) return "应用固定根目录";
  return "本地授权目录（File System Access）";
}

function getPermissionStatusMeta(state: LocalRootStorageState | null): {
  label: string;
  toneClass: string;
} {
  if (!state) {
    return {
      label: "读取中",
      toneClass: "border-[var(--slate-6)] bg-[var(--slate-3)] text-[var(--slate-11)]"
    };
  }
  if (state.directoryName && state.permission === "granted") {
    return {
      label: "可读写",
      toneClass: "border-[var(--green-6)] bg-[var(--green-3)] text-[var(--green-11)]"
    };
  }
  if (state.directoryName && state.permission !== "granted") {
    return {
      label: "待重新授权",
      toneClass: "border-[var(--amber-6)] bg-[var(--amber-3)] text-[var(--amber-11)]"
    };
  }
  if (!state.supported && !state.fixedRoot) {
    return {
      label: "当前浏览器不支持",
      toneClass: "border-[var(--amber-6)] bg-[var(--amber-3)] text-[var(--amber-11)]"
    };
  }
  return {
    label: "未选择目录",
    toneClass: "border-[var(--slate-6)] bg-[var(--slate-3)] text-[var(--slate-11)]"
  };
}

export function LocalStorageManagementCard() {
  const pageActive = useWorkspacePageActive();
  const [loaded, setLoaded] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [state, setState] = useState<LocalRootStorageState | null>(null);
  const [diskStats, setDiskStats] = useState<LocalRootStorageStats | null>(null);
  const [runtimeStats, setRuntimeStats] = useState<ClientRuntimeStorageStats | null>(null);
  const [pendingAction, setPendingAction] = useState<PendingAction>(null);
  const [deletingFileName, setDeletingFileName] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [confirmState, setConfirmState] = useState<ConfirmModalState>(null);
  const [copiedKey, setCopiedKey] = useState<"root" | "cache" | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = pendingAction !== null;

  const refresh = useCallback(async (signal?: AbortSignal) => {
    setLoadFailed(false);
    const nextState = await getLocalRootStorageState();
    if (signal?.aborted) return;
    setState(nextState);

    const [nextDiskStats, nextRuntimeStats] = await Promise.all([
      getLocalRootStorageStats(signal),
      inspectClientRuntimeStorage(signal)
    ]);
    if (signal?.aborted) return;

    setDiskStats(nextDiskStats);
    setRuntimeStats(nextRuntimeStats);
    setLoaded(true);
  }, []);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!pageActive) return;
    const controller = new AbortController();
    void refresh(controller.signal).catch(() => {
      if (!controller.signal.aborted) {
        setLoadFailed(true);
        setMessage("无法读取本地目录状态。");
      }
    });
    const handleChanged = () => {
      void refresh();
    };
    window.addEventListener(localRootStorageChangedEvent, handleChanged);
    return () => {
      controller.abort();
      window.removeEventListener(localRootStorageChangedEvent, handleChanged);
    };
  }, [refresh, pageActive]);

  const handleManualRefresh = async () => {
    if (pending) return;
    setPendingAction("refresh");
    setMessage(null);
    try {
      await refresh();
      setMessage("存储统计已更新。");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "刷新存储统计失败。");
    } finally {
      setPendingAction(null);
    }
  };

  const handleCopyPath = async (kind: "root" | "cache", text: string) => {
    if (!text || typeof navigator === "undefined" || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(kind);
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = setTimeout(() => setCopiedKey(null), 2000);
    } catch {
      setMessage("复制路径失败。");
    }
  };

  const choose = async () => {
    if (pending) return;
    setPendingAction("choose");
    setMessage(null);
    try {
      const name = await chooseLocalRootDirectory();
      await refresh();
      setMessage(`已切换到本地根目录：${name}`);
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) {
        setMessage(error instanceof Error ? error.message : "选择本地目录失败，请重试。");
      }
    } finally {
      setPendingAction(null);
    }
  };

  const scan = async () => {
    if (pending) return;
    setPendingAction("scan");
    setMessage(null);
    try {
      const tracks = await scanLocalRootTracks();
      await refresh();
      setMessage(`目录检查完成，共发现 ${tracks.length} 首本地歌曲。`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "检查目录失败。");
    } finally {
      setPendingAction(null);
    }
  };

  const authorize = async () => {
    if (pending) return;
    setPendingAction("authorize");
    setMessage(null);
    try {
      if (!(await requestLocalRootDirectoryPermission("readwrite"))) {
        throw new Error("目录授权未完成。");
      }
      await refresh();
      setMessage("本地目录读写权限已恢复。");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "目录授权失败。");
    } finally {
      setPendingAction(null);
    }
  };

  const executeConfirmAction = async () => {
    const target = confirmState;
    if (!target) return;
    setConfirmState(null);
    setMessage(null);

    if (target.kind === "clean-cache") {
      setPendingAction("clean-cache");
      try {
        const result = await clearLocalRootAudioCache();
        await refresh();
        setMessage(
          result.failedEntryCount > 0
            ? `已清理 ${result.deletedEntryCount} 项缓存，${result.failedEntryCount} 项因权限未能清理。`
            : result.deletedEntryCount > 0
              ? `已清理 ${result.deletedEntryCount} 项缓存文件。`
              : "没有发现缓存音频。"
        );
      } catch (error) {
        setMessage(error instanceof Error ? error.message : "清理缓存失败，请重试。");
      } finally {
        setPendingAction(null);
      }
      return;
    }

    if (target.kind === "clean-provider") {
      setPendingAction("clean-provider");
      try {
        const result = await clearLocalRootAudioCacheByProvider(target.provider);
        await refresh();
        const providerLabel = getStorageProviderLabel(target.provider);
        setMessage(
          result.failedEntryCount > 0
            ? `已清理 ${providerLabel} ${result.deletedEntryCount} 项缓存，${result.failedEntryCount} 项未能清理。`
            : `已清理 ${providerLabel} ${result.deletedEntryCount} 项缓存音频。`
        );
      } catch (error) {
        setMessage(error instanceof Error ? error.message : "按平台清理缓存失败。");
      } finally {
        setPendingAction(null);
      }
      return;
    }

    if (target.kind === "delete-file") {
      setPendingAction("delete-file");
      setDeletingFileName(target.file.fileName);
      try {
        await deleteCachedAudioFile(target.file.fileName);
        await refresh();
        setMessage(`已删除缓存文件 ${target.file.fileName}。`);
      } catch (error) {
        setMessage(error instanceof Error ? error.message : "删除缓存文件失败。");
      } finally {
        setDeletingFileName(null);
        setPendingAction(null);
      }
      return;
    }

    if (target.kind === "clean-residue") {
      setPendingAction("clean-residue");
      try {
        const result = await clearLocalRootResidue();
        await refresh();
        setMessage(
          result.deletedEntryCount > 0
            ? `已清理 ${result.deletedEntryCount} 项临时或残留文件。`
            : "没有需要清理的残留文件。"
        );
      } catch (error) {
        setMessage(error instanceof Error ? error.message : "清理残留文件失败。");
      } finally {
        setPendingAction(null);
      }
      return;
    }

    if (target.kind === "clean-runtime") {
      setPendingAction("clean-runtime");
      try {
        await clearClientUpdateCaches({ clearLocalDiskCache: false });
        await refresh();
        setMessage("已清理网页离线缓存与临时运行状态。");
      } catch (error) {
        setMessage(error instanceof Error ? error.message : "清理运行缓存失败。");
      } finally {
        setPendingAction(null);
      }
    }
  };

  const showLocalBucket = !state?.fixedRoot;
  const cacheStats = diskStats?.cache;
  const localStats = diskStats?.local;
  const residueStats = diskStats?.residue;
  const cacheBytes = cacheStats?.bytes ?? 0;
  const cacheCount = cacheStats?.fileCount ?? 0;
  const localBytes = showLocalBucket ? (localStats?.bytes ?? 0) : 0;
  const localCount = showLocalBucket ? (localStats?.fileCount ?? 0) : 0;
  const residueBytes = residueStats?.bytes ?? 0;
  const residueCount = residueStats?.fileCount ?? 0;
  const runtimeBytes = runtimeStats?.totalBytes ?? 0;
  const grandTotalBytes = cacheBytes + localBytes + residueBytes + runtimeBytes;
  const diskFileCount = cacheCount + localCount + residueCount;

  const proportionSegments = useMemo<ProportionSegment[]>(() => {
    const items: ProportionSegment[] = [
      {
        id: "cache",
        label: "播放缓存",
        bytes: cacheBytes,
        countLabel: `${cacheCount} 首`,
        colorVar: "var(--blue-9)"
      }
    ];
    if (showLocalBucket) {
      items.push({
        id: "local",
        label: "根目录音频",
        bytes: localBytes,
        countLabel: `${localCount} 首`,
        colorVar: "var(--green-9)"
      });
    }
    if (residueBytes > 0 || residueCount > 0) {
      items.push({
        id: "residue",
        label: "临时残留",
        bytes: residueBytes,
        countLabel: `${residueCount} 项`,
        colorVar: "var(--amber-9)"
      });
    }
    items.push({
      id: "runtime",
      label: "应用数据",
      bytes: runtimeBytes,
      countLabel: `${runtimeStats?.localStorage.keyCount ?? 0} 项`,
      colorVar: "var(--slate-9)"
    });
    return items;
  }, [
    cacheBytes,
    cacheCount,
    localBytes,
    localCount,
    residueBytes,
    residueCount,
    runtimeBytes,
    runtimeStats?.localStorage.keyCount,
    showLocalBucket
  ]);

  const permissionMeta = getPermissionStatusMeta(state);
  const cachePathDisplay = resolveCacheDirectoryPath(state?.directoryName ?? null);
  const canWriteCache = state?.permission === "granted";
  const averageCacheBytes = cacheCount > 0 ? Math.round(cacheBytes / cacheCount) : 0;

  const confirmDialogConfig = useMemo(() => {
    if (!confirmState) return null;
    switch (confirmState.kind) {
      case "clean-cache":
        return {
          title: "清理全部播放缓存",
          description: `将删除 ${cacheCount} 个缓存音频文件（共 ${formatStorageBytes(cacheBytes + residueBytes)}）。根目录原有音频和云端歌单不会被删除。`,
          confirmLabel: "清理"
        };
      case "clean-provider":
        return {
          title: `清理${getStorageProviderLabel(confirmState.provider)}缓存`,
          description: `将删除该平台 ${confirmState.fileCount} 个缓存文件（共 ${formatStorageBytes(confirmState.bytes)}），不影响其他平台缓存。`,
          confirmLabel: "清理"
        };
      case "delete-file":
        return {
          title: "删除单个缓存文件",
          description: `将从本地缓存目录删除 ${confirmState.file.fileName}（${formatStorageBytes(confirmState.file.bytes)}）。下次播放时将重新获取。`,
          confirmLabel: "删除"
        };
      case "clean-residue":
        return {
          title: "清理临时残留文件",
          description: `将清理 .soqaro 目录内 ${confirmState.fileCount} 个未完成写入或非缓存残留文件（共 ${formatStorageBytes(confirmState.bytes)}），保留有效音频缓存。`,
          confirmLabel: "清理"
        };
      case "clean-runtime":
        return {
          title: "清理应用运行缓存",
          description:
            "将清理网页 Cache Storage、临时房间状态及过期数据库，保留账号登录、界面设置、AList 配置和本地目录授权。",
          confirmLabel: "清理"
        };
    }
  }, [cacheBytes, cacheCount, confirmState, residueBytes]);

  return (
    <div className="space-y-4" data-testid="local-storage-card">
      {/* 1. 总览与存储位置 */}
      <section className="rounded-xl border-[0.5px] border-[var(--slate-6)] bg-surface/40 p-4 sm:p-5 space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold text-[var(--slate-12)]">存储空间</h3>
            <span
              className={`inline-flex items-center rounded-md border-[0.5px] px-2 py-0.5 text-xs font-medium ${permissionMeta.toneClass}`}
            >
              {permissionMeta.label}
            </span>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2 sm:justify-end">
            <Button
              disabled={pending}
              onClick={() => void handleManualRefresh()}
              size="sm"
              type="button"
              variant="outline"
            >
              <RefreshCw
                aria-hidden="true"
                className={`mr-1.5 h-3.5 w-3.5 ${pendingAction === "refresh" ? "animate-spin" : ""}`}
              />
              刷新
            </Button>
            {state?.directoryName && state.permission !== "granted" && !state.fixedRoot ? (
              <Button
                disabled={pending}
                onClick={() => void authorize()}
                size="sm"
                type="button"
                variant="outline"
              >
                重新授权
              </Button>
            ) : null}
            {state?.directoryName && state.permission === "granted" && !state.fixedRoot ? (
              <Button
                disabled={pending}
                onClick={() => void scan()}
                size="sm"
                type="button"
                variant="outline"
              >
                {pendingAction === "scan" ? "检查中…" : "检查目录"}
              </Button>
            ) : null}
            {state?.supported ? (
              <Button
                data-testid="choose-local-folder-button"
                disabled={pending}
                onClick={() => void choose()}
                size="sm"
                type="button"
                variant="outline"
              >
                <FolderOpen aria-hidden="true" className="mr-1.5 h-3.5 w-3.5" />
                {pendingAction === "choose"
                  ? "选择中…"
                  : state.directoryName
                    ? "更改保存目录"
                    : "选择保存目录"}
              </Button>
            ) : null}
          </div>
        </div>

        {/* 总占用与构成条 */}
        <div className="space-y-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div className="flex items-baseline gap-2.5">
              <span className="text-base font-semibold tabular-nums text-[var(--slate-12)]">
                {loadFailed
                  ? "无法读取"
                  : loaded
                    ? formatStorageBytes(grandTotalBytes)
                    : "读取中…"}
              </span>
              {loaded && !loadFailed ? (
                <span className="text-xs tabular-nums text-[var(--slate-11)]">
                  本地磁盘 {diskFileCount} 个文件
                </span>
              ) : null}
            </div>
            {loaded && diskStats?.scannedAt ? (
              <span className="text-xs tabular-nums text-[var(--slate-10)]">
                统计于 {formatStorageClock(diskStats.scannedAt)}
              </span>
            ) : null}
          </div>

          <StorageProportionBar segments={proportionSegments} totalBytes={grandTotalBytes} />
        </div>

        {/* 目录与策略元数据 */}
        <dl className="grid grid-cols-1 gap-x-6 gap-y-3 border-t-[0.5px] border-[var(--slate-6)] pt-3.5 text-xs sm:grid-cols-2">
          <div>
            <dt className="text-[var(--slate-11)]">存储方式</dt>
            <dd className="mt-1 font-medium text-[var(--slate-12)]">
              {getStorageModeLabel(state)}
            </dd>
          </div>

          <div>
            <dt className="text-[var(--slate-11)]">单曲缓存上限</dt>
            <dd className="mt-1 font-medium tabular-nums text-[var(--slate-12)]">
              {formatStorageBytes(MAX_CACHED_AUDIO_BYTES)}
            </dd>
          </div>

          <div className="sm:col-span-2">
            <dt className="text-[var(--slate-11)]">
              {state?.fixedRoot ? "应用根目录" : "已选根目录"}
            </dt>
            <dd className="mt-1 flex items-center justify-between gap-2 rounded-md border-[0.5px] border-[var(--slate-6)] bg-[var(--slate-2)] px-2.5 py-1.5">
              <code className="min-w-0 break-all font-mono text-xs text-[var(--slate-12)]">
                {state?.directoryName ?? (state ? "尚未选择根目录" : "正在读取…")}
              </code>
              {state?.directoryName ? (
                <button
                  aria-label="复制根目录路径"
                  className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-[var(--slate-11)] transition-colors duration-[250ms] ease-out hover:bg-[var(--slate-4)] hover:text-[var(--slate-12)] cursor-pointer"
                  onClick={() => void handleCopyPath("root", state.directoryName!)}
                  type="button"
                >
                  {copiedKey === "root" ? (
                    <Check aria-hidden="true" className="h-3.5 w-3.5 text-[var(--green-11)]" />
                  ) : (
                    <Copy aria-hidden="true" className="h-3.5 w-3.5" />
                  )}
                </button>
              ) : null}
            </dd>
          </div>

          <div className="sm:col-span-2">
            <dt className="text-[var(--slate-11)]">音频缓存目录</dt>
            <dd className="mt-1 flex items-center justify-between gap-2 rounded-md border-[0.5px] border-[var(--slate-6)] bg-[var(--slate-2)] px-2.5 py-1.5">
              <code className="min-w-0 break-all font-mono text-xs text-[var(--slate-11)]">
                {cachePathDisplay}
              </code>
              <button
                aria-label="复制缓存目录路径"
                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-[var(--slate-11)] transition-colors duration-[250ms] ease-out hover:bg-[var(--slate-4)] hover:text-[var(--slate-12)] cursor-pointer"
                onClick={() => void handleCopyPath("cache", cachePathDisplay)}
                type="button"
              >
                {copiedKey === "cache" ? (
                  <Check aria-hidden="true" className="h-3.5 w-3.5 text-[var(--green-11)]" />
                ) : (
                  <Copy aria-hidden="true" className="h-3.5 w-3.5" />
                )}
              </button>
            </dd>
          </div>
        </dl>

        {state?.supported === false && !state.fixedRoot ? (
          <p className="text-xs text-[var(--amber-11)]">
            当前浏览器不支持选择本地文件夹，请使用 Chrome、Edge 或桌面客户端。
          </p>
        ) : null}
        {message ? (
          <p className="text-xs text-[var(--slate-11)]" role="status">
            {message}
          </p>
        ) : null}
      </section>

      {/* 2. 播放缓存详情 */}
      <section
        className="rounded-xl border-[0.5px] border-[var(--slate-6)] bg-surface/40 p-4 sm:p-5 space-y-4"
        data-testid="local-storage-cache"
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold text-[var(--slate-12)]">播放缓存</h3>
            <span className="text-xs text-[var(--slate-11)]">本地磁盘直链缓存</span>
          </div>
          <Button
            disabled={
              pending ||
              !loaded ||
              !canWriteCache ||
              (cacheCount === 0 && residueCount === 0)
            }
            onClick={() => setConfirmState({ kind: "clean-cache" })}
            size="sm"
            type="button"
            variant="outline"
          >
            {pendingAction === "clean-cache" ? "清理中…" : "清理全部缓存"}
          </Button>
        </div>

        <dl className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          <div className="rounded-lg border-[0.5px] border-[var(--slate-6)] bg-[var(--slate-2)] p-3">
            <dt className="text-xs text-[var(--slate-11)]">缓存占用</dt>
            <dd className="mt-1.5 text-sm font-medium tabular-nums text-[var(--slate-12)]">
              {loadFailed ? "无法读取" : loaded ? formatStorageBytes(cacheBytes) : "读取中…"}
            </dd>
          </div>
          <div className="rounded-lg border-[0.5px] border-[var(--slate-6)] bg-[var(--slate-2)] p-3">
            <dt className="text-xs text-[var(--slate-11)]">缓存文件</dt>
            <dd className="mt-1.5 text-sm font-medium tabular-nums text-[var(--slate-12)]">
              {loadFailed ? "—" : loaded ? `${cacheCount} 个` : "读取中…"}
            </dd>
          </div>
          <div className="rounded-lg border-[0.5px] border-[var(--slate-6)] bg-[var(--slate-2)] p-3">
            <dt className="text-xs text-[var(--slate-11)]">单曲均大小</dt>
            <dd className="mt-1.5 text-sm font-medium tabular-nums text-[var(--slate-12)]">
              {loaded && cacheCount > 0 ? formatStorageBytes(averageCacheBytes) : "—"}
            </dd>
          </div>
          <div className="rounded-lg border-[0.5px] border-[var(--slate-6)] bg-[var(--slate-2)] p-3">
            <dt className="text-xs text-[var(--slate-11)]">最近写入</dt>
            <dd className="mt-1.5 text-sm font-medium tabular-nums text-[var(--slate-12)]">
              {loaded ? formatStorageTimestamp(cacheStats?.latestModified ?? 0) : "读取中…"}
            </dd>
          </div>
        </dl>

        {loaded && cacheStats && cacheStats.fileCount > 0 ? (
          <div className="grid grid-cols-1 gap-4 rounded-lg border-[0.5px] border-[var(--slate-6)] bg-[var(--slate-2)] p-3.5 md:grid-cols-2">
            <StorageBreakdownList
              items={cacheStats.byProvider.map((item) => ({
                id: item.provider,
                label: getStorageProviderLabel(item.provider),
                bytes: item.bytes,
                countText: `${item.fileCount} 首`,
                barColor: getStorageProviderTone(item.provider),
                actionLabel: canWriteCache ? "清理" : undefined,
                actionAriaLabel: `清理${getStorageProviderLabel(item.provider)}缓存`,
                actionDisabled: pending,
                onAction: canWriteCache
                  ? () =>
                      setConfirmState({
                        kind: "clean-provider",
                        provider: item.provider,
                        fileCount: item.fileCount,
                        bytes: item.bytes
                      })
                  : undefined
              }))}
              title="按音源平台"
              totalBytes={cacheStats.bytes}
            />

            <div className="space-y-4">
              <StorageBreakdownList
                items={cacheStats.byQuality.map((item) => ({
                  id: item.quality,
                  label: getStorageQualityLabel(item.quality),
                  bytes: item.bytes,
                  countText: `${item.fileCount} 首`,
                  barColor: "var(--blue-9)"
                }))}
                title="按音质规格"
                totalBytes={cacheStats.bytes}
              />

              {cacheStats.byFormat.length > 0 ? (
                <div className="space-y-1.5">
                  <h4 className="text-xs font-medium text-[var(--slate-11)]">按音频格式</h4>
                  <div className="flex flex-wrap gap-1.5">
                    {cacheStats.byFormat.map((fmt) => (
                      <span
                        className="inline-flex items-center gap-1.5 rounded-md border-[0.5px] border-[var(--slate-6)] bg-[var(--slate-3)] px-2 py-1 text-xs tabular-nums"
                        key={fmt.extension}
                      >
                        <span className="font-mono font-medium text-[var(--slate-12)]">
                          {fmt.extension}
                        </span>
                        <span className="text-[var(--slate-11)]">{fmt.fileCount} 首</span>
                        <span className="text-[var(--slate-10)]">
                          {formatStorageBytes(fmt.bytes)}
                        </span>
                      </span>
                    ))}
                  </div>
                </div>
              ) : null}
            </div>
          </div>
        ) : loaded && !loadFailed ? (
          <p className="text-xs text-[var(--slate-11)]">
            {canWriteCache
              ? "当前尚无播放缓存文件，播放歌曲后会自动落盘到本地缓存目录。"
              : "完成本地目录授权后可查看并管理播放缓存。"}
          </p>
        ) : null}

        {loaded && residueStats && residueStats.fileCount > 0 ? (
          <div className="flex flex-col gap-2.5 rounded-lg border-[0.5px] border-[var(--amber-6)] bg-[var(--amber-2)] p-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0 text-xs">
              <p className="font-medium text-[var(--amber-12)]">
                检测到 {residueStats.fileCount} 个临时或非缓存残留文件（共{" "}
                <span className="tabular-nums">{formatStorageBytes(residueStats.bytes)}</span>）
              </p>
              <p className="mt-0.5 truncate font-mono text-[var(--amber-11)]">
                {residueStats.files[0]?.relativePath}
                {residueStats.files.length > 1 ? ` 等 ${residueStats.files.length} 项` : ""}
              </p>
            </div>
            <Button
              disabled={pending || !canWriteCache}
              onClick={() =>
                setConfirmState({
                  kind: "clean-residue",
                  fileCount: residueStats.fileCount,
                  bytes: residueStats.bytes
                })
              }
              size="sm"
              type="button"
              variant="outline"
            >
              {pendingAction === "clean-residue" ? "清理中…" : "清理残留"}
            </Button>
          </div>
        ) : null}

        {loaded && cacheStats ? (
          <CacheFilesDisclosure
            canDelete={Boolean(canWriteCache)}
            deletingFileName={deletingFileName}
            files={cacheStats.files}
            onDeleteFile={(file) => setConfirmState({ kind: "delete-file", file })}
          />
        ) : null}
      </section>

      {/* 3. 根目录原有音频（仅网页本地授权目录展示） */}
      {showLocalBucket ? (
        <section
          className="rounded-xl border-[0.5px] border-[var(--slate-6)] bg-surface/40 p-4 sm:p-5 space-y-4"
          data-testid="local-storage-local"
        >
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold text-[var(--slate-12)]">根目录音频</h3>
            <span className="rounded-md border-[0.5px] border-[var(--slate-6)] bg-[var(--slate-3)] px-2 py-0.5 text-xs text-[var(--slate-11)]">
              只读
            </span>
          </div>

          <dl className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
            <div className="rounded-lg border-[0.5px] border-[var(--slate-6)] bg-[var(--slate-2)] p-3">
              <dt className="text-xs text-[var(--slate-11)]">音频占用</dt>
              <dd className="mt-1.5 text-sm font-medium tabular-nums text-[var(--slate-12)]">
                {loadFailed ? "无法读取" : loaded ? formatStorageBytes(localBytes) : "读取中…"}
              </dd>
            </div>
            <div className="rounded-lg border-[0.5px] border-[var(--slate-6)] bg-[var(--slate-2)] p-3">
              <dt className="text-xs text-[var(--slate-11)]">歌曲数量</dt>
              <dd className="mt-1.5 text-sm font-medium tabular-nums text-[var(--slate-12)]">
                {loadFailed ? "—" : loaded ? `${localCount} 首` : "读取中…"}
              </dd>
            </div>
            <div className="col-span-2 rounded-lg border-[0.5px] border-[var(--slate-6)] bg-[var(--slate-2)] p-3 sm:col-span-1">
              <dt className="text-xs text-[var(--slate-11)]">涉及目录</dt>
              <dd className="mt-1.5 text-sm font-medium tabular-nums text-[var(--slate-12)]">
                {loadFailed ? "—" : loaded ? `${localStats?.directoryCount ?? 0} 个` : "读取中…"}
              </dd>
            </div>
          </dl>

          {loaded && localStats && localStats.fileCount > 0 ? (
            <div className="grid grid-cols-1 gap-4 rounded-lg border-[0.5px] border-[var(--slate-6)] bg-[var(--slate-2)] p-3.5 md:grid-cols-2">
              <StorageBreakdownList
                items={localStats.byFormat.map((item) => ({
                  id: item.extension,
                  label: item.extension,
                  bytes: item.bytes,
                  countText: `${item.fileCount} 首`,
                  barColor: "var(--green-9)"
                }))}
                title="按音频格式"
                totalBytes={localStats.bytes}
              />

              <StorageBreakdownList
                items={localStats.byDirectory.slice(0, 8).map((item) => ({
                  id: item.directory || "__root__",
                  label: item.directory || "根目录",
                  bytes: item.bytes,
                  countText: `${item.fileCount} 首`,
                  barColor: "var(--green-9)"
                }))}
                title={
                  localStats.byDirectory.length > 8
                    ? `按子目录（前 8 / 共 ${localStats.byDirectory.length} 个）`
                    : "按子目录"
                }
                totalBytes={localStats.bytes}
              />
            </div>
          ) : loaded && !loadFailed ? (
            <p className="text-xs text-[var(--slate-11)]">
              {canWriteCache ? "当前根目录内未发现本地音频文件。" : "选择并授权根目录后可查看本地音频统计。"}
            </p>
          ) : null}

          {loaded && localStats ? <LocalAudioFilesDisclosure files={localStats.files} /> : null}
        </section>
      ) : null}

      {/* 4. 应用运行数据（浏览器 / WebView） */}
      <RuntimeStorageSection
        cleaningRuntime={pendingAction === "clean-runtime"}
        loaded={loaded}
        onRequestCleanRuntime={() => setConfirmState({ kind: "clean-runtime" })}
        pending={pending}
        runtimeStats={runtimeStats}
      />

      {confirmDialogConfig ? (
        <ConfirmDialog
          confirmLabel={confirmDialogConfig.confirmLabel}
          description={confirmDialogConfig.description}
          destructive
          onCancel={() => setConfirmState(null)}
          onConfirm={() => void executeConfirmAction()}
          open
          pending={pending}
          title={confirmDialogConfig.title}
        />
      ) : null}
    </div>
  );
}
