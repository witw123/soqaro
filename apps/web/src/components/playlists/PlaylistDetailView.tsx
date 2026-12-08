"use client";

import React, { useEffect, useState } from "react";
import type { LocalPlaylistTrackRecord } from "@/features/playlist/local-playlist-mappers";
import {
  providerTrackKey,
  toProviderTrackRecord
} from "@/features/playlist/local-playlist-mappers";
import { soqaroApi } from "@/lib/network/soqaro-api";
import { useLocalPlayer } from "@/features/playback/local-player-context";
import type { AnchoredDialogAnchor } from "@/components/ui/anchored-dialog";
import { Button } from "@/components/ui/button";
import type { PlaylistSelection } from "./playlist-dialogs";
import {
  Artwork,
  getNetworkPlaylistSource,
  getPlaylistArtworkCandidates,
  getTrackArtworkUrls,
  uniqueArtworkUrls
} from "./playlist-artwork";
import { LocalTrackRow } from "./LocalTrackRow";

export function PlaylistDetailView({
  networkArtworkUrls,
  player,
  selection,
  onBack,
  onDelete,
  onArtworkResolved,
  isFavorite,
  isTogglingFavorite,
  onToggleFavorite,
  onUpdateTracks,
  onMoveTrack,
  pending
}: {
  networkArtworkUrls?: readonly string[] | null;
  player: ReturnType<typeof useLocalPlayer>;
  selection: PlaylistSelection;
  onBack: () => void;
  onDelete?: () => void;
  onArtworkResolved?: (artworkUrl: string) => void;
  isFavorite: (track: LocalPlaylistTrackRecord) => boolean;
  isTogglingFavorite: (track: LocalPlaylistTrackRecord) => boolean;
  onToggleFavorite: (track: LocalPlaylistTrackRecord) => void;
  onUpdateTracks: (trackIds: string[]) => void;
  onMoveTrack?: (track: LocalPlaylistTrackRecord, anchor: AnchoredDialogAnchor) => void;
  pending: boolean;
}) {
  const networkPlaylist = selection.playlist;
  const networkSource = getNetworkPlaylistSource(networkPlaylist);
  const networkProvider = networkSource?.provider ?? null;
  const networkPlaylistId = networkSource?.playlistId ?? null;
  const [remoteTracks, setRemoteTracks] = useState<LocalPlaylistTrackRecord[]>([]);
  const [remoteLoading, setRemoteLoading] = useState(false);
  const [remoteError, setRemoteError] = useState<string | null>(null);
  const [draggingTrackId, setDraggingTrackId] = useState<string | null>(null);
  const [dragOverTrackId, setDragOverTrackId] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setRemoteTracks([]);
    setRemoteError(null);
    setStatusMessage(null);

    if (!networkProvider || !networkPlaylistId) {
      setRemoteLoading(false);
      return;
    }

    setRemoteLoading(true);
    const request =
      networkProvider === "netease"
        ? soqaroApi.getNeteasePlaylist(networkPlaylistId)
        : networkProvider === "qqmusic"
          ? soqaroApi.getQqMusicPlaylist(networkPlaylistId)
          : soqaroApi.getBilibiliVideoParts(networkPlaylistId).then((partsDetail) => ({
              artworkUrl: partsDetail.artworkUrl,
              tracks: partsDetail.parts
            }));

    void request
      .then((detail) => {
        if (cancelled) return;
        const resolved = detail.tracks.map((track) => toProviderTrackRecord(track));
        setRemoteTracks(resolved);
        const firstArtwork = detail.artworkUrl ?? resolved.find((t) => t.artworkUrl)?.artworkUrl;
        if (firstArtwork) onArtworkResolved?.(firstArtwork);
      })
      .catch((error) => {
        if (!cancelled) {
          setRemoteError(error instanceof Error ? error.message : "歌单曲目加载失败。");
        }
      })
      .finally(() => {
        if (!cancelled) setRemoteLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [networkPlaylistId, networkProvider, onArtworkResolved]);

  const remoteTrackMap = new Map(
    remoteTracks.map((track) => [providerTrackKey(track.provider, track.providerTrackId), track])
  );

  const displayTracks: LocalPlaylistTrackRecord[] =
    remoteTracks.length > 0
      ? networkPlaylist.trackIds
          .map((trackId) => remoteTrackMap.get(trackId))
          .filter((track): track is LocalPlaylistTrackRecord => Boolean(track))
      : [];

  // If playlist has a remote source whose tracks loaded but trackIds were empty or drifted, show remoteTracks directly.
  const effectiveTracks = displayTracks.length > 0 ? displayTracks : remoteTracks;

  const artworkUrls = uniqueArtworkUrls([
    ...(networkArtworkUrls ?? []),
    ...getPlaylistArtworkCandidates(networkPlaylist),
    ...getTrackArtworkUrls(effectiveTracks)
  ]);

  const queueIds = new Set(player.queue.map((item) => item.trackId));
  const canReorder = effectiveTracks.length > 1 && !pending;

  const reorderTrackIds = (sourceId: string, targetId: string) => {
    if (sourceId === targetId) return;
    const ids = effectiveTracks.map((track) => track.id);
    const from = ids.indexOf(sourceId);
    const to = ids.indexOf(targetId);
    if (from < 0 || to < 0) return;
    const next = [...ids];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    onUpdateTracks(next);
  };

  const moveTrackByOffset = (index: number, direction: -1 | 1) => {
    const targetIndex = index + direction;
    if (targetIndex < 0 || targetIndex >= effectiveTracks.length) return;
    const ids = effectiveTracks.map((track) => track.id);
    const next = [...ids];
    const [moved] = next.splice(index, 1);
    next.splice(targetIndex, 0, moved);
    onUpdateTracks(next);
  };

  const handlePlayAll = async () => {
    if (effectiveTracks.length === 0) return;
    setStatusMessage(null);
    try {
      await player.playTracks(effectiveTracks, 0);
    } catch (error) {
      setStatusMessage(error instanceof Error ? error.message : "播放失败，请稍后重试。");
    }
  };

  const handlePlaySingle = async (track: LocalPlaylistTrackRecord, index: number) => {
    setStatusMessage(null);
    try {
      await player.playTracks(effectiveTracks, index);
    } catch (error) {
      setStatusMessage(error instanceof Error ? error.message : `播放《${track.title}》失败。`);
    }
  };

  return (
    <section className="flex w-full flex-col gap-5">
      <div className="flex items-center justify-between gap-2">
        <Button className="gap-1.5" onClick={onBack} size="sm" type="button" variant="ghost">
          <svg
            aria-hidden="true"
            fill="none"
            height="15"
            stroke="currentColor"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth="1.8"
            viewBox="0 0 24 24"
            width="15"
          >
            <path d="m15 18-6-6 6-6" />
          </svg>
          返回歌单列表
        </Button>
        {onDelete ? (
          <Button
            className="text-red-400 hover:bg-red-500/10 hover:text-red-300"
            disabled={pending}
            onClick={onDelete}
            size="sm"
            type="button"
            variant="ghost"
          >
            删除歌单
          </Button>
        ) : null}
      </div>

      <div className="flex flex-col gap-4 border-b border-surface-border pb-5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 items-center gap-4">
          <Artwork artworkUrls={artworkUrls} size="lg" title={networkPlaylist.title} />
          <div className="min-w-0">
            <h1 className="truncate text-lg font-semibold text-foreground sm:text-xl">
              {networkPlaylist.title}
            </h1>
            {networkPlaylist.description ? (
              <p className="mt-1 line-clamp-2 text-xs text-foreground-muted">
                {networkPlaylist.description}
              </p>
            ) : null}
            <p className="mt-1.5 text-xs text-foreground-muted">
              {remoteLoading ? "正在加载曲目…" : `${effectiveTracks.length} 首歌曲`}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button
            disabled={effectiveTracks.length === 0 || remoteLoading}
            onClick={() => void handlePlayAll()}
            size="sm"
            type="button"
          >
            播放全部
          </Button>
        </div>
      </div>

      {remoteError ? (
        <p className="rounded-lg border-[0.5px] border-[var(--amber-7)] bg-[var(--amber-2)] px-3 py-2 text-xs text-[var(--amber-11)]" role="alert">
          {remoteError}
        </p>
      ) : null}
      {statusMessage ? (
        <p className="rounded-lg border-[0.5px] border-surface-border bg-surface/50 px-3 py-2 text-xs text-foreground-muted" role="status">
          {statusMessage}
        </p>
      ) : null}

      {effectiveTracks.length > 0 ? (
        <div className="flex flex-col divide-y divide-surface-border/40">
          {effectiveTracks.map((track, index) => (
            <LocalTrackRow
              key={track.id}
              draggable={canReorder}
              index={index}
              isCurrent={player.currentTrack?.id === track.id}
              isDragTarget={dragOverTrackId === track.id}
              isFavorite={isFavorite(track)}
              isPlayable={player.isTrackPlayable(track)}
              isQueueable={player.isTrackPlayable(track)}
              isQueued={queueIds.has(track.id)}
              isTogglingFavorite={isTogglingFavorite(track)}
              onAddToQueue={() => player.addToQueue(track)}
              onDragEnd={() => {
                setDraggingTrackId(null);
                setDragOverTrackId(null);
              }}
              onDragOver={() => {
                if (draggingTrackId && draggingTrackId !== track.id) {
                  setDragOverTrackId(track.id);
                }
              }}
              onDragStart={() => setDraggingTrackId(track.id)}
              onDrop={() => {
                if (draggingTrackId) {
                  reorderTrackIds(draggingTrackId, track.id);
                }
                setDraggingTrackId(null);
                setDragOverTrackId(null);
              }}
              onMove={onMoveTrack ? (anchor) => onMoveTrack(track, anchor) : undefined}
              onMoveOrder={canReorder ? (direction) => moveTrackByOffset(index, direction) : undefined}
              onPlay={() => void handlePlaySingle(track, index)}
              onRemove={() =>
                onUpdateTracks(
                  networkPlaylist.trackIds.filter((id) => id !== track.id)
                )
              }
              onToggleFavorite={() => onToggleFavorite(track)}
              total={effectiveTracks.length}
              track={track}
            />
          ))}
        </div>
      ) : remoteLoading ? (
        <div className="rounded-xl border border-dashed border-surface-border px-4 py-10 text-center text-xs text-foreground-muted">
          正在加载歌单歌曲…
        </div>
      ) : (
        <div className="rounded-xl border border-dashed border-surface-border px-4 py-10 text-center text-xs text-foreground-muted">
          这个歌单还没有歌曲。
        </div>
      )}
    </section>
  );
}
