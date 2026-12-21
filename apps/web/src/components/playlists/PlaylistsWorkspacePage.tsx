"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Playlist, ProviderTrackCandidate } from "@soqaro/shared";
import { Button } from "@/components/ui/button";
import {
  DeletePlaylistDialog,
  PlaylistEditorDialog,
  PlaylistMoveDialog,
  NetworkPlaylistCard,
  PlaylistDetailView,
  getPlaylistArtworkCandidates,
  uniqueArtworkUrls,
  getNetworkPlaylistSource,
  type PlaylistSelection
} from "./index";
import { useSessionIdentity } from "@/features/session/use-session-identity";
import { useBackHandler } from "@/lib/desktop/use-back-handler";
import { buildWorkspaceAuthHref } from "@/lib/domain/client-shell";
import type { LocalPlaylistTrackRecord } from "@/features/playlist/local-playlist-mappers";
import { playlistsChangedEventName, soqaroApi } from "@/lib/network/soqaro-api";
import { useFavoriteTracks } from "@/features/favorites/use-favorite-tracks";
import { useRouter } from "next/navigation";
import type { Route } from "next";
import { useLocalPlayer } from "@/features/playback/local-player-context";
import type { AnchoredDialogAnchor } from "@/components/ui/anchored-dialog";

type TrackMoveRequest = {
  track: LocalPlaylistTrackRecord;
  source: PlaylistSelection;
  anchor: AnchoredDialogAnchor;
};

function toFavoriteCandidate(track: LocalPlaylistTrackRecord): ProviderTrackCandidate | null {
  if (track.provider !== "netease" && track.provider !== "qqmusic") return null;
  return {
    provider: track.provider,
    providerTrackId: track.providerTrackId,
    access: "unknown",
    quality: null,
    title: track.title,
    artist: track.artist,
    album: track.album,
    durationMs: track.durationMs,
    artworkUrl: track.artworkUrl
  };
}

