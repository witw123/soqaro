"use client";

import { memo } from "react";
import type {
  AuthSession,
  RoomSnapshot,
  TrackMeta
} from "@soqaro/shared";
import type { RoomSocket } from "@/lib/network/ws-client";
import type { useRoomWorkspaceViewModel } from "@/components/room/hooks/use-room-workspace-view-model";
import type { useTrackUploads } from "@/features/upload/use-track-uploads";
import type { useRoomPageRoomActions } from "@/features/room/hooks/use-room-page-room-actions";
import type { useRoomClipboardActions } from "@/components/room/hooks/use-room-clipboard-actions";
import type { useRoomPageState } from "@/features/room/hooks/use-room-page-state";
import { RoomWorkspace } from "@/components/room/RoomWorkspace";

export type RoomWorkspaceSectionProps = {
  onAwayRoom: () => void;
  onRetryRecovery?: () => void;
  activeSession: AuthSession | null;
  statusMessage: string;
  workspaceViewModel: ReturnType<typeof useRoomWorkspaceViewModel>;
  roomSnapshot: RoomSnapshot | null;
  initialRoomId: string | null;
  currentTrack: TrackMeta | null;
  currentPlaybackPositionRef?: React.MutableRefObject<number>;
  canControlPlayback: boolean;
  canDeleteRoom: boolean;
  canReorderQueue: boolean;
  uploads: ReturnType<typeof useTrackUploads>;
  playlists: ReturnType<typeof useRoomPageState>["playlists"];
  workspaceEntryHref: string;
  authEntryHref: string;
  isNavigatingRoomExit: boolean;
  isRecoveringRoom: boolean;
  roomActions: ReturnType<typeof useRoomPageRoomActions>;
  clipboardActions: ReturnType<typeof useRoomClipboardActions>;
  onPlayQueueItem: (queueItemId: string) => Promise<void>;
  onPlayTrack: (trackId?: string) => Promise<void>;
  onTabChange: (tab: "library" | "search" | "local" | "members") => void;
  onSeek: (positionMs: number) => void;
  socket: RoomSocket | null;
};

function RoomWorkspaceSectionComponent({
  onAwayRoom,
  onRetryRecovery,
  activeSession,
  statusMessage,
  workspaceViewModel,
  roomSnapshot,
  initialRoomId,
  currentTrack,
  currentPlaybackPositionRef,
  canControlPlayback,
  canDeleteRoom,
  canReorderQueue,
  uploads,
  playlists,
  workspaceEntryHref,
  authEntryHref,
  isNavigatingRoomExit,
  isRecoveringRoom,
  roomActions,
  clipboardActions,
  onPlayQueueItem,
  onPlayTrack,
  onTabChange,
  onSeek,
  socket
}: RoomWorkspaceSectionProps) {
  const roomType = roomSnapshot?.room.roomType;
  const isHostControlledRoom = roomType === "request" || roomType === "radio";
  const isRoomHost = !!activeSession && roomSnapshot?.room.hostId === activeSession.userId;

  return (
    <RoomWorkspace
      activeSession={activeSession}
      statusMessage={statusMessage}
      statusTone={workspaceViewModel.statusTone}
      roomSnapshot={roomSnapshot}
      roomId={roomSnapshot?.room.id ?? initialRoomId}
      currentTrack={currentTrack}
      currentPlaybackPositionRef={currentPlaybackPositionRef}
      canControlPlayback={canControlPlayback}
      canDeleteRoom={canDeleteRoom}
      canDisbandRoom={workspaceViewModel.canDisbandRoom}
      playlists={playlists}
      onLoadPlaylistIntoRoom={roomActions.loadPlaylistIntoRoom}
      onImportNeteaseTrack={uploads.handleNeteaseTrackImport}
      onImportQqMusicTrack={uploads.handleQqMusicTrackImport}
      onImportBilibiliTrack={uploads.handleBilibiliTrackImport}
      onImportNeteaseTracks={uploads.handleNeteaseTrackImports}
      onImportQqMusicTracks={uploads.handleQqMusicTrackImports}
      onImportBilibiliTracks={uploads.handleBilibiliTrackImports}
      onUpdateRoom={roomActions.updateRoom}
      onUpdateMemberPermissions={roomActions.updateMemberPermissions}
      onRemoveMember={roomActions.removeMember}
      onDeletePlaylist={roomActions.deletePlaylist}
      workspaceEntryHref={workspaceEntryHref}
      authEntryHref={authEntryHref}
      showRoomTransitionState={workspaceViewModel.showRoomTransitionState}
      isNavigatingRoomExit={isNavigatingRoomExit}
      isRecoveringRoom={isRecoveringRoom}
      isRoomTransitionPending={workspaceViewModel.isRoomTransitionPending}
      onClearIdentity={roomActions.handleClearIdentity}
      onRetryRecovery={onRetryRecovery}
      onCopyJoinCode={clipboardActions.handleCopyJoinCode}
      onShareRoom={clipboardActions.handleShareRoom}
      onAwayRoom={onAwayRoom}
      onLeaveRoom={roomActions.handleLeaveRoomAction}
      onDeleteRoom={roomActions.handleDeleteRoomAction}
      onAddToQueue={roomActions.addToQueue}
      onBatchAddToQueue={roomActions.batchAddToQueue}
      canReorderQueue={isHostControlledRoom ? isRoomHost : canReorderQueue}
      canRemoveQueue={isHostControlledRoom ? isRoomHost : !!activeSession && canReorderQueue}
      onPlayQueueItem={onPlayQueueItem}
      onPlayNextQueueItem={roomActions.setNextQueueItem}
      onRemoveQueueItem={roomActions.removeQueueItem}
      onRemoveQueueItems={roomActions.removeQueueItems}
      onReorderQueue={roomActions.reorderQueue}
      onReorderTracks={roomActions.reorderTracks}
      onDeleteTrack={roomActions.deleteTrack}
      onDeleteTracks={roomActions.deleteTracks}
      onPlayTrack={onPlayTrack}
      onRefreshRoom={roomActions.refreshRoomSnapshot}
      onTabChange={onTabChange}
      onSeek={onSeek}
      socket={socket}
    />
  );
}

export const RoomWorkspaceSection = memo(RoomWorkspaceSectionComponent);
