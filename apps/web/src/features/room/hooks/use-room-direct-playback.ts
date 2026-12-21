"use client";

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import {
  errorCodes,
  isRoomLoginProvider,
  type ErrorCode,
  type PlaybackSnapshot,
  type RoomLoginProvider,
  type TrackMeta
} from "@soqaro/shared";
import {
  applyAudioSource,
  resolveTrackDirectPlaybackSource,
  SoqaroApiError,
  type ProviderAudioQuality
} from "@/lib/network/soqaro-api";
import {
  cacheDirectStreamToLocalRoot,
  readCachedTrackAudioFile,
  scheduleDeferredAudioCache
} from "@/features/library/local-root-storage";
import { resolveRoomPlaybackPositionMs } from "@/features/playback/room-playback-clock";

const DRIFT_CORRECTION_INTERVAL_MS = 1_500;
const DRIFT_RESEEK_THRESHOLD_SEC = 1.0;
const INITIAL_SEEK_TOLERANCE_SEC = 0.25;
const PAUSED_RESEEK_THRESHOLD_SEC = 0.4;
const POST_SEEK_COOLDOWN_MS = 2_000;

const PROVIDER_AUTH_ERROR_CODES = new Set<ErrorCode>([
  errorCodes.neteaseAccountRequired,
  errorCodes.neteaseAuthExpired,
  errorCodes.qqMusicAccountRequired,
  errorCodes.qqMusicAuthExpired
]);

export type RoomStreamError = {
  provider: RoomLoginProvider | null;
  trackId: string;
  message: string;
  code?: ErrorCode | null;
  authRequired?: boolean;
};

type UseRoomDirectPlaybackOptions = {
  audioRef: RefObject<HTMLAudioElement | null>;
  active: boolean;
  playback: PlaybackSnapshot | null | undefined;
  currentTrack: TrackMeta | null | undefined;
  preferredQuality: ProviderAudioQuality;
  volume: number;
  canAdvanceTrack?: boolean;
  onTrackEnded?: () => void | Promise<unknown>;
};

