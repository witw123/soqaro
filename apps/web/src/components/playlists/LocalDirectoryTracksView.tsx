"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { FolderOpen, Play, Plus, RefreshCw, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useLocalPlayer } from "@/features/playback/local-player-context";
import type { LocalPlaylistTrackRecord } from "@/features/playlist/local-playlist-mappers";
import {
  chooseLocalRootDirectory,
  getLocalRootStorageState,
  localRootStorageChangedEvent,
  requestLocalRootDirectoryPermission,
  scanLocalRootTracks,
  type LocalRootStorageState
} from "@/features/library/local-root-storage";
import { useWorkspacePageActive } from "@/features/workspace/page-activity";

export function LocalDirectoryTracksView() {
  const pageActive = useWorkspacePageActive();
  const player = useLocalPlayer();
  const [storageState, setStorageState] = useState<LocalRootStorageState | null>(null);
  const [tracks, setTracks] = useState<LocalPlaylistTrackRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<"choose" | "authorize" | "scan" | null>(null);
  const [filter, setFilter] = useState("");
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const loadDirectory = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setStatusMessage(null);
    try {
      const nextState = await getLocalRootStorageState();
      if (signal?.aborted) return;
      setStorageState(nextState);
      if (nextState.directoryName && nextState.permission === "granted") {
        const scanned = await scanLocalRootTracks(signal);
        if (!signal?.aborted) {
          setTracks(scanned);
        }
      } else {
        setTracks([]);
      }
    } catch (error) {
      if (!signal?.aborted) {
        setStatusMessage(error instanceof Error ? error.message : "读取本地目录失败。");
      }
    } finally {
      if (!signal?.aborted) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!pageActive) return;
    const controller = new AbortController();
    void loadDirectory(controller.signal);
    const handleChanged = () => {
      void loadDirectory();
    };
    window.addEventListener(localRootStorageChangedEvent, handleChanged);
    return () => {
      controller.abort();
      window.removeEventListener(localRootStorageChangedEvent, handleChanged);
    };
  }, [loadDirectory, pageActive]);

  const filteredTracks = useMemo(() => {
    const keyword = filter.trim().toLowerCase();
    if (!keyword) return tracks;
    return tracks.filter(
      (track) =>
        track.title.toLowerCase().includes(keyword) ||
        track.artist.toLowerCase().includes(keyword) ||
        (track.localRelativePath ?? "").toLowerCase().includes(keyword)
    );
  }, [filter, tracks]);

  const handleChooseDirectory = async () => {
    setBusyAction("choose");
    setStatusMessage(null);
    try {
      await chooseLocalRootDirectory();
      await loadDirectory();
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) {
        setStatusMessage(error instanceof Error ? error.message : "选择本地目录失败。");
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleAuthorize = async () => {
    setBusyAction("authorize");
    setStatusMessage(null);
    try {
      const granted = await requestLocalRootDirectoryPermission("readwrite");
      if (!granted) {
        setStatusMessage("目录授权未完成。");
      }
      await loadDirectory();
    } finally {
      setBusyAction(null);
    }
  };

  const handleRescan = async () => {
    setBusyAction("scan");
    try {
      await loadDirectory();
    } finally {
      setBusyAction(null);
    }
  };

  const handlePlayTrack = async (track: LocalPlaylistTrackRecord) => {
    setStatusMessage(null);
    try {
      await player.playTrack(track);
    } catch (error) {
      setStatusMessage(error instanceof Error ? error.message : "播放本地文件失败。");
    }
  };

  const handlePlayAll = async () => {
    if (filteredTracks.length === 0) return;
    setStatusMessage(null);
    try {
      await player.playTracks(filteredTracks, 0);
    } catch (error) {
      setStatusMessage(error instanceof Error ? error.message : "播放本地目录失败。");
    }
  };

  const needsSetup = !storageState?.directoryName;
  const needsPermission =
    Boolean(storageState?.directoryName) && storageState?.permission !== "granted";

  return (
    <section className="space-y-4">
      <div className="flex flex-col gap-3 rounded-xl border-[0.5px] border-[var(--slate-6)] bg-surface/40 p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-foreground">本地目录</h2>
          <p className="mt-1 truncate text-xs text-foreground-muted">
            {storageState?.directoryName
              ? `${storageState.fixedRoot ? "应用根目录" : "已选根目录"}：${storageState.directoryName}（${tracks.length} 首）`
              : "尚未选择本地根目录"}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {filteredTracks.length > 0 ? (
            <Button onClick={() => void handlePlayAll()} size="sm" type="button">
              <Play className="mr-1.5 h-3.5 w-3.5" />
              播放全部
            </Button>
          ) : null}
          {!needsSetup && !needsPermission ? (
            <Button
              disabled={busyAction !== null || loading}
              onClick={() => void handleRescan()}
              size="sm"
              type="button"
              variant="outline"
            >
              <RefreshCw
                className={`mr-1.5 h-3.5 w-3.5 ${busyAction === "scan" ? "animate-spin" : ""}`}
              />
              刷新目录
            </Button>
          ) : null}
          {needsPermission && !storageState?.fixedRoot ? (
            <Button
              disabled={busyAction !== null}
              onClick={() => void handleAuthorize()}
              size="sm"
              type="button"
              variant="outline"
            >
              重新授权
            </Button>
          ) : null}
          {storageState?.supported ? (
            <Button
              disabled={busyAction !== null}
              onClick={() => void handleChooseDirectory()}
              size="sm"
              type="button"
              variant="outline"
            >
              <FolderOpen className="mr-1.5 h-3.5 w-3.5" />
              {storageState.directoryName ? "更改目录" : "选择本地目录"}
            </Button>
          ) : null}
        </div>
      </div>

      {statusMessage ? (
        <p className="text-xs text-foreground-muted" role="status">
          {statusMessage}
        </p>
      ) : null}

      {tracks.length > 0 ? (
        <div className="relative max-w-xs">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-foreground-muted" />
          <input
            aria-label="筛选本地歌曲"
            className="h-8 w-full rounded-lg border-[0.5px] border-[var(--slate-6)] bg-surface/60 pl-8 pr-3 text-xs text-foreground placeholder:text-foreground-muted/70 focus:border-accent focus:outline-none transition-colors duration-250 ease-out"
            onChange={(e) => setFilter(e.target.value)}
            placeholder="筛选歌名或歌手…"
            type="search"
            value={filter}
          />
        </div>
      ) : null}

      {loading ? (
        <div className="rounded-xl border-[0.5px] border-[var(--slate-6)] bg-surface/30 px-4 py-10 text-center text-xs text-foreground-muted">
          正在扫描本地目录…
        </div>
      ) : needsSetup ? (
        <div className="rounded-xl border-[0.5px] border-[var(--slate-6)] bg-surface/30 px-4 py-10 text-center">
          <p className="text-sm font-medium text-foreground">尚未绑定本地根目录</p>
          <p className="mt-1 text-xs text-foreground-muted">
            {storageState?.supported === false && !storageState.fixedRoot
              ? "当前浏览器不支持选择本地文件夹，请使用 Chrome、Edge 或桌面客户端。"
              : "选择本地文件夹后，可在此播放本地音频并缓存个人直链歌曲。"}
          </p>
        </div>
      ) : needsPermission ? (
        <div className="rounded-xl border-[0.5px] border-[var(--slate-6)] bg-surface/30 px-4 py-10 text-center">
          <p className="text-sm font-medium text-foreground">需要重新授权本地目录</p>
          <Button
            className="mt-3"
            disabled={busyAction !== null}
            onClick={() => void handleAuthorize()}
            size="sm"
            type="button"
            variant="outline"
          >
            恢复读取权限
          </Button>
        </div>
      ) : filteredTracks.length === 0 ? (
        <div className="rounded-xl border-[0.5px] border-[var(--slate-6)] bg-surface/30 px-4 py-10 text-center text-xs text-foreground-muted">
          {tracks.length === 0 ? "当前本地根目录中未发现音频文件" : "没有匹配的本地歌曲"}
        </div>
      ) : (
        <div className="divide-y divide-[var(--slate-5)] rounded-xl border-[0.5px] border-[var(--slate-6)] bg-surface/30">
          {filteredTracks.map((track) => {
            const isCurrent = player.currentTrack?.id === track.id;
            return (
              <div
                className="flex items-center justify-between gap-3 px-4 py-2.5 transition-colors duration-250 ease-out hover:bg-surface-hover/40"
                key={track.id}
              >
                <button
                  className="min-w-0 flex-1 text-left cursor-pointer"
                  onClick={() => void handlePlayTrack(track)}
                  type="button"
                >
                  <p
                    className={`truncate text-sm font-medium ${
                      isCurrent ? "text-accent" : "text-foreground"
                    }`}
                  >
                    {track.title}
                  </p>
                  <p className="mt-0.5 truncate text-xs text-foreground-muted">
                    {track.artist}
                  </p>
                </button>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Button
                    aria-label={`播放 ${track.title}`}
                    onClick={() => void handlePlayTrack(track)}
                    size="sm"
                    type="button"
                    variant="outline"
                  >
                    <Play className="h-3.5 w-3.5" />
                  </Button>
                  <Button
                    aria-label={`加入队列 ${track.title}`}
                    onClick={() => player.addToQueue(track)}
                    size="sm"
                    type="button"
                    variant="outline"
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
