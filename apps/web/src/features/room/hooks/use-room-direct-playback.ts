"use client";

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import {
  isRoomLoginProvider,
  type PlaybackSnapshot,
  type RoomLoginProvider,
  type TrackMeta
} from "@soqaro/shared";
import {
  resolveTrackAudioStreamUrl,
  type ProviderAudioQuality
} from "@/lib/network/soqaro-api";
import { resolveRoomPlaybackPositionMs } from "@/features/playback/room-playback-clock";

const DRIFT_CORRECTION_INTERVAL_MS = 1_000;
const DRIFT_RESEEK_THRESHOLD_SEC = 0.8;
const PAUSED_RESEEK_THRESHOLD_SEC = 0.4;

export type RoomStreamError = {
  provider: RoomLoginProvider | null;
  trackId: string;
  message: string;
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
  const [retryNonce, setRetryNonce] = useState(0);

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

  const retryPlayback = useCallback(() => {
    setStreamError(null);
    loadedSourceKeyRef.current = null;
    setRetryNonce((value) => value + 1);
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
      if (!audio || !activeRef.current || !snap || !track) {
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
        if (syncOptions?.forceSeek || drift >= DRIFT_RESEEK_THRESHOLD_SEC) {
          try {
            audio.currentTime = targetSec;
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

  // Load/unload upstream stream URL whenever active track, mediaEpoch, quality, or retry changes.
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    if (!active || !playback || !currentTrack) {
      playAttemptIdRef.current += 1;
      loadedSourceKeyRef.current = null;
      if (!audio.paused) {
        audio.pause();
      }
      if (audio.hasAttribute("src")) {
        audio.removeAttribute("src");
        audio.load();
      }
      setAutoplayBlocked(false);
      setStreamError(null);
      return;
    }

    const baseStreamUrl = resolveTrackAudioStreamUrl(currentTrack, preferredQuality);
    if (!baseStreamUrl) {
      setStreamError({
        provider: isRoomLoginProvider(currentTrack.sourceType) ? currentTrack.sourceType : null,
        trackId: currentTrack.id,
        message: "当前歌曲缺少可播放的上游音源地址。"
      });
      return;
    }

    const streamUrl = appendRetryParam(baseStreamUrl, retryNonce);
    const nextSourceKey = `${currentTrack.id}|${playback.mediaEpoch}|${streamUrl}`;
    if (loadedSourceKeyRef.current !== nextSourceKey) {
      loadedSourceKeyRef.current = nextSourceKey;
      setStreamError(null);
      audio.crossOrigin = "use-credentials";
      audio.pause();
      audio.src = streamUrl;
      audio.load();
    }

    void syncElementToPlayback({ forceSeek: true });
  }, [
    active,
    audioRef,
    currentTrack,
    playback,
    playback?.currentTrackId,
    playback?.mediaEpoch,
    playback?.playbackRevision,
    playback?.status,
    playback?.positionMs,
    playback?.startedAt,
    preferredQuality,
    retryNonce,
    syncElementToPlayback
  ]);

  // Listen to audio readiness and error events.
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !active) return;

    const handleReady = () => {
      void syncElementToPlayback({ forceSeek: true });
    };

    const handleError = () => {
      if (!activeRef.current) return;
      const track = currentTrackRef.current;
      if (!track || !audio.getAttribute("src")) return;
      const loginProvider = isRoomLoginProvider(track.sourceType) ? track.sourceType : null;
      setStreamError({
        provider: loginProvider,
        trackId: track.id,
        message: loginProvider
          ? `无法获取${loginProvider === "netease" ? "网易云音乐" : "QQ音乐"}音源，请确认已登录对应账号或重试。`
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

    audio.addEventListener("loadedmetadata", handleReady);
    audio.addEventListener("canplay", handleReady);
    audio.addEventListener("error", handleError);
    audio.addEventListener("ended", handleEnded);
    return () => {
      audio.removeEventListener("loadedmetadata", handleReady);
      audio.removeEventListener("canplay", handleReady);
      audio.removeEventListener("error", handleError);
      audio.removeEventListener("ended", handleEnded);
    };
  }, [active, audioRef, syncElementToPlayback]);

  // Periodic drift correction while playing.
  useEffect(() => {
    if (!active || playback?.status !== "playing" || !currentTrack) {
      return;
    }

    const timer = window.setInterval(() => {
      const audio = audioRef.current;
      if (!audio || audio.paused || audio.seeking || audio.readyState < 2) {
        return;
      }
      const targetSec = computeTargetPositionSec();
      const drift = Math.abs(audio.currentTime - targetSec);
      if (drift >= DRIFT_RESEEK_THRESHOLD_SEC) {
        try {
          audio.currentTime = targetSec;
        } catch {
          // Ignore transient seek errors while buffering.
        }
      }
    }, DRIFT_CORRECTION_INTERVAL_MS);

    return () => window.clearInterval(timer);
  }, [active, audioRef, computeTargetPositionSec, currentTrack, playback?.status]);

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
