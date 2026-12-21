"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  getRoomRequiredLoginProviders,
  isRoomLoginProvider,
  type AuthSession,
  type RoomLoginProvider,
  type RoomSnapshot
} from "@soqaro/shared";
import { useProviderAccount } from "@/features/providers/use-provider-account";
import type { RoomStreamError } from "./use-room-direct-playback";

const NETEASE_ENABLED = process.env.NEXT_PUBLIC_NETEASE_ENABLED === "true";
const QQMUSIC_ENABLED = process.env.NEXT_PUBLIC_QQMUSIC_ENABLED === "true";

function isLoginProviderEnabled(provider: RoomLoginProvider): boolean {
  return provider === "netease" ? NETEASE_ENABLED : QQMUSIC_ENABLED;
}

export function roomLoginProviderLabel(provider: RoomLoginProvider): string {
  return provider === "netease" ? "网易云音乐" : "QQ 音乐";
}

export type RoomProviderAuthGuardState = {
  requiredProviders: RoomLoginProvider[];
  missingProviders: RoomLoginProvider[];
  modalOpen: boolean;
  focusedProvider: RoomLoginProvider | null;
  openLoginModal: (provider?: RoomLoginProvider) => void;
  dismissLoginModal: () => void;
  handleProviderConnected: (provider: RoomLoginProvider) => void;
};

