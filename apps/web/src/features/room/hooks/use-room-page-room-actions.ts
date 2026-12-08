"use client";

import {
  useCallback,
  useEffect,
  useRef,
  type Dispatch,
  type MutableRefObject,
  type RefObject,
  type SetStateAction
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import type {
  Playlist,
  RoomDirectoryItem,
  RoomSnapshot
} from "@soqaro/shared";
import type { Route } from "next";
import {
  soqaroApi,
  playlistsChangedEventName,
  playlistsChangedStorageKey
} from "@/lib/network/soqaro-api";
import { filterOpenPublicRooms } from "@/features/room/room-list-visibility";
import { useRoomActions } from "@/features/room/hooks/use-room-actions";
import type { RoomStateEvent } from "@/features/room/room-state-reducer";
import { useRoomLifecycleActions } from "@/features/room/hooks/use-room-lifecycle-actions";

type RoomRouter = {
  push: (href: Route) => void;
  replace: (href: Route) => void;
};

type UseRoomActionsInput = Parameters<typeof useRoomActions>[0];

type UseRoomPageRoomActionsInput = {
  activeSession: UseRoomActionsInput["activeSession"];
  audioRef: RefObject<HTMLAudioElement | null>;
  authEntryHref: string;
  clearIdentity: () => void;
  currentPlaybackPositionRef: MutableRefObject<number>;
  dispatchRoomStateEvent: Dispatch<RoomStateEvent>;
  roomSnapshot: RoomSnapshot | null;
  router: RoomRouter;
  setAvailableRooms: Dispatch<SetStateAction<RoomDirectoryItem[]>>;
  setIsNavigatingRoomExit: Dispatch<SetStateAction<boolean>>;
  setPlayerResetEpoch: Dispatch<SetStateAction<number>>;
  setPlaylists: Dispatch<SetStateAction<Playlist[]>>;
  setStatusMessage: (value: string) => void;
  setSuppressRoomRecovery: Dispatch<SetStateAction<boolean>>;
  workspaceEntryHref: string;
  workspaceOnly: boolean;
};

export function useRoomPageRoomActions({
  activeSession,
  audioRef,
  authEntryHref,
  clearIdentity,
  currentPlaybackPositionRef,
  dispatchRoomStateEvent,
  roomSnapshot,
  router,
  setAvailableRooms,
  setIsNavigatingRoomExit,
  setPlayerResetEpoch,
  setPlaylists,
  setStatusMessage,
  setSuppressRoomRecovery,
  workspaceEntryHref,
  workspaceOnly
}: UseRoomPageRoomActionsInput) {
  const queryClient = useQueryClient();
  const playlistRefreshVersionRef = useRef(0);

  const refreshAvailableRooms = useCallback(async () => {
    try {
      const rooms = await soqaroApi.listRooms();
      queryClient.setQueryData(["rooms", activeSession?.userId ?? null], rooms);
      void queryClient.invalidateQueries({ queryKey: ["room-center-overview"] });
      setAvailableRooms(filterOpenPublicRooms(rooms));
    } catch {
      setAvailableRooms([]);
      void queryClient.invalidateQueries({ queryKey: ["rooms"] });
    }
  }, [activeSession?.userId, queryClient, setAvailableRooms]);

  const refreshPlaylists = useCallback(async () => {
    const version = ++playlistRefreshVersionRef.current;
    try {
      const nextPlaylists = await soqaroApi.listMyPlaylists();
      if (version === playlistRefreshVersionRef.current) {
        setPlaylists(nextPlaylists);
      }
    } catch {
      // Keep the last successful list when a background refresh is temporarily unavailable.
    }
  }, [setPlaylists]);

  useEffect(() => {
    if (!activeSession) {
      return;
    }

    const refreshFromExternalChange = () => {
      void refreshPlaylists();
    };
    const handleStorageChange = (event: StorageEvent) => {
      if (event.key === playlistsChangedStorageKey) {
        refreshFromExternalChange();
      }
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        refreshFromExternalChange();
      }
    };

    window.addEventListener(playlistsChangedEventName, refreshFromExternalChange);
    window.addEventListener("storage", handleStorageChange);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      window.removeEventListener(playlistsChangedEventName, refreshFromExternalChange);
      window.removeEventListener("storage", handleStorageChange);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [activeSession, refreshPlaylists]);

  const resetPlayerSurface = useCallback(() => {
    const localAudio = audioRef.current;
    if (localAudio) {
      localAudio.pause();
      localAudio.removeAttribute("src");
      localAudio.load();
    }
    currentPlaybackPositionRef.current = 0;
    setPlayerResetEpoch((current) => current + 1);
  }, [audioRef, currentPlaybackPositionRef, setPlayerResetEpoch]);

  const {
    leaveRoom,
    deleteRoom,
    deleteTrack,
    deleteTracks,
    addToQueue,
    batchAddToQueue,
    playTrack,
    playQueueItem,
    pauseTrack,
    prevTrack,
    nextTrack,
    updateRoom,
    updateMemberPermissions,
    removeMember,
    deletePlaylist,
    loadPlaylistIntoRoom,
    removeQueueItem,
    removeQueueItems,
    reorderQueue,
    reorderTracks,
    setNextQueueItem,
    setPlaybackMode,
    seekTrack,
    refreshRoomSnapshot,
    handleEnded
  } = useRoomActions({
    activeSession,
    roomSnapshot,
    dispatchRoomStateEvent,
    setSuppressRoomRecovery,
    setStatusMessage,
    refreshAvailableRooms,
    refreshPlaylists,
    resetPlayerSurface,
    lastRoomStorageKey: "soqaro-last-room",
    getCurrentPlaybackPositionMs: () => currentPlaybackPositionRef.current
  });

  const {
    handleClearIdentity,
    handleLeaveRoomAction,
    handleDeleteRoomAction,
    handleLogout
  } = useRoomLifecycleActions({
    currentRoomId: roomSnapshot?.room.id ?? null,
    workspaceOnly,
    workspaceEntryHref,
    authEntryHref,
    router,
    clearIdentity,
    resetPlayerSurface,
    setSuppressRoomRecovery,
    dispatchRoomStateEvent,
    setPlaylists,
    leaveRoom,
    deleteRoom,
    setIsNavigatingRoomExit
  });

  return {
    addToQueue,
    batchAddToQueue,
    deleteTrack,
    deleteTracks,
    handleClearIdentity,
    handleDeleteRoomAction,
    handleEnded,
    handleLeaveRoomAction,
    handleLogout,
    nextTrack,
    updateRoom,
    updateMemberPermissions,
    removeMember,
    deletePlaylist,
    loadPlaylistIntoRoom,
    pauseTrack,
    playQueueItem,
    playTrack,
    prevTrack,
    refreshRoomSnapshot,
    refreshAvailableRooms,
    refreshPlaylists,
    removeQueueItem,
    removeQueueItems,
    reorderQueue,
    reorderTracks,
    setNextQueueItem,
    setPlaybackMode,
    resetPlayerSurface,
    seekTrack
  };
}
