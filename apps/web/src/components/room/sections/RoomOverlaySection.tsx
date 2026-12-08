"use client";

import { memo } from "react";
import { KeyRound, RefreshCw } from "lucide-react";
import { isRoomLoginProvider, type AuthSession } from "@soqaro/shared";
import { AudioUnlockOverlay, MobileAppNavigation } from "@/components/shell";
import { RoomProviderLoginModal } from "@/components/room/RoomProviderLoginModal";
import {
  roomLoginProviderLabel,
  type RoomProviderAuthGuardState
} from "@/features/room/hooks/use-room-provider-auth-guard";
import type { RoomStreamError } from "@/features/room/hooks/use-room-direct-playback";

export type RoomOverlaySectionProps = {
  activeSession: AuthSession | null;
  audioBlockedOverlay: boolean;
  onUnlockAudio: () => void;
  onRetryPlayback: () => void;
  providerAuthGuard: RoomProviderAuthGuardState;
  streamError: RoomStreamError | null;
  isRoomAway: boolean;
  onAwayRoom: () => void;
  backgroundOnly?: boolean;
};

function RoomOverlaySectionComponent({
  activeSession,
  audioBlockedOverlay,
  onUnlockAudio,
  onRetryPlayback,
  providerAuthGuard,
  streamError,
  isRoomAway,
  onAwayRoom,
  backgroundOnly = false
}: RoomOverlaySectionProps) {
  const {
    missingProviders,
    modalOpen,
    focusedProvider,
    openLoginModal,
    dismissLoginModal,
    handleProviderConnected
  } = providerAuthGuard;

  const showMissingProviderBanner =
    !backgroundOnly && !modalOpen && missingProviders.length > 0;
  const showStreamErrorBanner =
    !backgroundOnly && !modalOpen && missingProviders.length === 0 && Boolean(streamError);
  const streamErrorLoginProvider =
    streamError?.provider && isRoomLoginProvider(streamError.provider)
      ? streamError.provider
      : null;

  return (
    <>
      {!backgroundOnly ? (
        <>
          {showMissingProviderBanner ? (
            <div
              className="fixed left-1/2 top-[calc(0.75rem+env(safe-area-inset-top))] z-[75] flex max-w-[min(calc(100dvw-1.5rem),28rem)] -translate-x-1/2 items-center gap-2.5 rounded-lg border-[0.5px] border-[var(--amber-7)] bg-[var(--amber-2)] px-3 py-2 text-xs text-[var(--amber-11)]"
              data-testid="room-provider-login-banner"
              role="status"
            >
              <KeyRound className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="min-w-0 truncate">
                需登录 {missingProviders.map(roomLoginProviderLabel).join("、")} 账号以同步收听
              </span>
              <button
                type="button"
                onClick={() => openLoginModal(missingProviders[0])}
                className="shrink-0 rounded-md border-[0.5px] border-[var(--amber-8)] bg-[var(--amber-3)] px-2.5 py-1 text-xs font-medium text-[var(--amber-12)] hover:bg-[var(--amber-4)] transition-colors duration-200 ease-out cursor-pointer"
              >
                去登录
              </button>
            </div>
          ) : null}

          {showStreamErrorBanner && streamError ? (
            <div
              className="fixed left-1/2 top-[calc(0.75rem+env(safe-area-inset-top))] z-[75] flex max-w-[min(calc(100dvw-1.5rem),28rem)] -translate-x-1/2 items-center gap-2.5 rounded-lg border-[0.5px] border-[var(--red-7)] bg-[var(--red-2)] px-3 py-2 text-xs text-[var(--red-11)]"
              data-testid="room-stream-error-banner"
              role="alert"
            >
              <span className="min-w-0 truncate">{streamError.message}</span>
              {streamErrorLoginProvider ? (
                <button
                  type="button"
                  onClick={() => openLoginModal(streamErrorLoginProvider)}
                  className="shrink-0 rounded-md border-[0.5px] border-[var(--red-8)] bg-[var(--red-3)] px-2 py-1 text-xs font-medium text-[var(--red-12)] hover:bg-[var(--red-4)] transition-colors duration-200 ease-out cursor-pointer"
                >
                  登录账号
                </button>
              ) : null}
              <button
                type="button"
                onClick={onRetryPlayback}
                className="inline-flex shrink-0 items-center gap-1 rounded-md border-[0.5px] border-[var(--slate-7)] bg-[var(--slate-3)] px-2 py-1 text-xs font-medium text-[var(--slate-12)] hover:bg-[var(--slate-4)] transition-colors duration-200 ease-out cursor-pointer"
              >
                <RefreshCw className="h-3 w-3" aria-hidden="true" />
                重试
              </button>
            </div>
          ) : null}

          <AudioUnlockOverlay
            visible={audioBlockedOverlay}
            onUnlock={onUnlockAudio}
          />
          <MobileAppNavigation onNavigateAway={isRoomAway ? undefined : onAwayRoom} />
        </>
      ) : null}

      {!backgroundOnly ? (
        <RoomProviderLoginModal
          open={modalOpen}
          activeSession={activeSession}
          providers={missingProviders}
          focusedProvider={focusedProvider}
          onDismiss={dismissLoginModal}
          onProviderConnected={handleProviderConnected}
        />
      ) : null}
    </>
  );
}

export const RoomOverlaySection = memo(RoomOverlaySectionComponent);
