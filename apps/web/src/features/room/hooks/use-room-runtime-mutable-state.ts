"use client";

import { useEffect, useRef, type MutableRefObject } from "react";
import type { AuthSession, RoomSnapshot } from "@soqaro/shared";

export function useRoomRuntimeMutableState(input: {
  initialRoomId: string | null;
  roomSnapshot: RoomSnapshot | null;
  currentRoomRef: MutableRefObject<RoomSnapshot | null>;
  activeSession: AuthSession | null;
  activeSessionRef: MutableRefObject<AuthSession | null>;
  resetPlayerSurface: () => void;
}) {
  const initialRecoveryAttemptRef = useRef<string | null>(null);
  const previousInitialRoomIdRef = useRef<string | null>(input.initialRoomId);
  const activeRouteRoomIdRef = useRef<string | null>(input.initialRoomId);
  const resubscribeRoomRef = useRef<(() => void) | null>(null);
  const lastRealtimeRoomEventAtRef = useRef<number>(Date.now());
  const resetPlayerSurfaceRef = useRef(input.resetPlayerSurface);

  useEffect(() => {
    input.activeSessionRef.current = input.activeSession;
  }, [input.activeSession, input.activeSessionRef]);

  useEffect(() => {
    input.currentRoomRef.current = input.roomSnapshot;
  }, [input.roomSnapshot, input.currentRoomRef]);

  useEffect(() => {
    resetPlayerSurfaceRef.current = input.resetPlayerSurface;
  }, [input.resetPlayerSurface]);

  return {
    initialRecoveryAttemptRef,
    previousInitialRoomIdRef,
    activeRouteRoomIdRef,
    resubscribeRoomRef,
    lastRealtimeRoomEventAtRef,
    resetPlayerSurfaceRef
  };
}
