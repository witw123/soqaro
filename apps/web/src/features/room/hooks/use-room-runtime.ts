"use client";

import {
  useCallback,
  useEffect,
  useRef,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction
} from "react";
import type { AuthSession, RoomSnapshot } from "@soqaro/shared";
import type { Route } from "next";
import type { RoomSocket } from "@/lib/network/ws-client";
import type { RoomStateEvent } from "@/features/room/room-state-reducer";
import {
  createRoomSnapshotResyncController,
  type RoomSnapshotResyncReason
} from "@/features/room/room-snapshot-resync";
import { soqaroApi } from "@/lib/network/soqaro-api";
import { toUserFacingError } from "@/lib/domain/soqaro-ui";
import { clearAwayRoomId } from "@/lib/domain/away-room";
import { closeDesktopLyricsNative } from "@/features/playback/desktop-lyrics-context";
import {
  createRoomRealtimeRuntime,
  useRoomRealtimeConnection
} from "./use-room-realtime-connection";
import { useRoomRuntimeMutableState } from "./use-room-runtime-mutable-state";
import { useRoomRuntimeLifecycle } from "./use-room-runtime-lifecycle";

export {
  resetInitialRoomRecoveryAttemptOnCancellation,
  shouldRedirectRoomRouteToAuth,
  shouldSuppressRoomRecoveryAfterFailure
} from "./use-room-runtime-lifecycle";

export function buildRoomExitHref(input: {
  activeSession: Pick<AuthSession, "userId"> | null | undefined;
  workspaceEntryHref: string;
  authEntryHref: string;
}) {
  return input.activeSession ? input.workspaceEntryHref : input.authEntryHref;
}

type RoomRouter = {
  push: (href: Route) => void;
  replace: (href: Route) => void;
};

type UseRoomRuntimeInput = {
  workspaceOnly: boolean;
  initialRoomId: string | null;
  hydrated: boolean;
  authEntryHref: string;
  workspaceEntryHref: string;
  router: RoomRouter;
  lastRoomStorageKey: string;
  activeSession: AuthSession | null;
  hasStoredSession: boolean;
  activeSessionRef: MutableRefObject<AuthSession | null>;
  refreshSession: () => Promise<unknown>;
  roomSnapshot: RoomSnapshot | null;
  dispatchRoomStateEvent: Dispatch<RoomStateEvent>;
  currentRoomRef: MutableRefObject<RoomSnapshot | null>;
  suppressRoomRecovery: boolean;
  setSuppressRoomRecovery: Dispatch<SetStateAction<boolean>>;
  setIsRecoveringRoom: Dispatch<SetStateAction<boolean>>;
  isNavigatingRoomExit: boolean;
  setIsNavigatingRoomExit: Dispatch<SetStateAction<boolean>>;
  socketRef: MutableRefObject<RoomSocket | null>;
  resetPlayerSurface: () => void;
  setStatusMessage: (value: string) => void;
  statusMessage: string;
  refreshPlaylists: () => Promise<void>;
};

type UseRoomRuntimeResult = {
  retryRoomRecovery: () => void;
};

export function shouldStartRoomRealtimeRuntime(input: {
  roomId: string | null | undefined;
  hydrated: boolean;
}) {
  return Boolean(input.roomId && input.hydrated);
}

