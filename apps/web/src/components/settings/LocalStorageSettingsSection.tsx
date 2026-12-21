"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  chooseLocalRootDirectory,
  clearLocalRootAudioCache,
  clearLocalRootOtherFiles,
  clearLocalRootSavedAudio,
  getLocalRootStorageState,
  getLocalRootStorageStats,
  localRootStorageChangedEvent,
  requestLocalRootDirectoryPermission,
  scanLocalRootTracks,
  type LocalRootStorageState
} from "@/features/library/local-root-storage";
import { useWorkspacePageActive } from "@/features/workspace/page-activity";

export function LocalStorageManagementCard() {
  const pageActive = useWorkspacePageActive();
  const [loaded, setLoaded] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [state, setState] = useState<LocalRootStorageState | null>(null);
  const [cacheBytes, setCacheBytes] = useState(0);
  const [cachedFileCount, setCachedFileCount] = useState(0);
  const [savedBytes, setSavedBytes] = useState(0);
  const [savedTrackCount, setSavedTrackCount] = useState(0);
  const [externalTrackCount, setExternalTrackCount] = useState(0);
  const [otherBytes, setOtherBytes] = useState(0);
  const [otherFileCount, setOtherFileCount] = useState(0);
  const [pendingAction, setPendingAction] = useState<
    "choose" | "scan" | "authorize" | "clean-cache" | "clean-saved" | "clean-other" | null
  >(null);
  const [message, setMessage] = useState<string | null>(null);
  const [confirmDialog, setConfirmDialog] = useState<{
    title: string;
    description: string;
    confirmLabel: string;
    onConfirm: () => Promise<void>;
  } | null>(null);
  const pending = pendingAction !== null;

  const refresh = useCallback(async (signal?: AbortSignal) => {
    setLoadFailed(false);
    const nextState = await getLocalRootStorageState();
    if (signal?.aborted) return;
    setState(nextState);
    const stats = await getLocalRootStorageStats(signal);
    if (signal?.aborted) return;
    setCachedFileCount(stats.cache.fileCount);
    setCacheBytes(stats.cache.bytes);
    setSavedTrackCount(stats.saved.fileCount);
    setSavedBytes(stats.saved.bytes);
    setExternalTrackCount(stats.external.fileCount);
    setOtherFileCount(stats.other.fileCount);
    setOtherBytes(stats.other.bytes);
    setLoaded(true);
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

  const cleanCache = () => {
    if (pending) return;
    setConfirmDialog({
      title: "清理缓存音频",
      description: "确定清理全部缓存音频吗？本地歌曲和云端歌单不会被删除。",
      confirmLabel: "清理",
      onConfirm: async () => {
        setPendingAction("clean-cache");
        setMessage(null);
        try {
          const result = await clearLocalRootAudioCache();
          await refresh();
          setMessage(
            result.failedEntryCount > 0
              ? `已清理 ${result.deletedEntryCount} 项缓存，${result.failedEntryCount} 项因权限未能清理。`
              : result.deletedEntryCount > 0
                ? `已清理 ${result.deletedEntryCount} 项缓存音频。`
                : "没有发现缓存音频。"
          );
        } catch (error) {
          setMessage(error instanceof Error ? error.message : "清理缓存失败，请重试。");
        } finally {
          setPendingAction(null);
        }
      }
    });
  };

  const cleanSaved = () => {
    if (pending) return;
    setConfirmDialog({
      title: "清理已保存音频",
      description: "确定删除 .soqaro 目录内已保存的音频文件吗？你放在根目录里的原音乐文件不会被删除。",
      confirmLabel: "删除",
      onConfirm: async () => {
        setPendingAction("clean-saved");
        setMessage(null);
        try {
          const result = await clearLocalRootSavedAudio();
          await refresh();
          setMessage(
            result.failedEntryCount > 0
              ? `已删除 ${result.deletedEntryCount} 首本地歌曲，${result.failedEntryCount} 首未能删除。`
              : result.deletedEntryCount > 0
                ? `已删除 ${result.deletedEntryCount} 首本地歌曲。`
                : "没有发现 .soqaro 内已保存的音频。"
          );
        } catch (error) {
          setMessage(error instanceof Error ? error.message : "清理本地歌曲失败，请重试。");
        } finally {
          setPendingAction(null);
        }
      }
    });
  };

  const cleanOther = () => {
    if (pending) return;
    setConfirmDialog({
      title: "清理其他文件",
      description: "确定清理封面、歌词和预览辅助文件吗？本地歌曲不会被删除。",
      confirmLabel: "清理",
      onConfirm: async () => {
        setPendingAction("clean-other");
        setMessage(null);
        try {
          const result = await clearLocalRootOtherFiles();
          await refresh();
          setMessage(
            result.failedEntryCount > 0
              ? `已清理 ${result.deletedEntryCount} 个辅助文件，${result.failedEntryCount} 个未能清理。`
              : result.deletedEntryCount > 0
                ? `已清理 ${result.deletedEntryCount} 个辅助文件。`
                : "没有发现可清理的其他文件。"
          );
        } catch (error) {
          setMessage(error instanceof Error ? error.message : "清理其他文件失败，请重试。");
        } finally {
          setPendingAction(null);
        }
      }
    });
  };

  return (
    <section
      className="rounded-xl border-[0.5px] border-[var(--slate-6)] bg-surface/40 p-5"
      data-testid="local-storage-card"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-foreground">本地根目录存储</h3>
          <p className="mt-1 truncate text-xs text-foreground-muted">
            {state?.directoryName
              ? `${state.fixedRoot ? "应用根目录" : "已选根目录"}：${state.directoryName}`
              : state
                ? "尚未选择根目录"
                : "正在读取根目录…"}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2 sm:justify-end">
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
              {pendingAction === "choose"
                ? "选择中…"
                : state.directoryName
                  ? "更改保存目录"
                  : "选择保存目录"}
            </Button>
          ) : null}
        </div>
      </div>

      <div className="mt-5 grid gap-3 lg:grid-cols-3">
        <StorageBucketCard
          actionLabel="清理缓存"
          dataTestId="local-storage-cache"
          description="直链播放与历史缓存音频"
          disabled={pending || !loaded || state?.permission !== "granted" || cachedFileCount === 0}
          label="播放缓存"
          onClean={cleanCache}
          pending={pendingAction === "clean-cache"}
          summary={
            loadFailed
              ? "无法读取"
              : loaded
                ? `${formatBytes(cacheBytes)}（${cachedFileCount} 个文件）`
                : "读取中…"
          }
        />
        <StorageBucketCard
          actionLabel="清理已保存音频"
          dataTestId="local-storage-saved"
          description={
            externalTrackCount > 0
              ? `.soqaro 内音频（另检测到 ${externalTrackCount} 首根目录原文件，清理不会删除原文件）`
              : ".soqaro 内已保存音频（不删除根目录原文件）"
          }
          disabled={pending || !loaded || state?.permission !== "granted" || savedTrackCount === 0}
          label="本地歌曲"
          onClean={cleanSaved}
          pending={pendingAction === "clean-saved"}
          summary={
            loadFailed
              ? "无法读取"
              : loaded
                ? `${formatBytes(savedBytes)}（${savedTrackCount} 首歌曲）`
                : "读取中…"
          }
        />
        <StorageBucketCard
          actionLabel="清理其他文件"
          dataTestId="local-storage-other"
          description="封面、歌词和辅助缓存文件"
          disabled={pending || !loaded || state?.permission !== "granted" || otherFileCount === 0}
          label="其他文件"
          onClean={cleanOther}
          pending={pendingAction === "clean-other"}
          summary={
            loadFailed
              ? "无法读取"
              : loaded
                ? `${formatBytes(otherBytes)}（${otherFileCount} 个文件）`
                : "读取中…"
          }
        />
      </div>

      {state?.supported === false && !state.fixedRoot ? (
        <p className="mt-3 text-xs text-[var(--amber-11)]">
          当前浏览器不支持选择本地文件夹，请使用 Chrome、Edge 或桌面客户端。
        </p>
      ) : null}
      {message ? (
        <p className="mt-3 text-xs text-foreground-muted" role="status">
          {message}
        </p>
      ) : null}
      {confirmDialog ? (
        <ConfirmDialog
          confirmLabel={confirmDialog.confirmLabel}
          description={confirmDialog.description}
          destructive
          onCancel={() => setConfirmDialog(null)}
          onConfirm={async () => {
            const action = confirmDialog.onConfirm;
            setConfirmDialog(null);
            await action();
          }}
          open
          pending={pending}
          title={confirmDialog.title}
        />
      ) : null}
    </section>
  );
}

