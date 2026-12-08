"use client";

import { useEffect, useMemo, useRef, useState, type RefObject, type SyntheticEvent } from "react";
import type { PlaybackSnapshot, TrackMeta } from "@soqaro/shared";
import { shouldReplacePlaybackSnapshot } from "@/lib/domain/soqaro-ui";
import {
  getRoomPlaybackClockNowMs,
  resolveRoomPlaybackPositionMs
} from "./room-playback-clock";
import { appSettingsChangeEvent, getAppSettings } from "@/features/settings/settings-store";

const playbackProgressPollIntervalMs = 150;
const hiddenPlaybackProgressPollIntervalMs = 1_000;
const playingProgressCommitThresholdMs = 80;
const idleProgressCommitThresholdMs = 120;
const monotonicProgressBacktrackToleranceMs = 180;

export type DisplayClockSource = "local-audible" | "room-fallback";

type UseRoomPlaybackOptions = {
  audioRef: RefObject<HTMLAudioElement | null>;
  playback: PlaybackSnapshot | null | undefined;
  tracks: TrackMeta[];
  currentTrack?: TrackMeta | null;
  getLocalPlaybackPositionMs?: () => number | null;
};

function clampProgressMs(progressMs: number, durationMs: number) {
  return durationMs > 0
    ? Math.min(Math.max(0, progressMs), durationMs)
    : Math.max(0, progressMs);
}

export function getPlaybackEffectivePositionMs(
  playback: PlaybackSnapshot | null | undefined,
  durationMs: number,
  now = getRoomPlaybackClockNowMs()
) {
  if (!playback) {
    return 0;
  }
  return resolveRoomPlaybackPositionMs(playback, durationMs, now);
}

