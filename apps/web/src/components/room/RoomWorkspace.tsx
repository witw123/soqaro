"use client";

import { memo } from "react";
import type {
  AuthSession,
  BilibiliTrackCandidate,
  NeteaseTrackCandidate,
  Playlist,
  RoomMemberPermissions,
  RoomSnapshot,
  QqMusicTrackCandidate,
  TrackMeta,
  UpdateRoomRequest
} from "@soqaro/shared";
import type { RoomSocket } from "@/lib/network/ws-client";
import { EmptyRoomState, RoomTransitionState } from "@/components/room/RoomPageStates";
import { RoomDashboardView } from "@/components/room/RoomDashboardView";
import { RequestRoomView } from "@/components/room/RequestRoomView";
import { RadioRoomView } from "@/components/room/RadioRoomView";
import { AppSidebar } from "@/components/shell";

type RoomWorkspaceProps = {
  activeSession: AuthSession | null;
  statusMessage: string;
  statusTone: string;
  roomSnapshot: RoomSnapshot | null;
  roomId: string | null;
  currentTrack: TrackMeta | null;
  currentPlaybackPositionRef?: React.MutableRefObject<number>;
  canControlPlayback: boolean;
  canDeleteRoom: boolean;
  canDisbandRoom: boolean;
  playlists: Playlist[];
  onLoadPlaylistIntoRoom: (playlistId: string) => Promise<void>;
  onImportNeteaseTrack: (track: NeteaseTrackCandidate) => Promise<void>;
  onImportQqMusicTrack: (track: QqMusicTrackCandidate) => Promise<void>;
  onImportBilibiliTrack?: (track: BilibiliTrackCandidate) => Promise<void>;
  onImportNeteaseTracks: (tracks: NeteaseTrackCandidate[]) => Promise<void>;
  onImportQqMusicTracks: (tracks: QqMusicTrackCandidate[]) => Promise<void>;
  onImportBilibiliTracks?: (tracks: BilibiliTrackCandidate[]) => Promise<void>;
  onUpdateRoom: (input: UpdateRoomRequest) => Promise<boolean>;
  onUpdateMemberPermissions: (memberId: string, permissions: RoomMemberPermissions) => Promise<boolean>;
  onRemoveMember: (memberId: string) => Promise<boolean>;
  onDeletePlaylist: (playlistId: string) => Promise<void>;
  workspaceEntryHref: string;
  authEntryHref: string;
  showRoomTransitionState: boolean;
  isNavigatingRoomExit: boolean;
  isRecoveringRoom: boolean;
  isRoomTransitionPending: boolean;
  onClearIdentity: () => void;
  onCopyJoinCode: () => Promise<void>;
  onShareRoom: () => Promise<void>;
  onAwayRoom: () => void;
  onLeaveRoom: () => void;
  onDeleteRoom: () => void;
  onAddToQueue: (trackId: string) => Promise<unknown>;
  canReorderQueue: boolean;
  canRemoveQueue: boolean;
  onPlayQueueItem: (queueItemId: string) => Promise<void>;
  onPlayNextQueueItem: (queueItemId: string) => Promise<void>;
  onRemoveQueueItem: (queueItemId: string) => Promise<void>;
  onReorderQueue: (queueItemIds: string[]) => Promise<void>;
  onReorderTracks?: (trackIds: string[]) => Promise<void>;
  onDeleteTrack: (trackId: string) => Promise<void>;
  onDeleteTracks?: (trackIds: string[]) => Promise<unknown>;
  onBatchAddToQueue?: (trackIds: string[]) => Promise<unknown>;
  onRemoveQueueItems?: (queueItemIds: string[]) => Promise<void>;
  onPlayTrack: (trackId: string) => Promise<void>;
  onRefreshRoom: () => Promise<RoomSnapshot | null>;
  onRetryRecovery?: () => void;
  onTabChange: (tab: "library" | "search" | "local" | "members") => void;
  onSeek: (positionMs: number) => void;
  socket: RoomSocket | null;
};

