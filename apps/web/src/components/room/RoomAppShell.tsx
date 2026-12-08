"use client";

import { useCallback, useRef, type MutableRefObject, type RefObject } from "react";
import type { AuthSession, RoomSnapshot, TrackMeta } from "@soqaro/shared";
import type { RoomSocket } from "@/lib/network/ws-client";
import type { useTrackUploads } from "@/features/upload/use-track-uploads";
import type { useRoomClipboardActions } from "@/components/room/hooks/use-room-clipboard-actions";
import type { useRoomPageRoomActions } from "@/features/room/hooks/use-room-page-room-actions";
import type { useRoomPageState } from "@/features/room/hooks/use-room-page-state";
import type { useRoomPlaybackActions } from "@/features/room/hooks/use-room-playback-actions";
import type { useRoomWorkspaceViewModel } from "@/components/room/hooks/use-room-workspace-view-model";
import type { useRoomDirectPlayback } from "@/features/room/hooks/use-room-direct-playback";
import type { RoomProviderAuthGuardState } from "@/features/room/hooks/use-room-provider-auth-guard";
import { RoomWorkspaceSection } from "@/components/room/sections/RoomWorkspaceSection";
import { RoomPlaybackSection } from "@/components/room/sections/RoomPlaybackSection";
import { RoomOverlaySection } from "@/components/room/sections/RoomOverlaySection";

type RoomAppShellProps = {
  activeSession: AuthSession | null;
  audioRef: RefObject<HTMLAudioElement | null>;
  currentPlaybackPositionRef?: MutableRefObject<number>;
  authEntryHref: string;
  backgroundOnly?: boolean;
  canControlPlayback: boolean;
  canDeleteRoom: boolean;
  canReorderQueue: boolean;
  clipboardActions: ReturnType<typeof useRoomClipboardActions>;
  currentTrack: TrackMeta | null;
  initialRoomId: string | null;
  pageState: ReturnType<typeof useRoomPageState>;
  playbackActions: ReturnType<typeof useRoomPlaybackActions>;
  directPlayback: ReturnType<typeof useRoomDirectPlayback>;
  providerAuthGuard: RoomProviderAuthGuardState;
  roomActions: ReturnType<typeof useRoomPageRoomActions>;
  roomSnapshot: RoomSnapshot | null;
  isRoomAway: boolean;
  onAwayRoom: () => void;
  onRetryRecovery?: () => void;
  socket: RoomSocket | null;
  statusMessage: string;
  uploads: ReturnType<typeof useTrackUploads>;
  workspaceEntryHref: string;
  workspaceViewModel: ReturnType<typeof useRoomWorkspaceViewModel>;
};

export function RoomAppShell({
  activeSession,
  audioRef,
  currentPlaybackPositionRef,
  authEntryHref,
  backgroundOnly = false,
  canControlPlayback,
  canDeleteRoom,
  canReorderQueue,
  clipboardActions,
  currentTrack,
  initialRoomId,
  pageState,
  playbackActions,
  directPlayback,
  providerAuthGuard,
  roomActions,
  roomSnapshot,
  isRoomAway,
  onAwayRoom,
  onRetryRecovery,
  socket,
  statusMessage,
  uploads,
  workspaceEntryHref,
  workspaceViewModel
}: RoomAppShellProps) {
  const requestRoomSeekRef = useRef<(positionMs: number) => void>(() => undefined);

  const handleSeekRequestReady = useCallback(
    (requestSeek: ((positionMs: number) => void) | null) => {
      requestRoomSeekRef.current = requestSeek ?? (() => undefined);
    },
    []
  );

  const handleWorkspaceSeek = useCallback((positionMs: number) => {
    requestRoomSeekRef.current(positionMs);
  }, []);

  return (
    <>
      {!backgroundOnly ? (
        <RoomWorkspaceSection
          activeSession={activeSession}
          authEntryHref={authEntryHref}
          canControlPlayback={canControlPlayback}
          canDeleteRoom={canDeleteRoom}
          canReorderQueue={canReorderQueue}
          clipboardActions={clipboardActions}
          currentTrack={currentTrack}
          currentPlaybackPositionRef={currentPlaybackPositionRef}
          initialRoomId={initialRoomId}
          isNavigatingRoomExit={pageState.isNavigatingRoomExit}
          isRecoveringRoom={pageState.isRecoveringRoom}
          onAwayRoom={onAwayRoom}
          onRetryRecovery={onRetryRecovery}
          onPlayQueueItem={playbackActions.handlePlayQueueItem}
          onPlayTrack={playbackActions.handlePlayTrack}
          onSeek={handleWorkspaceSeek}
          onTabChange={pageState.setActiveDashboardTab}
          playlists={pageState.playlists}
          roomActions={roomActions}
          roomSnapshot={roomSnapshot}
          socket={socket}
          statusMessage={statusMessage}
          uploads={uploads}
          workspaceEntryHref={workspaceEntryHref}
          workspaceViewModel={workspaceViewModel}
        />
      ) : null}

      <RoomPlaybackSection
        activeSession={activeSession}
        audioRef={audioRef}
        canReorderQueue={canReorderQueue}
        currentTrack={currentTrack}
        getLocalPlaybackPositionMs={directPlayback.getLocalPlaybackPositionMs}
        onNext={playbackActions.handleNextTrack}
        onPause={roomActions.pauseTrack}
        onPlay={playbackActions.handlePlayTrack}
        onPlayNextQueueItem={roomActions.setNextQueueItem}
        onPlayQueueItem={playbackActions.handlePlayQueueItem}
        onPlaybackPositionChange={playbackActions.handlePlaybackPositionChange}
        onPrev={playbackActions.handlePrevTrack}
        onRemoveQueueItem={roomActions.removeQueueItem}
        onRemoveQueueItems={roomActions.removeQueueItems}
        onReorderQueue={roomActions.reorderQueue}
        onSeek={roomActions.seekTrack}
        onSeekRequestReady={handleSeekRequestReady}
        onSetPlaybackMode={roomActions.setPlaybackMode}
        onVolumeChange={pageState.setVolume}
        playerResetEpoch={pageState.playerResetEpoch}
        roomSnapshot={roomSnapshot}
      />

      <RoomOverlaySection
        activeSession={activeSession}
        audioBlockedOverlay={directPlayback.autoplayBlocked}
        backgroundOnly={backgroundOnly}
        isRoomAway={isRoomAway}
        onAwayRoom={onAwayRoom}
        onRetryPlayback={directPlayback.retryPlayback}
        onUnlockAudio={playbackActions.handleAudioUnlock}
        providerAuthGuard={providerAuthGuard}
        streamError={directPlayback.streamError}
      />
    </>
  );
}