export function useRoomProviderAuthGuard(options: {
  activeSession: AuthSession | null;
  roomSnapshot: RoomSnapshot | null;
  streamError: RoomStreamError | null;
  onRetryPlayback: () => void;
}): RoomProviderAuthGuardState {
  const { activeSession, roomSnapshot, streamError, onRetryPlayback } = options;
  const queryClient = useQueryClient();
  const roomId = roomSnapshot?.room.id ?? null;
  const userId = activeSession?.userId ?? null;

  const neteaseAccount = useProviderAccount(
    userId,
    "netease",
    Boolean(roomId) && NETEASE_ENABLED
  );
  const qqmusicAccount = useProviderAccount(
    userId,
    "qqmusic",
    Boolean(roomId) && QQMUSIC_ENABLED
  );

  const requiredProviders = useMemo<RoomLoginProvider[]>(() => {
    if (!roomSnapshot) return [];
    return getRoomRequiredLoginProviders({
      tracks: roomSnapshot.tracks,
      queue: roomSnapshot.queue,
      currentTrackId: roomSnapshot.room.playback.currentTrackId
    }).filter(isLoginProviderEnabled);
  }, [roomSnapshot]);

  const streamErrorLoginProvider = useMemo<RoomLoginProvider | null>(() => {
    const provider = streamError?.provider;
    if (provider && isRoomLoginProvider(provider) && isLoginProviderEnabled(provider)) {
      return provider;
    }
    return null;
  }, [streamError?.provider]);

  const neteaseFetched = neteaseAccount.isFetched;
  const neteaseConnected = neteaseAccount.data?.connected === true;
  const qqmusicFetched = qqmusicAccount.isFetched;
  const qqmusicConnected = qqmusicAccount.data?.connected === true;

  const missingProviders = useMemo<RoomLoginProvider[]>(() => {
    const missing: RoomLoginProvider[] = [];
    for (const provider of requiredProviders) {
      const isFetched = provider === "netease" ? neteaseFetched : qqmusicFetched;
      const isConnected = provider === "netease" ? neteaseConnected : qqmusicConnected;
      if (isFetched && !isConnected) {
        missing.push(provider);
      }
    }
    if (
      streamErrorLoginProvider &&
      !missing.includes(streamErrorLoginProvider)
    ) {
      const isConnected =
        streamErrorLoginProvider === "netease" ? neteaseConnected : qqmusicConnected;
      if (!isConnected || streamError?.authRequired) {
        missing.unshift(streamErrorLoginProvider);
      }
    }
    return missing;
  }, [
    neteaseConnected,
    neteaseFetched,
    qqmusicConnected,
    qqmusicFetched,
    requiredProviders,
    streamError?.authRequired,
    streamErrorLoginProvider
  ]);

  const [modalOpen, setModalOpen] = useState(false);
  const [focusedProvider, setFocusedProvider] = useState<RoomLoginProvider | null>(null);
  const promptedKeysRef = useRef<Set<string>>(new Set());
  const authErrorPromptedRef = useRef<string | null>(null);
  const prevConnectedRef = useRef<Record<RoomLoginProvider, boolean | null>>({
    netease: null,
    qqmusic: null
  });
  const onRetryPlaybackRef = useRef(onRetryPlayback);
  onRetryPlaybackRef.current = onRetryPlayback;
  const currentTrackSourceType = useMemo(() => {
    const currentTrackId = roomSnapshot?.room.playback.currentTrackId;
    if (!currentTrackId || !roomSnapshot) return null;
    return roomSnapshot.tracks.find((item) => item.id === currentTrackId)?.sourceType ?? null;
  }, [roomSnapshot]);

  // Reset modal and initial account baseline when leaving or switching rooms.
  useEffect(() => {
    setModalOpen(false);
    setFocusedProvider(null);
    authErrorPromptedRef.current = null;
    prevConnectedRef.current = {
      netease: null,
      qqmusic: null
    };
  }, [roomId]);

  // If direct audio resolution fails with an auth/expired error, refresh cached account state
  // and immediately prompt the user to sign in again.
  useEffect(() => {
    if (!roomId || !streamError?.authRequired || !streamErrorLoginProvider) {
      return;
    }
    if (userId) {
      void queryClient.invalidateQueries({
        queryKey: ["provider-account", userId, streamErrorLoginProvider]
      });
    }
    const promptKey = `${roomId}:${streamErrorLoginProvider}:${streamError.trackId}:${streamError.code ?? ""}`;
    if (authErrorPromptedRef.current === promptKey) {
      return;
    }
    authErrorPromptedRef.current = promptKey;
    setFocusedProvider(streamErrorLoginProvider);
    setModalOpen(true);
  }, [
    queryClient,
    roomId,
    streamError?.authRequired,
    streamError?.code,
    streamError?.trackId,
    streamErrorLoginProvider,
    userId
  ]);

  // Auto-prompt once per room+provider when entering a room (or when a new provider is introduced)
  // and the member has not bound that platform account.
  useEffect(() => {
    if (!roomId || missingProviders.length === 0) return;

    const unprompted = missingProviders.filter(
      (provider) => !promptedKeysRef.current.has(`${roomId}:${provider}`)
    );
    if (unprompted.length === 0) return;

    for (const provider of unprompted) {
      promptedKeysRef.current.add(`${roomId}:${provider}`);
    }
    setFocusedProvider(unprompted[0]);
    setModalOpen(true);
  }, [roomId, missingProviders]);

  // Auto-close modal once all missing providers are connected.
  useEffect(() => {
    if (modalOpen && missingProviders.length === 0) {
      setModalOpen(false);
    }
  }, [modalOpen, missingProviders.length]);

  // Watch genuine account connection transitions (fetched disconnected -> connected)
  // and immediately retry room playback only when the active track/error uses that provider.
  useEffect(() => {
    if (!roomId) return;
    const prev = prevConnectedRef.current;

    let neteaseJustConnected = false;
    if (neteaseFetched) {
      neteaseJustConnected = prev.netease === false && neteaseConnected;
      prev.netease = neteaseConnected;
    }

    let qqmusicJustConnected = false;
    if (qqmusicFetched) {
      qqmusicJustConnected = prev.qqmusic === false && qqmusicConnected;
      prev.qqmusic = qqmusicConnected;
    }

    const shouldRetryNetease =
      neteaseJustConnected &&
      (currentTrackSourceType === "netease" || streamErrorLoginProvider === "netease");
    const shouldRetryQqMusic =
      qqmusicJustConnected &&
      (currentTrackSourceType === "qqmusic" || streamErrorLoginProvider === "qqmusic");

    if (shouldRetryNetease || shouldRetryQqMusic) {
      onRetryPlaybackRef.current();
    }
  }, [
    currentTrackSourceType,
    neteaseConnected,
    neteaseFetched,
    qqmusicConnected,
    qqmusicFetched,
    roomId,
    streamErrorLoginProvider
  ]);

  const openLoginModal = useCallback(
    (provider?: RoomLoginProvider) => {
      setFocusedProvider(provider ?? missingProviders[0] ?? requiredProviders[0] ?? null);
      setModalOpen(true);
    },
    [missingProviders, requiredProviders]
  );

  const dismissLoginModal = useCallback(() => {
    setModalOpen(false);
  }, []);

  const handleProviderConnected = useCallback(
    (provider: RoomLoginProvider) => {
      if (userId) {
        void queryClient.invalidateQueries({
          queryKey: ["provider-account", userId, provider]
        });
      }
      onRetryPlaybackRef.current();
    },
    [queryClient, userId]
  );

  return {
    requiredProviders,
    missingProviders,
    modalOpen,
    focusedProvider,
    openLoginModal,
    dismissLoginModal,
    handleProviderConnected
  };
}
