"use client";

import { useMemo } from "react";
import type { RoomSnapshot } from "@soqaro/shared";
import { dedupeRoomMembers } from "../member-data";

export type UseRoomDerivedStateInput = {
  roomSnapshot: RoomSnapshot | null;
  canDeleteRoom: boolean;
  statusMessage: string;
  workspaceOnly: boolean;
  initialRoomId: string | null;
  activeSessionUserId?: string;
  suppressRoomRecovery: boolean;
  isNavigatingRoomExit: boolean;
  isRecoveringRoom: boolean;
};

export function useRoomDerivedState({
  roomSnapshot,
  canDeleteRoom,
  statusMessage,
  workspaceOnly,
  initialRoomId,
  activeSessionUserId,
  suppressRoomRecovery,
  isNavigatingRoomExit,
  isRecoveringRoom
}: UseRoomDerivedStateInput) {
  const roomMembers = useMemo(
    () => (roomSnapshot ? dedupeRoomMembers(roomSnapshot.room.members) : null),
    [roomSnapshot]
  );
  const host = roomMembers?.find((member) => member.role === "host");
  const canDisbandRoom = Boolean(roomSnapshot && canDeleteRoom);

  const statusTone: "warning" | "success" | "neutral" =
    statusMessage.includes("失败") || statusMessage.includes("不可用")
      ? "warning"
      : statusMessage.includes("已")
        ? "success"
        : "neutral";

  const isRoomTransitionPending =
    workspaceOnly &&
    Boolean(initialRoomId) &&
    Boolean(activeSessionUserId) &&
    !suppressRoomRecovery &&
    !roomSnapshot;

  const showRoomTransitionState =
    isNavigatingRoomExit || isRecoveringRoom || isRoomTransitionPending;

  return {
    host,
    canDisbandRoom,
    statusTone,
    isRoomTransitionPending,
    showRoomTransitionState
  };
}
