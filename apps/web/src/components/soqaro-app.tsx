"use client";

import { useEffect, useReducer, useRef, useState } from "react";
import { RoomAppShell } from "@/components/room/RoomAppShell";
import { useRouter } from "next/navigation";
import { useSessionIdentity } from "@/features/session/use-session-identity";
import { useTrackUploads } from "@/features/upload/use-track-uploads";
import { useRoomRuntime } from "@/features/room/hooks/use-room-runtime";
import { initialRoomStateStore, roomStateReducer } from "@/features/room/room-state-reducer";
import { useRoomPageDerived } from "@/features/room/hooks/use-room-page-derived";
import { useRoomPlaybackEffects } from "@/components/room/hooks/use-room-playback-effects";
import { useRoomPlaybackActions } from "@/features/room/hooks/use-room-playback-actions";
import { useRoomPageRoomActions } from "@/features/room/hooks/use-room-page-room-actions";
import { useRoomPageState } from "@/features/room/hooks/use-room-page-state";
import { useRoomWorkspaceViewModel } from "@/components/room/hooks/use-room-workspace-view-model";
import { useRoomClipboardActions } from "@/components/room/hooks/use-room-clipboard-actions";
import { useRoomAppEntries } from "@/components/room/hooks/use-room-app-entries";
import { useRoomAppRefs } from "@/components/room/hooks/use-room-app-refs";
import { useRoomDirectPlayback } from "@/features/room/hooks/use-room-direct-playback";
import { useRoomProviderAuthGuard } from "@/features/room/hooks/use-room-provider-auth-guard";
import { getCurrentRoomMemberPermissions, isRoomHost } from "@/features/room/room-permissions";
import { useAppSettings } from "@/features/settings/settings-store";
import type { Route } from "next";
import {
  awayRoomChangeEvent,
  clearAwayRoomId,
  readAwayRoomId,
  readAwayRoomResumeId,
  shouldCommitAwayRoomResume,
  storeAwayRoomId
} from "@/lib/domain/away-room";
import { peekRoomSnapshotHandoff } from "@/lib/domain/room-snapshot-handoff";
import { runRoomViewTransition } from "@/components/room-home/room-view-transition";

const lastRoomStorageKey = "soqaro-last-room";

type SoqaroAppProps = {
  workspaceOnly?: boolean;
  initialRoomId?: string | null;
  backgroundOnly?: boolean;
};