function formatBytes(value: number) {
  if (value < 1024) return `${value} B`;
  if (value < 1024 ** 2) return `${(value / 1024).toFixed(1)} KB`;
  if (value < 1024 ** 3) return `${(value / 1024 ** 2).toFixed(1)} MB`;
  return `${(value / 1024 ** 3).toFixed(2)} GB`;
}

function StorageBucketCard({
  actionLabel,
  dataTestId,
  description,
  disabled,
  label,
  onClean,
  pending,
  summary
}: {
  actionLabel: string;
  dataTestId: string;
  description: string;
  disabled: boolean;
  label: string;
  onClean: () => void;
  pending: boolean;
  summary: string;
}) {
  return (
    <div
      className="flex flex-col justify-between rounded-lg border-[0.5px] border-[var(--slate-6)] bg-surface/30 p-4"
      data-testid={dataTestId}
    >
      <div>
        <h4 className="text-sm font-medium text-foreground">{label}</h4>
        <p className="mt-1 text-xs leading-5 text-foreground-muted">{description}</p>
        <p className="mt-3 text-sm font-medium tabular-nums text-foreground">{summary}</p>
      </div>
      <Button
        className="mt-4 w-fit"
        disabled={disabled}
        onClick={onClean}
        size="sm"
        type="button"
        variant="outline"
      >
        {pending ? "清理中…" : actionLabel}
      </Button>
    </div>
  );
}