export function PlaylistsWorkspacePage({
  embedded = false
}: {
  embedded?: boolean;
}) {
  const router = useRouter();
  const authEntryHref = buildWorkspaceAuthHref({ redirectTo: "/app/playlists" });
  const { activeSession, hydrated } = useSessionIdentity({
    sessionStorageKey: "soqaro-session",
    initialStatusMessage: ""
  });
  const [networkPlaylists, setNetworkPlaylists] = useState<Playlist[]>([]);
  const [networkArtworkById, setNetworkArtworkById] = useState<Record<string, string[]>>({});
  const [playlistDataLoaded, setPlaylistDataLoaded] = useState(false);
  const [selectedPlaylist, setSelectedPlaylist] = useState<PlaylistSelection | null>(null);
  useBackHandler(() => setSelectedPlaylist(null), selectedPlaylist !== null);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [newPlaylistTitle, setNewPlaylistTitle] = useState("");
  const [newPlaylistDescription, setNewPlaylistDescription] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<Playlist | null>(null);
  const [moveTarget, setMoveTarget] = useState<TrackMoveRequest | null>(null);
  const refreshVersion = useRef(0);
  const player = useLocalPlayer();
  const activeUserId = activeSession?.userId ?? null;
  const {
    isFavorite: isFavoriteTrack,
    pendingFavoriteKey,
    toggleFavorite: toggleFavoriteTrack
  } = useFavoriteTracks(activeUserId);

  const refreshAll = useCallback(async () => {
    if (!activeUserId) {
      setNetworkPlaylists([]);
      setPlaylistDataLoaded(true);
      return;
    }

    const version = ++refreshVersion.current;
    try {
      const playlists = await soqaroApi.listMyPlaylists();
      if (version !== refreshVersion.current) return;
      const visible = playlists.filter(
        (playlist) => !playlist.tags?.some((tag) => tag.startsWith("source_playlist:"))
      );
      setNetworkPlaylists(visible);
      setSelectedPlaylist((current) => {
        if (!current) return null;
        const matched = visible.find((p) => p.id === current.playlist.id);
        return matched ? { kind: "network", playlist: matched } : null;
      });
    } catch (error) {
      if (version === refreshVersion.current) {
        setMessage(error instanceof Error ? error.message : "歌单加载失败。");
      }
    } finally {
      if (version === refreshVersion.current) {
        setPlaylistDataLoaded(true);
      }
    }
  }, [activeUserId]);

  useEffect(() => {
    void refreshAll();
    const handleChanged = () => void refreshAll();
    window.addEventListener(playlistsChangedEventName, handleChanged);
    return () => window.removeEventListener(playlistsChangedEventName, handleChanged);
  }, [refreshAll]);

  // Populate initial cover candidates from playlist metadata.
  useEffect(() => {
    setNetworkArtworkById((current) => {
      const next: Record<string, string[]> = {};
      for (const playlist of networkPlaylists) {
        const candidates = getPlaylistArtworkCandidates(playlist);
        next[playlist.id] = uniqueArtworkUrls([
          ...(current[playlist.id] ?? []),
          ...candidates
        ]);
      }
      return next;
    });
  }, [networkPlaylists]);

  const handleCreatePlaylist = async () => {
    const title = newPlaylistTitle.trim();
    if (!title || pending) return;
    setPending(true);
    setMessage(null);
    try {
      const created = await soqaroApi.createPlaylist({
        title,
        description: newPlaylistDescription.trim() || null,
        trackIds: [],
        tags: ["network"]
      });
      setCreateDialogOpen(false);
      setNewPlaylistTitle("");
      setNewPlaylistDescription("");
      setStatusMessage(`已创建歌单《${created.title}》。`);
      await refreshAll();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "创建歌单失败。");
    } finally {
      setPending(false);
    }
  };

  const handleDeletePlaylist = async () => {
    if (!deleteTarget || pending) return;
    setPending(true);
    setMessage(null);
    try {
      await soqaroApi.deletePlaylist(deleteTarget.id);
      if (selectedPlaylist?.playlist.id === deleteTarget.id) {
        setSelectedPlaylist(null);
      }
      setStatusMessage(`已删除歌单《${deleteTarget.title}》。`);
      setDeleteTarget(null);
      await refreshAll();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "删除歌单失败。");
    } finally {
      setPending(false);
    }
  };

  const handleUpdatePlaylistTracks = async (playlist: Playlist, trackIds: string[]) => {
    if (pending) return;
    setPending(true);
    setMessage(null);
    try {
      const updated = await soqaroApi.updatePlaylist(playlist.id, {
        title: playlist.title,
        description: playlist.description,
        trackIds,
        tags: playlist.tags,
        coverUrl: playlist.coverUrl
      });
      setSelectedPlaylist({ kind: "network", playlist: updated });
      await refreshAll();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "更新歌单失败。");
    } finally {
      setPending(false);
    }
  };

  const handleMoveTrack = async (target: PlaylistSelection) => {
    if (!moveTarget || pending) return;
    setPending(true);
    setMessage(null);
    try {
      const trackId = moveTarget.track.id;
      const targetPlaylist = target.playlist;
      if (!targetPlaylist.trackIds.includes(trackId)) {
        await soqaroApi.updatePlaylist(targetPlaylist.id, {
          title: targetPlaylist.title,
          description: targetPlaylist.description,
          trackIds: [...targetPlaylist.trackIds, trackId],
          tags: targetPlaylist.tags,
          coverUrl: targetPlaylist.coverUrl
        });
      }
      setStatusMessage(`已将《${moveTarget.track.title}》添加到《${targetPlaylist.title}》。`);
      setMoveTarget(null);
      await refreshAll();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "移动歌曲失败。");
    } finally {
      setPending(false);
    }
  };

  const handleToggleFavorite = (track: LocalPlaylistTrackRecord) => {
    const candidate = toFavoriteCandidate(track);
    if (!candidate) return;
    void toggleFavoriteTrack(candidate);
  };

  const isTrackFavorite = (track: LocalPlaylistTrackRecord) => {
    const candidate = toFavoriteCandidate(track);
    return candidate ? isFavoriteTrack(candidate) : false;
  };

  const isTrackTogglingFavorite = (track: LocalPlaylistTrackRecord) => {
    if (track.provider !== "netease" && track.provider !== "qqmusic") return false;
    return pendingFavoriteKey === `${track.provider}:${track.providerTrackId}`;
  };

  const content = !hydrated ? (
    <div className={embedded ? "min-h-40" : "min-h-[calc(100*var(--app-dvh))] bg-background"} />
  ) : !activeSession ? (
    <section className="flex flex-col items-center justify-center rounded-xl border-[0.5px] border-[var(--slate-6)] bg-[var(--slate-2)] px-6 py-10 text-center">
      <h2 className="text-sm font-semibold text-[var(--slate-12)]">云端歌单</h2>
      <p className="mt-1.5 text-xs text-[var(--slate-11)]">
        登录账号后可创建并同步云端歌单。
      </p>
      <Button
        className="mt-4"
        onClick={() => router.push(authEntryHref as Route)}
        size="sm"
        type="button"
      >
        登录 / 注册
      </Button>
    </section>
  ) : selectedPlaylist ? (
    <PlaylistDetailView
      isFavorite={isTrackFavorite}
      isTogglingFavorite={isTrackTogglingFavorite}
      networkArtworkUrls={networkArtworkById[selectedPlaylist.playlist.id]}
      onArtworkResolved={(artworkUrl) => {
        setNetworkArtworkById((current) => ({
          ...current,
          [selectedPlaylist.playlist.id]: uniqueArtworkUrls([
            artworkUrl,
            ...(current[selectedPlaylist.playlist.id] ?? [])
          ])
        }));
      }}
      onBack={() => setSelectedPlaylist(null)}
      onDelete={() => setDeleteTarget(selectedPlaylist.playlist)}
      onMoveTrack={(track, anchor) =>
        setMoveTarget({ track, source: selectedPlaylist, anchor })
      }
      onToggleFavorite={handleToggleFavorite}
      onUpdateTracks={(trackIds) =>
        void handleUpdatePlaylistTracks(selectedPlaylist.playlist, trackIds)
      }
      pending={pending}
      player={player}
      selection={selectedPlaylist}
    />
  ) : (
    <section className="flex w-full flex-col gap-5">
      <div className="flex items-center justify-between gap-3">
        <span className="text-xs font-medium text-foreground-muted">
          共 {networkPlaylists.length} 个歌单
        </span>
        <Button onClick={() => setCreateDialogOpen(true)} size="sm" type="button">
          新建歌单
        </Button>
      </div>

      {message ? (
        <p className="rounded-lg border-[0.5px] border-[var(--red-7)] bg-[var(--red-2)] px-3 py-2 text-xs text-[var(--red-11)]" role="alert">
          {message}
        </p>
      ) : null}
      {statusMessage ? (
        <p className="rounded-lg border-[0.5px] border-surface-border bg-surface/50 px-3 py-2 text-xs text-foreground-muted" role="status">
          {statusMessage}
        </p>
      ) : null}

      {networkPlaylists.length > 0 ? (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
          {networkPlaylists.map((playlist) => (
            <NetworkPlaylistCard
              key={playlist.id}
              artworkUrls={networkArtworkById[playlist.id] ?? []}
              onDelete={() => setDeleteTarget(playlist)}
              onOpen={() => {
                // Trigger background artwork resolution if available.
                const source = getNetworkPlaylistSource(playlist);
                void source;
                setSelectedPlaylist({ kind: "network", playlist });
              }}
              playlist={playlist}
            />
          ))}
        </div>
      ) : !playlistDataLoaded ? (
        <div className="rounded-xl border border-dashed border-surface-border px-4 py-10 text-center text-xs text-foreground-muted">
          正在加载歌单…
        </div>
      ) : (
        <div className="rounded-xl border border-dashed border-surface-border px-4 py-10 text-center text-xs text-foreground-muted">
          还没有歌单，点击“新建歌单”或从搜索页收藏平台歌单。
        </div>
      )}
    </section>
  );

  return (
    <>
      {embedded ? (
        content
      ) : (
        <main className="workspace-page hide-scrollbar relative overflow-y-auto md:pl-60 lg:pb-28">
          <div className="workspace-page__inner workspace-page__inner--wide relative z-10 pt-[calc(0.75rem+env(safe-area-inset-top))] pb-[calc(var(--room-mobile-bottom-inset)+2.5rem)] sm:pt-6 md:pt-8 md:pb-28">
            {content}
          </div>
        </main>
      )}

      {createDialogOpen ? (
        <PlaylistEditorDialog
          description={newPlaylistDescription}
          onCancel={() => {
            setCreateDialogOpen(false);
            setNewPlaylistTitle("");
            setNewPlaylistDescription("");
          }}
          onDescriptionChange={setNewPlaylistDescription}
          onSubmit={() => void handleCreatePlaylist()}
          onTitleChange={setNewPlaylistTitle}
          pending={pending}
          title={newPlaylistTitle}
        />
      ) : null}

      {deleteTarget ? (
        <DeletePlaylistDialog
          onCancel={() => setDeleteTarget(null)}
          onConfirm={() => void handleDeletePlaylist()}
          pending={pending}
          playlist={deleteTarget}
        />
      ) : null}

      {moveTarget ? (
        <PlaylistMoveDialog
          anchor={moveTarget.anchor}
          networkPlaylists={networkPlaylists}
          onCancel={() => setMoveTarget(null)}
          onSelect={(target) => void handleMoveTrack(target)}
          pending={pending}
          source={moveTarget.source}
          track={moveTarget.track}
        />
      ) : null}
    </>
  );
}