export function useRoomRuntime({
  workspaceOnly,
  initialRoomId,
  hydrated,
  authEntryHref,
  workspaceEntryHref,
  router,
  lastRoomStorageKey,
  activeSession,
  hasStoredSession,
  activeSessionRef,
  refreshSession,
  roomSnapshot,
  dispatchRoomStateEvent,
  currentRoomRef,
  suppressRoomRecovery,
  setSuppressRoomRecovery,
  setIsRecoveringRoom,
  isNavigatingRoomExit,
  setIsNavigatingRoomExit,
  socketRef,
  resetPlayerSurface,
  setStatusMessage,
  statusMessage,
  refreshPlaylists
}: UseRoomRuntimeInput): UseRoomRuntimeResult {
  const {
    initialRecoveryAttemptRef,
    previousInitialRoomIdRef,
    activeRouteRoomIdRef,
    resubscribeRoomRef,
    lastRealtimeRoomEventAtRef,
    resetPlayerSurfaceRef
  } = useRoomRuntimeMutableState({
    initialRoomId,
    roomSnapshot,
    currentRoomRef,
    activeSession,
    activeSessionRef,
    resetPlayerSurface
  });

  const exitCurrentRoomRef = useRef<(message: string) => void>(() => undefined);

  const roomSnapshotResyncController = useRef(
    createRoomSnapshotResyncController({
      loadSnapshot: async (roomId) => {
        const current = currentRoomRef.current;
        const canUseIncrementalSync =
          current?.room.id === roomId && current.tracks.length > 0;
        const sinceRevision = canUseIncrementalSync
          ? (current.room.roomRevision ?? 0)
          : 0;
        const sync = await soqaroApi.syncRoom(roomId, sinceRevision);
        if (sync.roomDeleted) {
          exitCurrentRoomRef.current("这个房间已被删除。");
          throw new Error(`Room not found: ${roomId}`);
        }
        if (sync.unchanged && current?.room.id === roomId && current.tracks.length > 0) {
          return current;
        }
        return sync.snapshot ?? soqaroApi.getRoom(roomId);
      },
      applySnapshot: (_roomId, snapshot) => {
        if (activeRouteRoomIdRef.current && snapshot.room.id !== activeRouteRoomIdRef.current) {
          return;
        }
        dispatchRoomStateEvent({
          type: "recover-snapshot",
          snapshot
        });
      },
      onError: (_roomId, _reason, error) => {
        const rawMessage = error instanceof Error ? error.message.toLowerCase() : "";
        const userFacingMessage = toUserFacingError(error);
        if (
          rawMessage.includes("room not found") ||
          userFacingMessage.includes("房间不存在或已经被删除")
        ) {
          exitCurrentRoomRef.current("这个房间已被删除。");
        }
      }
    })
  ).current;

  const exitCurrentRoom = useCallback(
    (message: string) => {
      setStatusMessage(message);
      setIsNavigatingRoomExit(true);
      try {
        window.localStorage.removeItem(lastRoomStorageKey);
        window.sessionStorage.removeItem("soqaro-pending-room-snapshot");
      } catch {
        // Ignore storage errors in restricted WebView environments
      }
      clearAwayRoomId();
      resetPlayerSurfaceRef.current();
      closeDesktopLyricsNative();
      dispatchRoomStateEvent({ type: "local-reset" });
      router.replace(
        buildRoomExitHref({
          activeSession,
          workspaceEntryHref,
          authEntryHref
        }) as Route
      );
    },
    [
      activeSession,
      authEntryHref,
      dispatchRoomStateEvent,
      lastRoomStorageKey,
      resetPlayerSurfaceRef,
      router,
      setIsNavigatingRoomExit,
      setStatusMessage,
      workspaceEntryHref
    ]
  );
  exitCurrentRoomRef.current = exitCurrentRoom;

  const requestRoomSnapshotResync = useCallback(
    async (reason: RoomSnapshotResyncReason, roomId?: string | null) => {
      const targetRoomId = roomId ?? currentRoomRef.current?.room.id ?? initialRoomId;
      if (!targetRoomId) {
        return;
      }
      try {
        await roomSnapshotResyncController.request(targetRoomId, reason);
      } catch {
        // Handled by controller onError
      }
    },
    [currentRoomRef, initialRoomId, roomSnapshotResyncController]
  );

  const requestRoomSnapshotResyncRef = useRef(requestRoomSnapshotResync);
  useEffect(() => {
    requestRoomSnapshotResyncRef.current = requestRoomSnapshotResync;
  }, [requestRoomSnapshotResync]);

  const {
    emitPresence,
    startPresenceHeartbeat,
    stopPresenceHeartbeat
  } = useRoomRealtimeConnection({
    roomSnapshot,
    initialRoomId,
    hydrated,
    activeSession,
    activeSessionRef,
    currentRoomRef,
    activeRouteRoomIdRef,
    socketRef,
    isNavigatingRoomExit,
    lastRealtimeRoomEventAtRef,
    resubscribeRoomRef,
    requestRoomSnapshotResync
  });
  const startPresenceHeartbeatRef = useRef(startPresenceHeartbeat);
  startPresenceHeartbeatRef.current = startPresenceHeartbeat;

  const { retryRoomRecovery } = useRoomRuntimeLifecycle({
    workspaceOnly,
    initialRoomId,
    hydrated,
    authEntryHref,
    router,
    lastRoomStorageKey,
    activeSession,
    hasStoredSession,
    roomSnapshot,
    currentRoomRef,
    activeRouteRoomIdRef,
    resubscribeRoomRef,
    initialRecoveryAttemptRef,
    previousInitialRoomIdRef,
    resetPlayerSurfaceRef,
    requestRoomSnapshotResync,
    emitPresence,
    suppressRoomRecovery,
    setSuppressRoomRecovery,
    setIsRecoveringRoom,
    isNavigatingRoomExit,
    setIsNavigatingRoomExit,
    dispatchRoomStateEvent,
    refreshSession,
    refreshPlaylists,
    setStatusMessage
  });

  useEffect(() => {
    if (!statusMessage) {
      return;
    }
    const timer = window.setTimeout(() => {
      setStatusMessage("");
    }, 4_000);
    return () => window.clearTimeout(timer);
  }, [setStatusMessage, statusMessage]);

  useEffect(() => {
    const activeRoomId = roomSnapshot?.room.id ?? null;
    if (!shouldStartRoomRealtimeRuntime({ roomId: activeRoomId, hydrated })) {
      return;
    }
    if (!activeRoomId) {
      return;
    }

    return createRoomRealtimeRuntime({
      roomId: activeRoomId,
      socketRef,
      currentRoomRef,
      resubscribeRoomRef,
      activeSessionRef,
      activeRouteRoomIdRef,
      requestRoomSnapshotResyncRef,
      lastRealtimeRoomEventAtRef,
      stopPresenceHeartbeat,
      dispatchRoomStateEvent,
      startPresenceHeartbeatRef,
      exitCurrentRoomRef
    });
  }, [
    roomSnapshot?.room.id,
    hydrated,
    activeSessionRef,
    activeRouteRoomIdRef,
    currentRoomRef,
    dispatchRoomStateEvent,
    lastRealtimeRoomEventAtRef,
    resubscribeRoomRef,
    socketRef,
    stopPresenceHeartbeat
  ]);

  return {
    retryRoomRecovery
  };
}