function RoomWorkspaceBase({
  activeSession,
  statusMessage,
  statusTone,
  roomSnapshot,
  roomId,
  currentTrack,
  canControlPlayback,
  canDeleteRoom,
  canDisbandRoom,
  playlists,
  onLoadPlaylistIntoRoom,
  onImportNeteaseTrack,
  onImportQqMusicTrack,
  onImportBilibiliTrack,
  onImportNeteaseTracks,
  onImportQqMusicTracks,
  onImportBilibiliTracks,
  onUpdateRoom,
  onUpdateMemberPermissions,
  onRemoveMember,
  onDeletePlaylist,
  workspaceEntryHref,
  authEntryHref,
  showRoomTransitionState,
  isNavigatingRoomExit,
  isRecoveringRoom,
  isRoomTransitionPending,
  onClearIdentity,
  onCopyJoinCode,
  onShareRoom,
  onAwayRoom,
  onLeaveRoom,
  onDeleteRoom,
  onAddToQueue,
  canReorderQueue,
  canRemoveQueue,
  onPlayQueueItem,
  onPlayNextQueueItem,
  onRemoveQueueItem,
  onReorderQueue,
  onReorderTracks,
  onDeleteTrack,
  onDeleteTracks,
  onBatchAddToQueue,
  onRemoveQueueItems,
  onPlayTrack,
  onRefreshRoom,
  onRetryRecovery,
  onTabChange,
  onSeek,
  currentPlaybackPositionRef,
  socket
}: RoomWorkspaceProps) {
  const playback = roomSnapshot?.room.playback;
  const host = roomSnapshot?.room.members.find((member) => member.role === "host");
  const isPlaying = playback?.status === "playing";
  const currentTrackDuration = currentTrack?.durationMs ?? 0;
  const RoomView =
    roomSnapshot?.room.roomType === "request"
      ? RequestRoomView
      : roomSnapshot?.room.roomType === "radio"
        ? RadioRoomView
        : RoomDashboardView;

  return (
    <main
      className="relative box-border flex h-[calc(100*var(--app-dvh))] max-h-[calc(100*var(--app-dvh))] min-h-0 flex-col overflow-hidden bg-background pb-[var(--room-mobile-bottom-inset)] md:pl-60 lg:pb-[var(--room-desktop-bottom-inset)]"
      data-custom-layout-room-host="true"
    >
      <div className="hidden md:contents">
        <AppSidebar
          hasBottomPlayer
          compactMobile
          roomId={roomId}
          onAwayRoom={onAwayRoom}
        />
      </div>

      {roomSnapshot && statusMessage ? (
        <div
          className="pointer-events-none fixed left-1/2 top-[calc(env(safe-area-inset-top)+5rem)] z-50 w-fit max-w-[calc(100dvw-1rem)] -translate-x-1/2 px-0 sm:top-20"
          aria-live="polite"
        >
          <div
            key={statusMessage}
            data-testid="room-status-message"
            className={`pointer-events-auto w-fit max-w-full break-words whitespace-normal rounded-2xl px-4 py-2.5 text-center text-sm font-medium shadow-xl backdrop-blur-md transition-[background-color,border-color,color,box-shadow,opacity,transform] duration-200 ease-out animate-slide-up ${
              statusTone === "warning"
                ? "border border-red-500/20 bg-red-500/10 text-red-400"
                : statusTone === "success"
                  ? "border border-green-500/20 bg-green-500/10 text-green-400"
                  : "border border-surface-border bg-surface/80 text-foreground"
            }`}
          >
            {statusMessage}
          </div>
        </div>
      ) : null}

      <div
        className="relative min-h-0 flex-1 overflow-hidden bg-background animate-in fade-in duration-[250ms] ease-out motion-reduce:animate-none"
        data-room-shell-viewport="true"
      >
        <div className="h-full min-h-0 w-full">
          {roomSnapshot ? (
            <RoomView
              roomSnapshot={roomSnapshot}
              currentTrack={currentTrack}
              currentTrackDuration={currentTrackDuration}
              currentPlaybackPositionRef={currentPlaybackPositionRef}
              isPlaying={isPlaying}
              activeSession={activeSession}
              host={host}
              canControlPlayback={canControlPlayback}
              canDeleteRoom={canDeleteRoom}
              canDisbandRoom={canDisbandRoom}
              playlists={playlists}
              onLoadPlaylistIntoRoom={onLoadPlaylistIntoRoom}
              onImportNeteaseTrack={onImportNeteaseTrack}
              onImportQqMusicTrack={onImportQqMusicTrack}
              onImportBilibiliTrack={onImportBilibiliTrack}
              onImportNeteaseTracks={onImportNeteaseTracks}
              onImportQqMusicTracks={onImportQqMusicTracks}
              onImportBilibiliTracks={onImportBilibiliTracks}
              onUpdateRoom={onUpdateRoom}
              onUpdateMemberPermissions={onUpdateMemberPermissions}
              onRemoveMember={onRemoveMember}
              onDeletePlaylist={onDeletePlaylist}
              onCopyJoinCode={onCopyJoinCode}
              onShareRoom={onShareRoom}
              onAwayRoom={onAwayRoom}
              onLeaveRoom={onLeaveRoom}
              onDeleteRoom={onDeleteRoom}
              onAddToQueue={onAddToQueue}
              onBatchAddToQueue={onBatchAddToQueue}
              canReorderQueue={canReorderQueue}
              canRemoveQueue={canRemoveQueue}
              onPlayQueueItem={onPlayQueueItem}
              onPlayNextQueueItem={onPlayNextQueueItem}
              onRemoveQueueItem={onRemoveQueueItem}
              onRemoveQueueItems={onRemoveQueueItems}
              onReorderQueue={onReorderQueue}
              onReorderTracks={onReorderTracks}
              onDeleteTrack={onDeleteTrack}
              onDeleteTracks={onDeleteTracks}
              onPlayTrack={onPlayTrack}
              onRefreshRoom={onRefreshRoom}
              socket={socket}
              onTabChange={onTabChange}
              onSeek={onSeek}
            />
          ) : showRoomTransitionState ? (
            <RoomTransitionState
              isNavigatingRoomExit={isNavigatingRoomExit}
              isRecoveringRoom={isRecoveringRoom || isRoomTransitionPending}
            />
          ) : (
            <EmptyRoomState
              activeSession={activeSession}
              workspaceEntryHref={workspaceEntryHref}
              authEntryHref={authEntryHref}
              onClearIdentity={onClearIdentity}
              onRetryRecovery={onRetryRecovery}
            />
          )}
        </div>
      </div>
    </main>
  );
}

export const RoomWorkspace = memo(RoomWorkspaceBase);