function appendRetryParam(url: string, retryNonce: number) {
  if (retryNonce <= 0) return url;
  const separator = url.includes("?") ? "&" : "?";
  return `${url}${separator}r=${retryNonce}`;
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function formatResolveError(
  error: unknown,
  track: TrackMeta
): RoomStreamError {
  const loginProvider = isRoomLoginProvider(track.sourceType) ? track.sourceType : null;
  const providerLabel = loginProvider === "netease" ? "网易云音乐" : "QQ音乐";

  if (error instanceof SoqaroApiError) {
    const authRequired = Boolean(error.code && PROVIDER_AUTH_ERROR_CODES.has(error.code));
    if (authRequired && loginProvider) {
      const isExpired =
        error.code === errorCodes.neteaseAuthExpired ||
        error.code === errorCodes.qqMusicAuthExpired;
      return {
        provider: loginProvider,
        trackId: track.id,
        code: error.code,
        authRequired: true,
        message: isExpired
          ? `${providerLabel}登录已过期，请重新扫码登录。`
          : `当前房间播放${providerLabel}歌曲，请先登录${providerLabel}账号。`
      };
    }

    return {
      provider: loginProvider,
      trackId: track.id,
      code: error.code,
      authRequired: false,
      message: error.message || "无法获取上游音源地址，请稍后重试。"
    };
  }

  return {
    provider: loginProvider,
    trackId: track.id,
    code: null,
    authRequired: false,
    message: loginProvider
      ? `无法获取${providerLabel}音源，请确认已登录对应账号或重试。`
      : "音频流加载失败，请稍后重试。"
  };
}

export function useRoomDirectPlayback(options: UseRoomDirectPlaybackOptions) {
  const {
    audioRef,
    active,
    playback,
    currentTrack,
    preferredQuality,
    volume,
    canAdvanceTrack = false,
    onTrackEnded
  } = options;
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [streamError, setStreamError] = useState<RoomStreamError | null>(null);
  const activeTrackId = currentTrack?.id ?? null;
  const activeSourceType = currentTrack?.sourceType ?? null;
  const activeSourceRefId = currentTrack?.sourceRef?.trackId ?? null;
  const activeMediaEpoch = playback?.mediaEpoch ?? null;
  const sourceIdentityKey = active && activeTrackId && activeMediaEpoch !== null
    ? `${activeTrackId}|${activeSourceType ?? ""}|${activeSourceRefId ?? ""}|${activeMediaEpoch}|${preferredQuality}`
    : "";
  const sourceIdentityKeyRef = useRef(sourceIdentityKey);
  sourceIdentityKeyRef.current = sourceIdentityKey;
  const [retryState, setRetryState] = useState<{ key: string; nonce: number }>({
    key: "",
    nonce: 0
  });
  const retryNonce =
    sourceIdentityKey && retryState.key === sourceIdentityKey ? retryState.nonce : 0;

  const loadedSourceKeyRef = useRef<string | null>(null);
  const playbackRef = useRef(playback);
  playbackRef.current = playback;
  const currentTrackRef = useRef(currentTrack);
  currentTrackRef.current = currentTrack;
  const activeRef = useRef(active);
  activeRef.current = active;
  const canAdvanceTrackRef = useRef(canAdvanceTrack);
  canAdvanceTrackRef.current = canAdvanceTrack;
  const onTrackEndedRef = useRef(onTrackEnded);
  onTrackEndedRef.current = onTrackEnded;
  const lastEndedKeyRef = useRef<string | null>(null);
  const playAttemptIdRef = useRef(0);
  const autoRecoveryAttemptsRef = useRef<{ key: string; count: number }>({ key: "", count: 0 });
  const preferredQualityRef = useRef(preferredQuality);
  preferredQualityRef.current = preferredQuality;
  const activeObjectUrlRef = useRef<string | null>(null);
  const activeSourceFromCacheRef = useRef(false);
  const cacheAbortRef = useRef<AbortController | null>(null);
  const initialSeekAppliedKeyRef = useRef<string | null>(null);
  const lastSyncedTimelineKeyRef = useRef<string | null>(null);
  const lastSeekAtMsRef = useRef(0);

  const revokeActiveObjectUrl = useCallback(() => {
    if (activeObjectUrlRef.current) {
      URL.revokeObjectURL(activeObjectUrlRef.current);
      activeObjectUrlRef.current = null;
    }
    activeSourceFromCacheRef.current = false;
  }, []);

  useEffect(() => {
    return () => {
      cacheAbortRef.current?.abort();
      revokeActiveObjectUrl();
    };
  }, [revokeActiveObjectUrl]);

  const retryPlayback = useCallback(() => {
    setStreamError(null);
    loadedSourceKeyRef.current = null;
    const currentKey = sourceIdentityKeyRef.current;
    if (!currentKey) return;
    setRetryState((prev) => ({
      key: currentKey,
      nonce: prev.key === currentKey ? prev.nonce + 1 : 1
    }));
  }, []);

  const computeTargetPositionSec = useCallback(() => {
    const snap = playbackRef.current;
    const track = currentTrackRef.current;
    if (!snap || !track) return 0;
    const ms = resolveRoomPlaybackPositionMs(snap, track.durationMs);
    return Math.max(0, ms / 1000);
  }, []);

  const syncElementToPlayback = useCallback(
    async (syncOptions?: { forceSeek?: boolean }): Promise<boolean> => {
      const audio = audioRef.current;
      const snap = playbackRef.current;
      const track = currentTrackRef.current;
      if (!audio || !activeRef.current || !snap || !track || !audio.getAttribute("src")) {
        return true;
      }

      const targetSec = computeTargetPositionSec();
      const hasMetadata = audio.readyState >= 1;

      if (snap.status !== "playing") {
        if (!audio.paused) {
          audio.pause();
        }
        if (hasMetadata && Math.abs(audio.currentTime - targetSec) > PAUSED_RESEEK_THRESHOLD_SEC) {
          try {
            audio.currentTime = targetSec;
          } catch {
            // Ignore seek failure while media metadata is still settling.
          }
        }
        setAutoplayBlocked(false);
        return true;
      }

      if (hasMetadata) {
        const drift = Math.abs(audio.currentTime - targetSec);
        const now = Date.now();
        const withinCooldown =
          !audio.paused && now - lastSeekAtMsRef.current < POST_SEEK_COOLDOWN_MS;
        const thresholdSec = syncOptions?.forceSeek
          ? INITIAL_SEEK_TOLERANCE_SEC
          : audio.paused
            ? INITIAL_SEEK_TOLERANCE_SEC
            : DRIFT_RESEEK_THRESHOLD_SEC;
        const canSeekNow =
          drift >= thresholdSec &&
          (!audio.seeking || Boolean(syncOptions?.forceSeek)) &&
          (!withinCooldown || Boolean(syncOptions?.forceSeek));

        if (canSeekNow) {
          try {
            audio.currentTime = targetSec;
            lastSeekAtMsRef.current = now;
          } catch {
            // Ignore seek failure while media metadata is still settling.
          }
        }
      }

      if (!audio.paused) {
        setAutoplayBlocked(false);
        return true;
      }

      const attemptId = ++playAttemptIdRef.current;
      try {
        await audio.play();
        if (attemptId === playAttemptIdRef.current) {
          setAutoplayBlocked(false);
          setStreamError(null);
        }
        return true;
      } catch (error) {
        if (attemptId !== playAttemptIdRef.current || !activeRef.current) {
          return false;
        }
        const name = error instanceof Error ? error.name : "";
        if (name === "AbortError") {
          return false;
        }
        if (name === "NotAllowedError") {
          setAutoplayBlocked(true);
          return false;
        }
        return false;
      }
    },
    [audioRef, computeTargetPositionSec]
  );

  // Keep element volume aligned.
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !active) return;
    audio.volume = Math.max(0, Math.min(1, volume));
  }, [active, audioRef, volume]);

  // Resolve and load upstream direct audio source whenever track, mediaEpoch, quality, or retry changes.
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    if (!active || !activeTrackId || activeMediaEpoch === null) {
      playAttemptIdRef.current += 1;
      loadedSourceKeyRef.current = null;
      initialSeekAppliedKeyRef.current = null;
      lastSyncedTimelineKeyRef.current = null;
      cacheAbortRef.current?.abort();
      if (!audio.paused) {
        audio.pause();
      }
      revokeActiveObjectUrl();
      if (audio.hasAttribute("src")) {
        audio.removeAttribute("src");
        audio.load();
      }
      setAutoplayBlocked(false);
      setStreamError(null);
      return;
    }

    const track = currentTrackRef.current;
    if (!track || track.id !== activeTrackId) return;

    const nextSourceKey = `${activeTrackId}|${activeSourceType ?? ""}|${activeSourceRefId ?? ""}|${activeMediaEpoch}|${preferredQuality}|${retryNonce}`;
    if (loadedSourceKeyRef.current === nextSourceKey) {
      return;
    }

    const controller = new AbortController();
    let cancelled = false;
    setStreamError(null);

    void (async () => {
      // Prioritize local disk cache before contacting upstream (skip cache on manual/error retry).
      if (retryNonce === 0 && track.sourceRef?.trackId) {
        const cachedFile = await readCachedTrackAudioFile(
          track.sourceType,
          track.sourceRef.trackId,
          preferredQuality
        ).catch(() => null);
        if (cancelled || !activeRef.current) return;
        if (cachedFile) {
          const element = audioRef.current;
          if (!element) return;
          const objectUrl = URL.createObjectURL(cachedFile);
          loadedSourceKeyRef.current = nextSourceKey;
          initialSeekAppliedKeyRef.current = null;
          lastSyncedTimelineKeyRef.current = null;
          cacheAbortRef.current?.abort();
          element.pause();
          revokeActiveObjectUrl();
          activeObjectUrlRef.current = objectUrl;
          activeSourceFromCacheRef.current = true;
          applyAudioSource(element, {
            url: objectUrl,
            useCredentials: false,
            mimeType: cachedFile.type || null
          });
          element.load();
          void syncElementToPlayback({ forceSeek: true });
          return;
        }
      }

      const resolved = await resolveTrackDirectPlaybackSource(
        track,
        preferredQuality,
        controller.signal
      );
      if (cancelled || !activeRef.current) return;
      const element = audioRef.current;
      if (!element) return;

      if (!resolved) {
        loadedSourceKeyRef.current = null;
        cacheAbortRef.current?.abort();
        element.pause();
        revokeActiveObjectUrl();
        if (element.hasAttribute("src")) {
          element.removeAttribute("src");
          element.load();
        }
        setStreamError({
          provider: isRoomLoginProvider(track.sourceType) ? track.sourceType : null,
          trackId: track.id,
          code: null,
          authRequired: false,
          message: "当前歌曲缺少可播放的上游音源地址。"
        });
        return;
      }

      // Only append cache-busting retry query param to Soqaro proxy URLs (Bilibili);
      // third-party signed CDN URLs (NetEase/QQ Music/Alist) are freshly resolved on retry.
      const finalSource = resolved.useCredentials
        ? { ...resolved, url: appendRetryParam(resolved.url, retryNonce) }
        : resolved;

      loadedSourceKeyRef.current = nextSourceKey;
      initialSeekAppliedKeyRef.current = null;
      lastSyncedTimelineKeyRef.current = null;
      element.pause();
      revokeActiveObjectUrl();
      applyAudioSource(element, finalSource);
      element.load();
      void syncElementToPlayback({ forceSeek: true });

      // Defer disk caching until `<audio>` has buffered comfortably so startup
      // playback gets full network bandwidth with zero server traffic.
      cacheAbortRef.current?.abort();
      if (!finalSource.useCredentials && track.sourceRef?.trackId) {
        const cacheController = new AbortController();
        cacheAbortRef.current = cacheController;
        const trackIdToCache = track.sourceRef.trackId;
        scheduleDeferredAudioCache(
          element,
          () => {
            void cacheDirectStreamToLocalRoot({
              provider: track.sourceType,
              trackId: trackIdToCache,
              quality: preferredQuality,
              url: finalSource.url,
              useCredentials: finalSource.useCredentials,
              mimeType: finalSource.mimeType,
              overwrite: retryNonce > 0,
              signal: cacheController.signal
            });
          },
          cacheController.signal
        );
      }
    })().catch((error) => {
      if (cancelled || isAbortError(error) || !activeRef.current) {
        return;
      }
      const element = audioRef.current;
      loadedSourceKeyRef.current = null;
      cacheAbortRef.current?.abort();
      if (element) {
        element.pause();
        revokeActiveObjectUrl();
        if (element.hasAttribute("src")) {
          element.removeAttribute("src");
          element.load();
        }
      }
      setStreamError(formatResolveError(error, track));
    });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [
    active,
    activeMediaEpoch,
    activeSourceRefId,
    activeSourceType,
    activeTrackId,
    audioRef,
    preferredQuality,
    retryNonce,
    revokeActiveObjectUrl,
    syncElementToPlayback
  ]);

  // Sync play/pause/seek state onto the already-loaded audio element.
  // Depend strictly on primitive timeline fields so unrelated room snapshot
  // updates (chat, presence, queue, playbackMode) never force a hard re-seek.
  const playbackTrackId = playback?.currentTrackId ?? null;
  const playbackMediaEpoch = playback?.mediaEpoch ?? null;
  const playbackStatus = playback?.status ?? null;
  const playbackPositionMs = playback?.positionMs ?? null;
  const playbackStartedAt = playback?.startedAt ?? null;

  useEffect(() => {
    if (!active || !activeTrackId || !loadedSourceKeyRef.current || !playbackTrackId) {
      return;
    }
    const timelineKey = `${playbackTrackId}|${playbackMediaEpoch ?? ""}|${playbackStatus ?? ""}|${playbackPositionMs ?? ""}|${playbackStartedAt ?? ""}`;
    if (lastSyncedTimelineKeyRef.current === timelineKey) {
      return;
    }
    lastSyncedTimelineKeyRef.current = timelineKey;
    void syncElementToPlayback({ forceSeek: true });
  }, [
    active,
    activeTrackId,
    playbackMediaEpoch,
    playbackPositionMs,
    playbackStartedAt,
    playbackStatus,
    playbackTrackId,
    syncElementToPlayback
  ]);

  // Listen to audio readiness and error events.
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !active) return;

    const handleLoadedMetadata = () => {
      const sourceKey = loadedSourceKeyRef.current;
      const shouldInitialSeek = Boolean(sourceKey && initialSeekAppliedKeyRef.current !== sourceKey);
      if (shouldInitialSeek) {
        initialSeekAppliedKeyRef.current = sourceKey;
      }
      void syncElementToPlayback({ forceSeek: shouldInitialSeek });
    };

    const handleCanPlay = () => {
      // Never force-seek on `canplay`: seeking flushes the audio buffer and
      // re-fires `canplay`, which would cause an infinite stutter loop.
      if (audio.paused && playbackRef.current?.status === "playing") {
        void syncElementToPlayback({ forceSeek: false });
      }
    };

    const handleError = () => {
      if (!activeRef.current) return;
      const track = currentTrackRef.current;
      if (!track || !audio.getAttribute("src")) return;

      // If a locally cached file failed to decode, fall back once to a fresh upstream resolve.
      if (activeSourceFromCacheRef.current || track.sourceType === "bilibili") {
        const snap = playbackRef.current;
        const recoveryKey = `${track.id}|${snap?.mediaEpoch ?? 0}|${preferredQualityRef.current}`;
        const prev = autoRecoveryAttemptsRef.current;
        const attemptCount = prev.key === recoveryKey ? prev.count : 0;
        if (attemptCount < 1) {
          autoRecoveryAttemptsRef.current = { key: recoveryKey, count: attemptCount + 1 };
          retryPlayback();
          return;
        }
      }

      const loginProvider = isRoomLoginProvider(track.sourceType) ? track.sourceType : null;
      setStreamError({
        provider: loginProvider,
        trackId: track.id,
        code: null,
        authRequired: false,
        message: loginProvider
          ? `无法播放${loginProvider === "netease" ? "网易云音乐" : "QQ音乐"}直链，请尝试重试或重新登录账号。`
          : "音频流加载失败，请稍后重试。"
      });
    };

    const handleEnded = () => {
      if (!activeRef.current || !canAdvanceTrackRef.current) return;
      const snap = playbackRef.current;
      const track = currentTrackRef.current;
      if (!snap || !track || snap.status !== "playing") return;
      const endedKey = `${track.id}:${snap.mediaEpoch}:${snap.playbackRevision}`;
      if (lastEndedKeyRef.current === endedKey) return;
      lastEndedKeyRef.current = endedKey;
      void onTrackEndedRef.current?.();
    };

    audio.addEventListener("loadedmetadata", handleLoadedMetadata);
    audio.addEventListener("canplay", handleCanPlay);
    audio.addEventListener("error", handleError);
    audio.addEventListener("ended", handleEnded);
    return () => {
      audio.removeEventListener("loadedmetadata", handleLoadedMetadata);
      audio.removeEventListener("canplay", handleCanPlay);
      audio.removeEventListener("error", handleError);
      audio.removeEventListener("ended", handleEnded);
    };
  }, [active, audioRef, retryPlayback, syncElementToPlayback]);

  // Periodic drift correction while playing.
  useEffect(() => {
    if (!active || playbackStatus !== "playing" || !activeTrackId) {
      return;
    }

    const timer = window.setInterval(() => {
      const audio = audioRef.current;
      // Require HAVE_FUTURE_DATA (readyState >= 3) and respect post-seek cooldown
      // so buffering hiccups never trigger compounding seeks.
      if (
        !audio ||
        audio.paused ||
        audio.seeking ||
        audio.readyState < 3 ||
        Date.now() - lastSeekAtMsRef.current < POST_SEEK_COOLDOWN_MS
      ) {
        return;
      }
      const targetSec = computeTargetPositionSec();
      const drift = Math.abs(audio.currentTime - targetSec);
      if (drift >= DRIFT_RESEEK_THRESHOLD_SEC) {
        try {
          audio.currentTime = targetSec;
          lastSeekAtMsRef.current = Date.now();
        } catch {
          // Ignore transient seek errors while buffering.
        }
      }
    }, DRIFT_CORRECTION_INTERVAL_MS);

    return () => window.clearInterval(timer);
  }, [active, activeTrackId, audioRef, computeTargetPositionSec, playbackStatus]);

  const unlockAudio = useCallback(async () => {
    return syncElementToPlayback({ forceSeek: true });
  }, [syncElementToPlayback]);

  const getLocalPlaybackPositionMs = useCallback(() => {
    const audio = audioRef.current;
    if (!audio || !activeRef.current || audio.paused || audio.readyState < 2) {
      return null;
    }
    if (!Number.isFinite(audio.currentTime)) {
      return null;
    }
    return Math.max(0, Math.round(audio.currentTime * 1000));
  }, [audioRef]);

  return {
    autoplayBlocked,
    streamError,
    unlockAudio,
    retryPlayback,
    getLocalPlaybackPositionMs
  };
}