export function useRoomPlayback(options: UseRoomPlaybackOptions) {
  const { audioRef, playback, tracks, currentTrack, getLocalPlaybackPositionMs } = options;
  const [progressMs, setProgressMs] = useState(0);
  const [seekDraft, setSeekDraft] = useState<number | null>(null);
  const [audioDurationMs, setAudioDurationMs] = useState(0);
  const [volume, setVolume] = useState(0.72);
  const lastSettingsDefaultVolumeRef = useRef<number | null>(null);
  const [displayClockSource, setDisplayClockSource] = useState<DisplayClockSource>("room-fallback");
  const [acceptedPlayback, setAcceptedPlayback] = useState<PlaybackSnapshot | null>(null);
  const [isPageVisible, setIsPageVisible] = useState(
    typeof document === "undefined" ? true : !document.hidden
  );
  const progressPollTimerRef = useRef<number | null>(null);
  const lastCommittedProgressRef = useRef(0);
  const lastCommittedSessionKeyRef = useRef("no-playback");
  const acceptedPlaybackRef = useRef<PlaybackSnapshot | null>(null);
  acceptedPlaybackRef.current = acceptedPlayback;

  useEffect(() => {
    const syncVolume = () => {
      const settings = getAppSettings();
      const defaultVolumeChanged =
        lastSettingsDefaultVolumeRef.current === null ||
        lastSettingsDefaultVolumeRef.current !== settings.playback.defaultVolume;
      lastSettingsDefaultVolumeRef.current = settings.playback.defaultVolume;
      if (defaultVolumeChanged) {
        setVolume(settings.playback.defaultVolume);
      }
    };
    syncVolume();
    window.addEventListener(appSettingsChangeEvent, syncVolume);
    window.addEventListener("storage", syncVolume);
    return () => {
      window.removeEventListener(appSettingsChangeEvent, syncVolume);
      window.removeEventListener("storage", syncVolume);
    };
  }, []);

  useEffect(() => {
    if (typeof document === "undefined") {
      return;
    }

    const handleVisibilityChange = () => {
      setIsPageVisible(!document.hidden);
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => document.removeEventListener("visibilitychange", handleVisibilityChange);
  }, []);

  useEffect(() => {
    if (!playback) {
      setAcceptedPlayback(null);
      return;
    }

    setAcceptedPlayback((current) =>
      shouldReplacePlaybackSnapshot(current, playback) ? playback : current
    );
  }, [playback]);

  const progressTrack = useMemo(() => {
    if (
      currentTrack &&
      (!acceptedPlayback?.currentTrackId || currentTrack.id === acceptedPlayback.currentTrackId)
    ) {
      return currentTrack;
    }
    if (!acceptedPlayback?.currentTrackId) {
      return currentTrack ?? null;
    }

    return tracks.find((item) => item.id === acceptedPlayback.currentTrackId) ?? currentTrack ?? null;
  }, [acceptedPlayback?.currentTrackId, currentTrack, tracks]);

  useEffect(() => {
    const audio = audioRef.current;
    if (audio) {
      audio.volume = Math.max(0, Math.min(1, volume));
    }
  }, [audioRef, volume]);

  useEffect(() => {
    if (!acceptedPlayback || !progressTrack) {
      setProgressMs(0);
      setDisplayClockSource("room-fallback");
      lastCommittedSessionKeyRef.current = "no-playback";
      lastCommittedProgressRef.current = 0;
      return;
    }

    const commitProgress = (
      currentPlayback: PlaybackSnapshot,
      durationMs: number,
      nextProgressMs: number,
      nextSource: DisplayClockSource
    ) => {
      const currentSessionKey = getPlaybackClockSessionKey(currentPlayback);
      let normalizedProgressMs = clampProgressMs(nextProgressMs, durationMs);
      const sameSession = lastCommittedSessionKeyRef.current === currentSessionKey;
      if (
        currentPlayback.status === "playing" &&
        sameSession &&
        nextSource === "local-audible" &&
        normalizedProgressMs < lastCommittedProgressRef.current &&
        lastCommittedProgressRef.current - normalizedProgressMs <=
          monotonicProgressBacktrackToleranceMs
      ) {
        normalizedProgressMs = lastCommittedProgressRef.current;
      }

      const thresholdMs =
        currentPlayback.status === "playing"
          ? playingProgressCommitThresholdMs
          : idleProgressCommitThresholdMs;

      setDisplayClockSource((current) => (current === nextSource ? current : nextSource));

      if (
        sameSession &&
        Math.abs(normalizedProgressMs - lastCommittedProgressRef.current) < thresholdMs
      ) {
        return;
      }

      lastCommittedProgressRef.current = normalizedProgressMs;
      lastCommittedSessionKeyRef.current = currentSessionKey;
      setProgressMs(normalizedProgressMs);
    };

    const tick = () => {
      const currentPlayback = acceptedPlaybackRef.current;
      if (!currentPlayback || !progressTrack) {
        return;
      }

      const durationMs = progressTrack.durationMs || audioDurationMs;
      const localPositionMs =
        currentPlayback.status === "playing" && typeof getLocalPlaybackPositionMs === "function"
          ? getLocalPlaybackPositionMs()
          : null;

      if (typeof localPositionMs === "number" && Number.isFinite(localPositionMs)) {
        if (seekDraft === null) {
          commitProgress(currentPlayback, durationMs, localPositionMs, "local-audible");
        }
        return;
      }

      const roomClockMs = getPlaybackEffectivePositionMs(currentPlayback, durationMs);
      if (seekDraft === null) {
        commitProgress(currentPlayback, durationMs, roomClockMs, "room-fallback");
      }
    };

    const pollProgress = () => {
      tick();
      const interval =
        !isPageVisible || acceptedPlaybackRef.current?.status !== "playing"
          ? hiddenPlaybackProgressPollIntervalMs
          : playbackProgressPollIntervalMs;
      progressPollTimerRef.current = window.setTimeout(pollProgress, interval);
    };

    tick();

    if (acceptedPlayback.status === "playing" && seekDraft === null && isPageVisible) {
      progressPollTimerRef.current = window.setTimeout(
        pollProgress,
        playbackProgressPollIntervalMs
      );
    }

    return () => {
      if (progressPollTimerRef.current !== null) {
        window.clearTimeout(progressPollTimerRef.current);
        progressPollTimerRef.current = null;
      }
    };
  }, [
    acceptedPlayback,
    audioDurationMs,
    getLocalPlaybackPositionMs,
    isPageVisible,
    progressTrack,
    seekDraft
  ]);

  function syncProgressFromAudio(event?: SyntheticEvent<HTMLAudioElement>) {
    const currentPlayback = acceptedPlaybackRef.current;
    if (!currentPlayback || !progressTrack || seekDraft !== null) {
      return;
    }

    const audio = event?.currentTarget ?? audioRef.current;
    if (!audio || audio.paused || !Number.isFinite(audio.currentTime)) {
      return;
    }

    const durationMs = progressTrack.durationMs || audioDurationMs;
    const nextProgressMs = clampProgressMs(Math.round(audio.currentTime * 1000), durationMs);
    if (Math.abs(nextProgressMs - lastCommittedProgressRef.current) < playingProgressCommitThresholdMs) {
      return;
    }
    lastCommittedProgressRef.current = nextProgressMs;
    lastCommittedSessionKeyRef.current = getPlaybackClockSessionKey(currentPlayback);
    setDisplayClockSource("local-audible");
    setProgressMs(nextProgressMs);
  }

  function syncDurationFromAudio(event?: SyntheticEvent<HTMLAudioElement>) {
    if (progressTrack?.durationMs && progressTrack.durationMs > 0) {
      setAudioDurationMs(progressTrack.durationMs);
      return;
    }

    const audio = event?.currentTarget ?? audioRef.current;
    if (!audio || !Number.isFinite(audio.duration) || audio.duration <= 0) {
      if (progressTrack?.durationMs) {
        setAudioDurationMs(progressTrack.durationMs);
      }
      return;
    }

    setAudioDurationMs(Math.round(audio.duration * 1000));
  }

  useEffect(() => {
    setSeekDraft(null);
    const currentPlayback = acceptedPlaybackRef.current;
    const durationMs = progressTrack?.durationMs ?? 0;
    const nextProgressMs =
      progressTrack && currentPlayback
        ? getPlaybackEffectivePositionMs(currentPlayback, durationMs)
        : 0;
    setProgressMs(nextProgressMs);
    setDisplayClockSource("room-fallback");
    lastCommittedProgressRef.current = nextProgressMs;
    lastCommittedSessionKeyRef.current = getPlaybackClockSessionKey(currentPlayback);
    setAudioDurationMs(durationMs);
  }, [progressTrack?.id, progressTrack?.durationMs, progressTrack, acceptedPlayback?.mediaEpoch]);

  return {
    progressTrack,
    progressMs,
    setProgressMs,
    seekDraft,
    setSeekDraft,
    audioDurationMs,
    setAudioDurationMs,
    volume,
    setVolume,
    displayClockSource,
    syncProgressFromAudio,
    syncDurationFromAudio
  };
}

function getPlaybackClockSessionKey(playback: PlaybackSnapshot | null | undefined) {
  if (!playback) {
    return "no-playback";
  }

  return [
    playback.currentTrackId ?? "none",
    playback.mediaEpoch,
    playback.startedAt ?? "stopped",
    playback.status
  ].join("|");
}
