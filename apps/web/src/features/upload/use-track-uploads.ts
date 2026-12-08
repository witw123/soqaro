"use client";

import { useRef, type Dispatch } from "react";
import type { AuthSession, RoomSnapshot } from "@soqaro/shared";
import type { RoomStateEvent } from "@/features/room/room-state-reducer";
import { useUploadPipelineActions } from "./use-upload-pipeline-actions";

export function useTrackUploads(options: {
  activeSession: AuthSession | null;
  roomSnapshot: RoomSnapshot | null;
  dispatchRoomStateEvent: Dispatch<RoomStateEvent>;
  setStatusMessage: (message: string) => void;
}) {
  const { activeSession, roomSnapshot, dispatchRoomStateEvent, setStatusMessage } = options;
  const inFlightKeysRef = useRef<Set<string>>(new Set());

  const {
    syncRoomSnapshot,
    handleNeteaseTrackImport,
    handleQqMusicTrackImport,
    handleBilibiliTrackImport,
    handleNeteaseTrackImports,
    handleQqMusicTrackImports,
    handleBilibiliTrackImports
  } = useUploadPipelineActions({
    activeSession,
    dispatchRoomStateEvent,
    inFlightKeysRef,
    roomSnapshot,
    setStatusMessage
  });

  return {
    handleNeteaseTrackImport,
    handleQqMusicTrackImport,
    handleBilibiliTrackImport,
    handleNeteaseTrackImports,
    handleQqMusicTrackImports,
    handleBilibiliTrackImports,
    syncRoomSnapshot
  };
}
