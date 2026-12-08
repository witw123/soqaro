"use client";

import {
  useCallback,
  useEffect,
  useRef,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction
} from "react";
import {
  errorCodes,
  type AuthSession,
  type ErrorCode,
  type RoomSnapshot
} from "@soqaro/shared";
import type { Route } from "next";
import { toUserFacingError } from "@/lib/domain/soqaro-ui";
import { SoqaroApiError, soqaroApi } from "@/lib/network/soqaro-api";
import type { RoomSnapshotResyncReason } from "@/features/room/room-snapshot-resync";
import type { RoomStateEvent } from "@/features/room/room-state-reducer";

type RoomRouter = {
  push: (href: Route) => void;
  replace: (href: Route) => void;
};

export function shouldRedirectRoomRouteToAuth(input: {
  workspaceOnly: boolean;
  initialRoomId: string | null;
  hydrated: boolean;
  hasActiveSession: boolean;
  hasStoredSession: boolean;
  isNavigatingRoomExit: boolean;
  suppressRoomRecovery: boolean;
}) {
  return (
    input.workspaceOnly &&
    Boolean(input.initialRoomId) &&
    input.hydrated &&
    !input.hasActiveSession &&
    !input.hasStoredSession &&
    !input.isNavigatingRoomExit &&
    !input.suppressRoomRecovery
  );
}

const terminalRecoveryErrorCodes = new Set<ErrorCode>([
  errorCodes.roomNotFound,
  errorCodes.roomClosed,
  errorCodes.unauthorized,
  errorCodes.unauthorizedRoomAction,
  errorCodes.invalidCredentials
]);

export function shouldSuppressRoomRecoveryAfterFailure(input: {
  cancelled: boolean;
  error?: unknown;
  hasExistingSnapshot?: boolean;
}) {
  if (input.cancelled) {
    return false;
  }
  if (input.error instanceof SoqaroApiError && input.error.code) {
    return terminalRecoveryErrorCodes.has(input.error.code);
  }
  return !input.hasExistingSnapshot && input.error === undefined;
}

export function resetInitialRoomRecoveryAttemptOnCancellation(input: {
  completed: boolean;
  recoveryKey: string;
  initialRecoveryAttemptRef: MutableRefObject<string | null> | { current: string | null };
}) {
  if (!input.completed && input.initialRecoveryAttemptRef.current === input.recoveryKey) {
    input.initialRecoveryAttemptRef.current = null;
  }
}