export function SoqaroApp({
  workspaceOnly = true,
  initialRoomId = null,
  backgroundOnly = false
}: SoqaroAppProps) {
  const router = useRouter();
  const appEntries = useRoomAppEntries({
    initialRoomId
  });

  const [roomState, dispatchRoomStateEvent] = useReducer(
    roomStateReducer,
    initialRoomId,
    (roomId) => {
      if (!roomId) return initialRoomStateStore;
      const handoff = peekRoomSnapshotHandoff(roomId);
      if (!handoff) return initialRoomStateStore;
      return roomStateReducer(initialRoomStateStore, {
        type: "bootstrap-handoff",
        snapshot: handoff
      });
    }
  );
  const handoffSnapshot =
    initialRoomId && roomState.snapshot?.room.id !== initialRoomId
      ? peekRoomSnapshotHandoff(initialRoomId)
      : null;
  const roomSnapshot = handoffSnapshot ?? roomState.snapshot;
  const [awayRoomId, setAwayRoomId] = useState<string | null>(null);
  const pendingRoomResumeRef = useRef<string | null>(null);
  const pageState = useRoomPageState();

  useEffect(() => {
    if (!initialRoomId) {
      setAwayRoomId(null);
      return;
    }

    const storedAwayRoomId = readAwayRoomId();
    if (storedAwayRoomId === initialRoomId) {
      setAwayRoomId(storedAwayRoomId);
    } else {
      setAwayRoomId(null);
      if (storedAwayRoomId) {
        clearAwayRoomId();
      }
    }

    const syncAwayRoomClear = () => {
      const latestAwayRoomId = readAwayRoomId();
      if (!latestAwayRoomId || latestAwayRoomId !== initialRoomId) {
        setAwayRoomId(null);
      }
    };

    window.addEventListener(awayRoomChangeEvent, syncAwayRoomClear);
    window.addEventListener("storage", syncAwayRoomClear);
    return () => {
      window.removeEventListener(awayRoomChangeEvent, syncAwayRoomClear);
      window.removeEventListener("storage", syncAwayRoomClear);
    };
  }, [initialRoomId]);

  const currentRoomId = roomSnapshot?.room.id ?? initialRoomId;
  const isRoomAway = Boolean(currentRoomId && awayRoomId === currentRoomId);

  function handleAwayRoom() {
    const targetRoomId = roomSnapshot?.room.id ?? initialRoomId;
    if (!targetRoomId) {
      return;
    }

    runRoomViewTransition(
      "room-exit",
      () => {
        storeAwayRoomId(targetRoomId);
        setStatusMessage("");
        router.push("/app" as Route);
      },
      { roomId: targetRoomId }
    );
  }

  const {
    activeSession,
    hasStoredSession,
    hydrated,
    statusMessage,
    setStatusMessage,
    clearIdentity,
    refreshSession
  } = useSessionIdentity({
    initialStatusMessage: "",
    sessionStorageKey: "soqaro-session"
  });

  useEffect(() => {
    if (
      !shouldCommitAwayRoomResume({
        backgroundOnly,
        initialRoomId,
        pendingRoomId: pendingRoomResumeRef.current,
        storedResumeRoomId: readAwayRoomResumeId()
      })
    ) {
      return;
    }

    pendingRoomResumeRef.current = null;
    clearAwayRoomId();
    setAwayRoomId(null);
    setStatusMessage("已返回房间。");
  }, [backgroundOnly, initialRoomId, setStatusMessage]);

  useEffect(() => {
    if (!workspaceOnly || backgroundOnly) return;
    router.prefetch(appEntries.workspaceEntryHref as Route);
  }, [appEntries.workspaceEntryHref, backgroundOnly, router, workspaceOnly]);

  const currentRoomPermissions = getCurrentRoomMemberPermissions(
    roomSnapshot,
    activeSession?.userId
  );
  const canControlPlayback = currentRoomPermissions?.player === true;
  const canDeleteRoom = isRoomHost(roomSnapshot, activeSession?.userId);
  const canReorderQueue = currentRoomPermissions?.queue === true;
  const pageDerived = useRoomPageDerived({
    roomSnapshot
  });
  const appRefs = useRoomAppRefs({
    roomPlayback: pageDerived.roomPlayback
  });

  const uploads = useTrackUploads({
    activeSession,
    roomSnapshot,
    dispatchRoomStateEvent,
    setStatusMessage
  });

  const roomActions = useRoomPageRoomActions({
    workspaceOnly,
    workspaceEntryHref: appEntries.workspaceEntryHref,
    authEntryHref: appEntries.authEntryHref,
    router,
    activeSession,
    audioRef: appRefs.audioRef,
    clearIdentity,
    currentPlaybackPositionRef: appRefs.currentPlaybackPositionRef,
    dispatchRoomStateEvent,
    roomSnapshot,
    setAvailableRooms: pageState.setAvailableRooms,
    setIsNavigatingRoomExit: pageState.setIsNavigatingRoomExit,
    setPlayerResetEpoch: pageState.setPlayerResetEpoch,
    setPlaylists: pageState.setPlaylists,
    setStatusMessage,
    setSuppressRoomRecovery: pageState.setSuppressRoomRecovery
  });

  const roomRuntime = useRoomRuntime({
    workspaceOnly,
    initialRoomId,
    hydrated,
    authEntryHref: appEntries.authEntryHref,
    workspaceEntryHref: appEntries.workspaceEntryHref,
    router,
    lastRoomStorageKey,
    activeSession,
    hasStoredSession,
    activeSessionRef: appRefs.activeSessionRef,
    refreshSession,
    roomSnapshot,
    dispatchRoomStateEvent,
    currentRoomRef: appRefs.currentRoomRef,
    suppressRoomRecovery: pageState.suppressRoomRecovery,
    setSuppressRoomRecovery: pageState.setSuppressRoomRecovery,
    setIsRecoveringRoom: pageState.setIsRecoveringRoom,
    isNavigatingRoomExit: pageState.isNavigatingRoomExit,
    setIsNavigatingRoomExit: pageState.setIsNavigatingRoomExit,
    socketRef: appRefs.socketRef,
    resetPlayerSurface: roomActions.resetPlayerSurface,
    setStatusMessage,
    statusMessage,
    refreshPlaylists: roomActions.refreshPlaylists
  });

  const preferredAudioQuality = useAppSettings((s) => s.playback.preferredAudioQuality);
  const directPlayback = useRoomDirectPlayback({
    audioRef: appRefs.audioRef,
    active: Boolean(roomSnapshot),
    playback: pageDerived.roomPlayback,
    currentTrack: pageDerived.currentTrack,
    preferredQuality: preferredAudioQuality,
    volume: pageState.volume,
    canAdvanceTrack: canControlPlayback,
    onTrackEnded: roomActions.handleEnded
  });

  const providerAuthGuard = useRoomProviderAuthGuard({
    activeSession,
    roomSnapshot,
    streamError: directPlayback.streamError,
    onRetryPlayback: directPlayback.retryPlayback
  });

  const playbackActions = useRoomPlaybackActions({
    currentPlaybackPositionRef: appRefs.currentPlaybackPositionRef,
    roomSnapshot,
    addToQueue: roomActions.addToQueue,
    playTrack: roomActions.playTrack,
    playQueueItem: roomActions.playQueueItem,
    prevTrack: roomActions.prevTrack,
    nextTrack: roomActions.nextTrack,
    unlockDirectAudio: directPlayback.unlockAudio
  });

  useRoomPlaybackEffects({
    dispatchRoomStateEvent,
    initialRoomId
  });
  const clipboardActions = useRoomClipboardActions({
    roomSnapshot,
    setStatusMessage
  });

  const workspaceViewModel = useRoomWorkspaceViewModel({
    roomSnapshot,
    canDeleteRoom,
    statusMessage,
    workspaceOnly,
    initialRoomId,
    activeSessionUserId: activeSession?.userId,
    suppressRoomRecovery: pageState.suppressRoomRecovery,
    isNavigatingRoomExit: pageState.isNavigatingRoomExit,
    isRecoveringRoom: pageState.isRecoveringRoom
  });

  return (
    <RoomAppShell
      activeSession={activeSession}
      audioRef={appRefs.audioRef}
      currentPlaybackPositionRef={appRefs.currentPlaybackPositionRef}
      authEntryHref={appEntries.authEntryHref}
      backgroundOnly={backgroundOnly}
      canControlPlayback={canControlPlayback}
      canDeleteRoom={canDeleteRoom}
      canReorderQueue={canReorderQueue}
      clipboardActions={clipboardActions}
      currentTrack={pageDerived.currentTrack}
      initialRoomId={initialRoomId}
      pageState={pageState}
      playbackActions={playbackActions}
      directPlayback={directPlayback}
      providerAuthGuard={providerAuthGuard}
      roomActions={roomActions}
      roomSnapshot={roomSnapshot}
      socket={appRefs.socketRef.current}
      isRoomAway={isRoomAway}
      onAwayRoom={handleAwayRoom}
      onRetryRecovery={roomRuntime.retryRoomRecovery}
      statusMessage={statusMessage}
      uploads={uploads}
      workspaceEntryHref={appEntries.workspaceEntryHref}
      workspaceViewModel={workspaceViewModel}
    />
  );
}