export function useRoomRuntimeLifecycle(input: {
  workspaceOnly: boolean;
  initialRoomId: string | null;
  hydrated: boolean;
  authEntryHref: string;
  router: RoomRouter;
  lastRoomStorageKey: string;
  activeSession: AuthSession | null;
  hasStoredSession: boolean;
  roomSnapshot: RoomSnapshot | null;
  currentRoomRef: MutableRefObject<RoomSnapshot | null>;
  activeRouteRoomIdRef: MutableRefObject<string | null>;
  resubscribeRoomRef: MutableRefObject<(() => void) | null>;
  initialRecoveryAttemptRef: MutableRefObject<string | null>;
  previousInitialRoomIdRef: MutableRefObject<string | null>;
  resetPlayerSurfaceRef: MutableRefObject<() => void>;
  requestRoomSnapshotResync: (
    reason: RoomSnapshotResyncReason,
    roomId?: string | null
  ) => Promise<void>;
  emitPresence: () => void;
  suppressRoomRecovery: boolean;
  setSuppressRoomRecovery: Dispatch<SetStateAction<boolean>>;
  setIsRecoveringRoom: Dispatch<SetStateAction<boolean>>;
  isNavigatingRoomExit: boolean;
  setIsNavigatingRoomExit: Dispatch<SetStateAction<boolean>>;
  dispatchRoomStateEvent: Dispatch<RoomStateEvent>;
  refreshSession: () => Promise<unknown>;
  refreshPlaylists: () => Promise<void>;
  setStatusMessage: (value: string) => void;
}) {
  const {
    activeRouteRoomIdRef,
    activeSession,
    authEntryHref,
    currentRoomRef,
    dispatchRoomStateEvent,
    emitPresence,
    hasStoredSession,
    hydrated,
    initialRecoveryAttemptRef,
    initialRoomId,
    isNavigatingRoomExit,
    lastRoomStorageKey,
    previousInitialRoomIdRef,
    resubscribeRoomRef,
    refreshPlaylists,
    refreshSession,
    requestRoomSnapshotResync,
    resetPlayerSurfaceRef,
    roomSnapshot,
    router,
    setIsNavigatingRoomExit,
    setIsRecoveringRoom,
    setStatusMessage,
    setSuppressRoomRecovery,
    suppressRoomRecovery,
    workspaceOnly
  } = input;
  const lastPageResumeRecoveryAtRef = useRef(0);

  useEffect(() => {
    if (!activeSession) {
      return;
    }

    void refreshSession();
  }, [activeSession, refreshSession]);

  useEffect(() => {
    if (
      !shouldRedirectRoomRouteToAuth({
        workspaceOnly,
        initialRoomId,
        hydrated,
        hasActiveSession: Boolean(activeSession),
        hasStoredSession,
        isNavigatingRoomExit,
        suppressRoomRecovery
      })
    ) {
      return;
    }

    router.replace(authEntryHref as Route);
  }, [
    workspaceOnly,
    initialRoomId,
    hydrated,
    activeSession,
    hasStoredSession,
    isNavigatingRoomExit,
    suppressRoomRecovery,
    router,
    authEntryHref
  ]);

  const activeSessionUserId = activeSession?.userId ?? null;

  useEffect(() => {
    if (!activeSessionUserId) {
      return;
    }

    void refreshPlaylists();
  }, [activeSessionUserId, refreshPlaylists]);

  useEffect(() => {
    const recoverRealtimeSession = () => {
      const now = Date.now();
      if (now - lastPageResumeRecoveryAtRef.current < 1_500) {
        return;
      }
      lastPageResumeRecoveryAtRef.current = now;
      resubscribeRoomRef.current?.();
      emitPresence();
      void requestRoomSnapshotResync(
        "visibility-visible",
        currentRoomRef.current?.room.id ?? null
      );
    };

    const handlePageVisible = () => {
      if (document.hidden) return;
      recoverRealtimeSession();
    };

    const handleNetworkOnline = () => {
      recoverRealtimeSession();
    };

    document.addEventListener("visibilitychange", handlePageVisible);
    window.addEventListener("pageshow", handlePageVisible);
    window.addEventListener("focus", handlePageVisible);
    window.addEventListener("online", handleNetworkOnline);
    return () => {
      document.removeEventListener("visibilitychange", handlePageVisible);
      window.removeEventListener("pageshow", handlePageVisible);
      window.removeEventListener("focus", handlePageVisible);
      window.removeEventListener("online", handleNetworkOnline);
    };
  }, [currentRoomRef, emitPresence, requestRoomSnapshotResync, resubscribeRoomRef]);

  useEffect(() => {
    if (
      suppressRoomRecovery ||
      !workspaceOnly ||
      !initialRoomId ||
      !hydrated ||
      !activeSessionUserId ||
      isNavigatingRoomExit
    ) {
      return;
    }

    const recoveryKey = `${activeSessionUserId}:${initialRoomId}`;
    if (initialRecoveryAttemptRef.current === recoveryKey) {
      return;
    }
    initialRecoveryAttemptRef.current = recoveryKey;

    const existingSnapshot =
      currentRoomRef.current?.room.id === initialRoomId ? currentRoomRef.current : null;
    const hasFullExistingSnapshot = Boolean(
      existingSnapshot && (existingSnapshot.room.roomRevision ?? 0) > 0
    );

    let cancelled = false;
    let completed = false;
    setIsRecoveringRoom(true);

    const recoverOnce = async (): Promise<"recovered" | "missing"> => {
      let joinError: unknown = null;
      if (!hasFullExistingSnapshot) {
        try {
          await soqaroApi.joinRoom(initialRoomId);
        } catch (error) {
          joinError = error;
        }
      }

      const sinceRevision =
        hasFullExistingSnapshot && existingSnapshot
          ? (existingSnapshot.room.roomRevision ?? 0)
          : 0;
      const sync = await soqaroApi.syncRoom(initialRoomId, sinceRevision);
      if (sync.roomDeleted) {
        return "missing";
      }

      if (sync.unchanged && hasFullExistingSnapshot && existingSnapshot) {
        if (cancelled) return "recovered";
        setStatusMessage(`已进入房间 ${existingSnapshot.room.joinCode}。`);
        await refreshPlaylists();
        return "recovered";
      }

      const snapshot = sync.snapshot;
      if (
        joinError &&
        (!snapshot || !snapshot.room.members.some((member) => member.id === activeSessionUserId))
      ) {
        throw joinError;
      }
      if (!snapshot) {
        return "missing";
      }
      if (cancelled) {
        return "recovered";
      }

      dispatchRoomStateEvent({
        type: "recover-snapshot",
        snapshot
      });
      setStatusMessage(`已进入房间 ${snapshot.room.joinCode}。`);
      await refreshPlaylists();
      return "recovered";
    };

    void (async () => {
      try {
        const outcome = await recoverOnce().catch(async (firstError) => {
          if (
            cancelled ||
            hasFullExistingSnapshot ||
            shouldSuppressRoomRecoveryAfterFailure({
              cancelled,
              error: firstError,
              hasExistingSnapshot: hasFullExistingSnapshot
            })
          ) {
            throw firstError;
          }
          await new Promise<void>((resolve) => window.setTimeout(resolve, 250));
          if (cancelled) {
            throw firstError;
          }
          return recoverOnce();
        });

        if (outcome === "missing" && !cancelled) {
          setSuppressRoomRecovery(true);
          setStatusMessage("未找到可恢复的房间状态，请返回音乐房重新创建或加入房间。");
        }
      } catch (error) {
        if (cancelled) return;
        if (hasFullExistingSnapshot) {
          setStatusMessage(toUserFacingError(error));
        } else {
          setSuppressRoomRecovery(true);
          setStatusMessage(
            shouldSuppressRoomRecoveryAfterFailure({
              cancelled,
              error,
              hasExistingSnapshot: false
            })
              ? "未找到可恢复的房间状态，请返回音乐房重新创建或加入房间。"
              : toUserFacingError(error)
          );
        }
      } finally {
        completed = true;
        if (!cancelled) {
          setIsRecoveringRoom(false);
        }
      }
    })();

    return () => {
      cancelled = true;
      resetInitialRoomRecoveryAttemptOnCancellation({
        completed,
        recoveryKey,
        initialRecoveryAttemptRef
      });
    };
  }, [
    workspaceOnly,
    initialRoomId,
    hydrated,
    activeSessionUserId,
    suppressRoomRecovery,
    isNavigatingRoomExit,
    currentRoomRef,
    refreshPlaylists,
    dispatchRoomStateEvent,
    setIsRecoveringRoom,
    setSuppressRoomRecovery,
    setStatusMessage,
    initialRecoveryAttemptRef
  ]);

  useEffect(() => {
    activeRouteRoomIdRef.current = initialRoomId;

    if (!workspaceOnly || !initialRoomId) {
      previousInitialRoomIdRef.current = initialRoomId;
      return;
    }

    if (previousInitialRoomIdRef.current === initialRoomId) {
      return;
    }

    previousInitialRoomIdRef.current = initialRoomId;
    initialRecoveryAttemptRef.current = null;
    setSuppressRoomRecovery(false);
    setIsRecoveringRoom(false);
    setIsNavigatingRoomExit(false);
    resetPlayerSurfaceRef.current();

    if (roomSnapshot?.room.id && roomSnapshot.room.id !== initialRoomId) {
      dispatchRoomStateEvent({ type: "local-reset" });
    }
  }, [
    dispatchRoomStateEvent,
    workspaceOnly,
    initialRoomId,
    roomSnapshot?.room.id,
    setIsNavigatingRoomExit,
    setIsRecoveringRoom,
    setSuppressRoomRecovery,
    activeRouteRoomIdRef,
    previousInitialRoomIdRef,
    initialRecoveryAttemptRef,
    resetPlayerSurfaceRef
  ]);

  useEffect(() => {
    if (!roomSnapshot?.room.id) {
      return;
    }

    window.localStorage.setItem(lastRoomStorageKey, roomSnapshot.room.id);
  }, [roomSnapshot?.room.id, lastRoomStorageKey]);

  const retryRoomRecovery = useCallback(() => {
    initialRecoveryAttemptRef.current = null;
    setSuppressRoomRecovery(false);
    setStatusMessage("");
  }, [initialRecoveryAttemptRef, setSuppressRoomRecovery, setStatusMessage]);

  return { retryRoomRecovery };
}
