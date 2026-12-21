"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject
} from "react";
import type {
  PlaybackMode,
  PlaybackSnapshot,
  QueueItem,
  TrackMeta
} from "@soqaro/shared";
import { takeNextShuffleTrack, synchronizeShuffleBagTrackIds } from "@soqaro/shared";
import type { LocalPlaylistTrackRecord } from "@/features/playlist/local-playlist-mappers";
import {
  appSettingsChangeEvent,
  getAppSettings,
  updateAppSettings
} from "@/features/settings/settings-store";
import { applyAudioSource } from "@/lib/network/soqaro-api";
import {
  cacheDirectStreamToLocalRoot,
  scheduleDeferredAudioCache
} from "@/features/library/local-root-storage";
import { fetchProviderLyricsCached } from "./lyrics";
import {
  buildLocalPlaybackSnapshot,
  buildLocalQueueItemId,
  isLocalRecordPlayable,
  localQueueOwnerId,
  popPreviousPlayedTrackIndex,
  pushPlayedTrackHistory,
  resolveBatchPlaySelection,
  resolveLocalRecordPlaybackSource,
  toTrackMeta,
  type ResolvedLocalAudioSource
} from "./local-player-track-utils";

type LocalPlayerContextValue = {
  audioRef: RefObject<HTMLAudioElement | null>;
  playback: PlaybackSnapshot | null;
  currentTrack: TrackMeta | null;
  seekDraft: number | null;
  setSeekDraft: (value: number | null) => void;
  audioDurationMs: number;
  volume: number;
  setVolume: (value: number) => void;
  syncProgressFromAudio: () => void;
  syncDurationFromAudio: () => void;
  tracks: TrackMeta[];
  queue: QueueItem[];
  currentQueueItemId: string | null;
  canControlPlayback: boolean;
  canSeekPlayback: boolean;
  playbackMode: PlaybackMode;
  isTrackPlayable: (track: LocalPlaylistTrackRecord) => boolean;
  addToQueue: (track: LocalPlaylistTrackRecord) => void;
  playTrack: (track: LocalPlaylistTrackRecord) => Promise<void>;
  playTracks: (tracks: LocalPlaylistTrackRecord[], startIndex?: number) => Promise<void>;
  onPlay: () => void;
  onPause: (positionMs?: number) => void;
  onSeek: (positionMs: number) => Promise<PlaybackSnapshot | null>;
  onPrev: () => void;
  onNext: () => void;
  onCyclePlaybackMode: () => void;
  onPlayQueueItem: (queueItemId: string) => Promise<void>;
  onPlayNextQueueItem: (queueItemId: string) => Promise<void>;
  onRemoveQueueItem: (queueItemId: string) => Promise<void>;
  onRemoveQueueItems: (queueItemIds: string[]) => Promise<void>;
  onReorderQueue: (queueItemIds: string[]) => Promise<void>;
};

const LocalPlayerContext = createContext<LocalPlayerContextValue | null>(null);
const LocalPlayerProgressContext = createContext(0);

async function tryPlayAudioElement(
  audio: HTMLAudioElement,
  isCurrent: () => boolean
): Promise<boolean> {
  if (!isCurrent()) return false;
  try {
    await audio.play();
    return isCurrent();
  } catch {
    return false;
  }
}

export function LocalPlayerProvider({ children, active }: { children: ReactNode; active: boolean }) {
  const activeRef = useRef(active);
  activeRef.current = active;
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const queueRef = useRef<LocalPlaylistTrackRecord[]>([]);
  const playbackRecordsRef = useRef<LocalPlaylistTrackRecord[]>([]);
  const playbackSequenceKindRef = useRef<"queue" | "direct" | "playlist">("direct");
  const currentRecordRef = useRef<LocalPlaylistTrackRecord | null>(null);
  const currentIndexRef = useRef(0);
  const nextQueueItemIdRef = useRef<string | null>(null);
  const shuffleBagRef = useRef<string[]>([]);
  const playedHistoryRef = useRef<string[]>([]);
  const playRequestRef = useRef(0);
  const resolveAbortRef = useRef<AbortController | null>(null);
  const cacheAbortRef = useRef<AbortController | null>(null);
  const activeObjectUrlRef = useRef<string | null>(null);
  const progressRef = useRef(0);
  const revisionRef = useRef(0);
  const mediaEpochRef = useRef(0);
  const [queueRecords, setQueueRecords] = useState<LocalPlaylistTrackRecord[]>([]);
  const [currentRecord, setCurrentRecord] = useState<LocalPlaylistTrackRecord | null>(null);
  const [playback, setPlayback] = useState<PlaybackSnapshot | null>(null);
  const [progressMs, setProgressMs] = useState(0);
  const [seekDraft, setSeekDraft] = useState<number | null>(null);
  const [audioDurationMs, setAudioDurationMs] = useState(0);
  const [volume, setVolume] = useState(() => getAppSettings().playback.defaultVolume);
  const lastSettingsDefaultVolumeRef = useRef<number | null>(null);
  const [playbackMode, setPlaybackMode] = useState<PlaybackMode>(
    () => getAppSettings().playback.localPlaybackMode
  );

  useEffect(() => {
    queueRef.current = queueRecords;
  }, [queueRecords]);

  useEffect(() => {
    currentRecordRef.current = currentRecord;
  }, [currentRecord]);

  useEffect(() => {
    progressRef.current = progressMs;
  }, [progressMs]);

  useEffect(() => {
    setPlayback((current) => (current ? { ...current, playbackMode } : current));
  }, [playbackMode]);

  useEffect(() => {
    if (playbackMode !== "shuffle") {
      shuffleBagRef.current = [];
      return;
    }

    shuffleBagRef.current = synchronizeShuffleBagTrackIds(
      shuffleBagRef.current,
      playbackRecordsRef.current.map((track) => track.id),
      currentRecordRef.current?.id ?? null,
      playbackRecordsRef.current.map((track) => track.id)
    );
  }, [playbackMode]);

  useEffect(() => {
    const syncPlaybackSettings = () => {
      const settings = getAppSettings();
      const defaultVolumeChanged =
        lastSettingsDefaultVolumeRef.current === null ||
        lastSettingsDefaultVolumeRef.current !== settings.playback.defaultVolume;
      lastSettingsDefaultVolumeRef.current = settings.playback.defaultVolume;
      if (defaultVolumeChanged) {
        setVolume(settings.playback.defaultVolume);
      }
      setPlaybackMode(settings.playback.localPlaybackMode);
    };
    syncPlaybackSettings();
    window.addEventListener(appSettingsChangeEvent, syncPlaybackSettings);
    window.addEventListener("storage", syncPlaybackSettings);
    return () => {
      window.removeEventListener(appSettingsChangeEvent, syncPlaybackSettings);
      window.removeEventListener("storage", syncPlaybackSettings);
    };
  }, []);

  const revokeActiveObjectUrl = useCallback(() => {
    if (activeObjectUrlRef.current) {
      URL.revokeObjectURL(activeObjectUrlRef.current);
      activeObjectUrlRef.current = null;
    }
  }, []);

  useEffect(() => {
    const audio = audioRef.current;
    return () => {
      playRequestRef.current += 1;
      resolveAbortRef.current?.abort();
      cacheAbortRef.current?.abort();
      revokeActiveObjectUrl();
      audio?.pause();
    };
  }, [revokeActiveObjectUrl]);

  const isTrackPlayable = useCallback((track: LocalPlaylistTrackRecord) => {
    return isLocalRecordPlayable(track);
  }, []);

  const createPlaybackSnapshot = useCallback(
    (input: {
      record: LocalPlaylistTrackRecord | null;
      status: PlaybackSnapshot["status"];
      positionMs: number;
      startedAt?: string | null;
    }): PlaybackSnapshot | null => {
      if (!input.record) return null;

      revisionRef.current += 1;
      return buildLocalPlaybackSnapshot({
        ...input,
        playbackMode,
        playbackRevision: revisionRef.current,
        mediaEpoch: mediaEpochRef.current,
        nextQueueItemId: nextQueueItemIdRef.current,
        queue: queueRef.current
      });
    },
    [playbackMode]
  );

  const updateQueueRecord = useCallback((record: LocalPlaylistTrackRecord) => {
    const nextQueue = queueRef.current.map((item) =>
      item.id === record.id ? record : item
    );
    if (!nextQueue.some((item, index) => item !== queueRef.current[index])) return;
    queueRef.current = nextQueue;
    setQueueRecords(nextQueue);
    if (playbackSequenceKindRef.current === "queue") {
      playbackRecordsRef.current = nextQueue;
    } else if (playbackSequenceKindRef.current === "direct" && currentRecordRef.current) {
      playbackRecordsRef.current = [
        currentRecordRef.current,
        ...nextQueue.filter((candidate) => candidate.id !== currentRecordRef.current?.id)
      ];
    }
  }, []);

  const playRecords = useCallback(
    async (
      records: LocalPlaylistTrackRecord[],
      startIndex = 0,
      sequenceKind: "queue" | "direct" | "playlist" = "direct",
      options?: { recordHistory?: boolean; throwOnError?: boolean }
    ) => {
      if (!activeRef.current) return;
      nextQueueItemIdRef.current = null;
      const nextRecords = records.filter(
        (track, index, list) => list.findIndex((candidate) => candidate.id === track.id) === index
      );
      if (nextRecords.length === 0) return;

      const requestId = ++playRequestRef.current;
      resolveAbortRef.current?.abort();
      const resolveController = new AbortController();
      resolveAbortRef.current = resolveController;

      const quality = getAppSettings().playback.preferredAudioQuality;
      const normalizedStartIndex = Math.min(Math.max(0, startIndex), nextRecords.length - 1);
      const shouldSkipUnplayable = sequenceKind !== "direct" && playbackMode !== "single";
      const shouldWrapSequence =
        sequenceKind !== "direct" && playbackMode !== "shuffle" && playbackMode !== "single";
      const candidateCount = shouldSkipUnplayable ? nextRecords.length : 1;

      let selectedIndex = normalizedStartIndex;
      let record: LocalPlaylistTrackRecord | undefined;
      let mediaSource: ResolvedLocalAudioSource | null = null;
      let lastResolveError: unknown = null;

      for (let offset = 0; offset < candidateCount; offset += 1) {
        if (requestId !== playRequestRef.current || !activeRef.current) return;
        const candidateIndex =
          playbackMode === "shuffle" || shouldWrapSequence
            ? (normalizedStartIndex + offset) % nextRecords.length
            : normalizedStartIndex + offset;
        if (candidateIndex >= nextRecords.length) break;
        const candidate = nextRecords[candidateIndex];
        try {
          const resolvedSource = await resolveLocalRecordPlaybackSource(
            candidate,
            quality,
            resolveController.signal
          );
          if (resolvedSource) {
            selectedIndex = candidateIndex;
            record = candidate;
            mediaSource = resolvedSource;
            break;
          }
        } catch (error) {
          if (error instanceof Error && error.name === "AbortError") {
            return;
          }
          lastResolveError = error;
        }
      }

      if (requestId !== playRequestRef.current || !activeRef.current) {
        if (mediaSource?.objectUrl) {
          URL.revokeObjectURL(mediaSource.url);
        }
        return;
      }
      if (!record || !mediaSource) {
        if (options?.throwOnError) {
          if (lastResolveError instanceof Error) {
            throw lastResolveError;
          }
          throw new Error("未找到可播放的音频流。");
        }
        return;
      }

      const audio = audioRef.current;
      if (!audio) {
        if (mediaSource.objectUrl) {
          URL.revokeObjectURL(mediaSource.url);
        }
        return;
      }

      mediaEpochRef.current += 1;
      playbackSequenceKindRef.current = sequenceKind;
      if (options?.recordHistory !== false) {
        playedHistoryRef.current = pushPlayedTrackHistory(
          playedHistoryRef.current,
          currentRecordRef.current?.id,
          record.id
        );
      }
      if (playbackMode === "shuffle") {
        shuffleBagRef.current = shuffleBagRef.current.filter((trackId) => trackId !== record.id);
      }

      const nextQueue = queueRef.current.map((item) =>
        item.id === record.id ? record : item
      );
      if (nextQueue.some((item, index) => item !== queueRef.current[index])) {
        queueRef.current = nextQueue;
        setQueueRecords(nextQueue);
      }
      playbackRecordsRef.current = sequenceKind === "queue" ? nextQueue : nextRecords;
      currentIndexRef.current =
        sequenceKind === "queue"
          ? nextQueue.findIndex((item) => item.id === record.id)
          : selectedIndex;

      currentRecordRef.current = record;
      setCurrentRecord(record);
      setProgressMs(0);
      setSeekDraft(null);
      setAudioDurationMs(record.durationMs);
      setPlayback(createPlaybackSnapshot({ record, status: "paused", positionMs: 0 }));

      audio.pause();
      revokeActiveObjectUrl();
      if (mediaSource.objectUrl) {
        activeObjectUrlRef.current = mediaSource.url;
      }
      audio.volume = Math.max(0, Math.min(1, volume));
      applyAudioSource(audio, mediaSource);
      audio.load();

      cacheAbortRef.current?.abort();
      if (!mediaSource.cacheHit && !record.localRelativePath) {
        const cacheController = new AbortController();
        cacheAbortRef.current = cacheController;
        const cacheRecord = record;
        const cacheSource = mediaSource;
        scheduleDeferredAudioCache(
          audio,
          () => {
            void cacheDirectStreamToLocalRoot({
              provider: cacheRecord.provider,
              trackId: cacheRecord.providerTrackId,
              quality,
              url: cacheSource.url,
              useCredentials: cacheSource.useCredentials,
              mimeType: cacheSource.mimeType,
              signal: cacheController.signal
            });
          },
          cacheController.signal
        );
      }

      // Fetch lyrics lazily in the background when missing.
      const playingRecord = record;
      if (
        !playingRecord.lyrics &&
        !playingRecord.localRelativePath &&
        (playingRecord.provider === "netease" ||
          playingRecord.provider === "qqmusic" ||
          playingRecord.provider === "bilibili")
      ) {
        void fetchProviderLyricsCached(playingRecord.provider, playingRecord.providerTrackId)
          .then((lyricsResponse) => {
            if (currentRecordRef.current?.id !== playingRecord.id) return;
            const lyrics = (lyricsResponse.wordSyncedLyric ?? lyricsResponse.plainLyric)?.trim() || null;
            const translatedLyrics = lyricsResponse.translatedLyric?.trim() || null;
            const romanizedLyrics = lyricsResponse.romanizedLyric?.trim() || null;
            if (!lyrics && !translatedLyrics && !romanizedLyrics) return;
            const updated: LocalPlaylistTrackRecord = {
              ...currentRecordRef.current,
              lyrics,
              translatedLyrics,
              romanizedLyrics
            };
            currentRecordRef.current = updated;
            setCurrentRecord(updated);
            updateQueueRecord(updated);
          })
          .catch(() => undefined);
      }

      const played = await tryPlayAudioElement(
        audio,
        () => activeRef.current && requestId === playRequestRef.current
      );
      if (!activeRef.current) {
        audio.pause();
        return;
      }
      if (requestId !== playRequestRef.current) return;
      if (played) {
        const startedAt = new Date(Date.now() - audio.currentTime * 1000).toISOString();
        setPlayback(
          createPlaybackSnapshot({
            record: currentRecordRef.current ?? record,
            status: "playing",
            positionMs: audio.currentTime * 1000,
            startedAt
          })
        );
      } else {
        setPlayback(
          createPlaybackSnapshot({
            record: currentRecordRef.current ?? record,
            status: "paused",
            positionMs: 0
          })
        );
      }
    },
    [createPlaybackSnapshot, playbackMode, revokeActiveObjectUrl, updateQueueRecord, volume]
  );

  const playTrack = useCallback(
    async (track: LocalPlaylistTrackRecord) => {
      if (!activeRef.current) throw new Error("请先退出房间，再播放个人歌曲。");
      const existingIndex = queueRef.current.findIndex((candidate) => candidate.id === track.id);
      if (existingIndex >= 0) {
        const nextQueue = queueRef.current.map((item, idx) =>
          idx === existingIndex ? track : item
        );
        queueRef.current = nextQueue;
        setQueueRecords(nextQueue);
        await playRecords(nextQueue, existingIndex, "queue", { throwOnError: true });
        return;
      }

      const nextQueue = [...queueRef.current, track];
      queueRef.current = nextQueue;
      setQueueRecords(nextQueue);
      if (playbackMode === "shuffle") {
        shuffleBagRef.current = synchronizeShuffleBagTrackIds(
          shuffleBagRef.current,
          nextQueue.map((item) => item.id),
          currentRecordRef.current?.id ?? null,
          [track.id]
        );
      }
      await playRecords(nextQueue, nextQueue.length - 1, "queue", { throwOnError: true });
    },
    [playbackMode, playRecords]
  );

  const playTracks = useCallback(
    async (tracksToPlay: LocalPlaylistTrackRecord[], startIndex?: number) => {
      if (!activeRef.current) throw new Error("请先退出房间，再播放个人歌曲。");
      const uniqueTracks = tracksToPlay.filter(
        (track, index, list) => list.findIndex((candidate) => candidate.id === track.id) === index
      );
      if (uniqueTracks.length === 0) return;

      queueRef.current = uniqueTracks;
      setQueueRecords(uniqueTracks);
      playedHistoryRef.current = [];

      const selection = resolveBatchPlaySelection({
        tracks: uniqueTracks,
        playbackMode,
        startIndex,
        isPlayable: isTrackPlayable
      });
      shuffleBagRef.current = selection.shuffleBag;
      if (selection.selectedIndex >= 0) {
        await playRecords(uniqueTracks, selection.selectedIndex, "queue", { throwOnError: true });
      }
    },
    [isTrackPlayable, playbackMode, playRecords]
  );

  const addToQueue = useCallback(
    (track: LocalPlaylistTrackRecord) => {
      if (queueRef.current.some((candidate) => candidate.id === track.id)) {
        return;
      }

      const nextQueue = [...queueRef.current, track];
      queueRef.current = nextQueue;
      setQueueRecords(nextQueue);

      if (playbackSequenceKindRef.current === "queue") {
        const currentId = currentRecordRef.current?.id;
        playbackRecordsRef.current = nextQueue;
        currentIndexRef.current = Math.max(
          0,
          nextQueue.findIndex((candidate) => candidate.id === currentId)
        );
      } else if (playbackSequenceKindRef.current === "direct" && currentRecordRef.current) {
        playbackRecordsRef.current = [
          currentRecordRef.current,
          ...nextQueue.filter((candidate) => candidate.id !== currentRecordRef.current?.id)
        ];
        currentIndexRef.current = 0;
      }
      if (playbackMode === "shuffle") {
        shuffleBagRef.current = synchronizeShuffleBagTrackIds(
          shuffleBagRef.current,
          playbackRecordsRef.current.map((item) => item.id),
          currentRecordRef.current?.id ?? null,
          [track.id]
        );
      }
    },
    [playbackMode]
  );

  const onPlay = useCallback(async () => {
    if (!activeRef.current) return;
    const record = currentRecordRef.current;
    const audio = audioRef.current;
    if (!audio) return;

    if (!record) {
      const records = queueRef.current;
      if (records.length === 0) return;
      const preferredQueueIndex = nextQueueItemIdRef.current
        ? records.findIndex(
            (track) => buildLocalQueueItemId(track.id) === nextQueueItemIdRef.current
          )
        : -1;
      let startQueueIndex = preferredQueueIndex;
      if (startQueueIndex < 0) {
        if (playbackMode === "shuffle") {
          const selection = takeNextShuffleTrack(records, shuffleBagRef.current, null, isTrackPlayable);
          shuffleBagRef.current = selection.bag;
          startQueueIndex = selection.track
            ? records.findIndex((track) => track.id === selection.track?.id)
            : records.findIndex((track) => isTrackPlayable(track));
        } else {
          startQueueIndex = records.findIndex((track) => isTrackPlayable(track));
        }
      }
      if (startQueueIndex >= 0) {
        await playRecords(records, startQueueIndex, "queue");
      }
      return;
    }

    const requestId = ++playRequestRef.current;
    const played = await tryPlayAudioElement(
      audio,
      () => activeRef.current && requestId === playRequestRef.current
    );
    if (!activeRef.current) {
      audio.pause();
      return;
    }
    if (!played || requestId !== playRequestRef.current) return;
    setPlayback(
      createPlaybackSnapshot({
        record,
        status: "playing",
        positionMs: audio.currentTime * 1000,
        startedAt: new Date(Date.now() - audio.currentTime * 1000).toISOString()
      })
    );
  }, [createPlaybackSnapshot, isTrackPlayable, playbackMode, playRecords]);

  const onPause = useCallback(
    (positionMs?: number) => {
      playRequestRef.current += 1;
      const record = currentRecordRef.current;
      const audio = audioRef.current;
      if (!record || !audio) return;

      audio.pause();
      const nextPositionMs = positionMs ?? audio.currentTime * 1000;
      setProgressMs(nextPositionMs);
      setPlayback(createPlaybackSnapshot({ record, status: "paused", positionMs: nextPositionMs }));
    },
    [createPlaybackSnapshot]
  );

  // Pause personal playback when a room becomes active.
  useLayoutEffect(() => {
    if (active) return;
    playRequestRef.current += 1;
    setSeekDraft(null);
    onPause();
  }, [active, onPause]);

  const clearCurrentPlayback = useCallback(() => {
    playRequestRef.current += 1;
    resolveAbortRef.current?.abort();
    cacheAbortRef.current?.abort();
    revokeActiveObjectUrl();
    nextQueueItemIdRef.current = null;
    const audio = audioRef.current;
    audio?.pause();
    if (audio) {
      audio.removeAttribute("src");
      audio.load();
    }
    mediaEpochRef.current += 1;
    playbackRecordsRef.current = [];
    currentIndexRef.current = 0;
    playbackSequenceKindRef.current = "direct";
    currentRecordRef.current = null;
    setCurrentRecord(null);
    setPlayback(null);
    setProgressMs(0);
    setSeekDraft(null);
    setAudioDurationMs(0);
  }, [revokeActiveObjectUrl]);

  const onSeek = useCallback(
    async (positionMs: number) => {
      if (!activeRef.current) return null;
      const record = currentRecordRef.current;
      const audio = audioRef.current;
      if (!record || !audio) return null;

      const duration = audioDurationMs || record.durationMs;
      const boundedPosition =
        duration > 0 ? Math.min(Math.max(0, positionMs), duration) : Math.max(0, positionMs);
      audio.currentTime = boundedPosition / 1000;
      setProgressMs(boundedPosition);
      const nextPlayback = createPlaybackSnapshot({
        record,
        status: audio.paused ? "paused" : "playing",
        positionMs: boundedPosition,
        startedAt: audio.paused
          ? null
          : new Date(Date.now() - boundedPosition).toISOString()
      });
      setPlayback(nextPlayback);
      return nextPlayback;
    },
    [audioDurationMs, createPlaybackSnapshot]
  );

  const stopAtEnd = useCallback(() => {
    const record = currentRecordRef.current;
    const audio = audioRef.current;
    if (!record) return;

    const durationMs = audioDurationMs || record.durationMs;
    if (audio && durationMs > 0) {
      audio.currentTime = durationMs / 1000;
      audio.pause();
    }
    setProgressMs(durationMs);
    setPlayback(createPlaybackSnapshot({ record, status: "paused", positionMs: durationMs }));
  }, [audioDurationMs, createPlaybackSnapshot]);

  const findPlayableIndex = useCallback(
    (startIndex: number, direction: 1 | -1) => {
      const records = playbackRecordsRef.current;
      if (records.length === 0) return -1;
      if (records.length === 1) {
        const candidate = records[0];
        return candidate && isTrackPlayable(candidate) ? 0 : -1;
      }

      for (let offset = 1; offset <= records.length; offset += 1) {
        const index =
          (((startIndex + direction * offset) % records.length) + records.length) %
          records.length;
        const candidate = records[index];
        if (candidate && isTrackPlayable(candidate)) {
          return index;
        }
      }
      return -1;
    },
    [isTrackPlayable]
  );

  const onPrev = useCallback(() => {
    if (!activeRef.current) return;
    if (progressRef.current > 3000) {
      void onSeek(0);
      return;
    }
    if (playbackMode === "shuffle") {
      const records = playbackRecordsRef.current;
      const popped = popPreviousPlayedTrackIndex(
        playedHistoryRef.current,
        records,
        currentRecordRef.current?.id
      );
      playedHistoryRef.current = popped.remainingHistory;
      if (popped.index >= 0) {
        void playRecords(records, popped.index, playbackSequenceKindRef.current, {
          recordHistory: false
        });
        return;
      }
    }
    const nextIndex = findPlayableIndex(currentIndexRef.current, -1);
    if (nextIndex >= 0) {
      void playRecords(
        playbackRecordsRef.current,
        nextIndex,
        playbackSequenceKindRef.current,
        { recordHistory: false }
      );
    }
  }, [findPlayableIndex, onSeek, playRecords, playbackMode]);

  const onNext = useCallback(async () => {
    if (!activeRef.current) return;
    const records = playbackRecordsRef.current;
    const queuedNextId = nextQueueItemIdRef.current;
    if (queuedNextId) {
      nextQueueItemIdRef.current = null;
      const nextIndex = records.findIndex(
        (track) => buildLocalQueueItemId(track.id) === queuedNextId
      );
      const currentId = currentRecordRef.current?.id ?? null;
      if (nextIndex >= 0 && records[nextIndex]?.id !== currentId && isTrackPlayable(records[nextIndex]!)) {
        await playRecords(records, nextIndex, playbackSequenceKindRef.current);
        return;
      }
    }

    if (playbackMode === "shuffle") {
      const currentTrackId =
        records[currentIndexRef.current]?.id ?? currentRecordRef.current?.id ?? null;
      const selection = takeNextShuffleTrack(
        records,
        shuffleBagRef.current,
        currentTrackId,
        isTrackPlayable
      );
      shuffleBagRef.current = selection.bag;
      if (selection.track) {
        const nextIndex = records.findIndex((track) => track.id === selection.track?.id);
        if (nextIndex >= 0) {
          void playRecords(records, nextIndex, playbackSequenceKindRef.current);
          return;
        }
      }
      stopAtEnd();
      return;
    }

    const nextIndex = findPlayableIndex(currentIndexRef.current, 1);
    if (nextIndex >= 0) {
      void playRecords(
        playbackRecordsRef.current,
        nextIndex,
        playbackSequenceKindRef.current
      );
    } else {
      stopAtEnd();
    }
  }, [findPlayableIndex, isTrackPlayable, playbackMode, playRecords, stopAtEnd]);

  const onCyclePlaybackMode = useCallback(() => {
    const nextMode =
      playbackMode === "sequence"
        ? "shuffle"
        : playbackMode === "shuffle"
          ? "single"
          : "sequence";
    setPlaybackMode(nextMode);
    updateAppSettings({ playback: { localPlaybackMode: nextMode } });
  }, [playbackMode]);

  const handleAudioEnded = useCallback(() => {
    if (playbackMode === "single" && !nextQueueItemIdRef.current) {
      const audio = audioRef.current;
      const record = currentRecordRef.current;
      if (audio && record && audio.src && !audio.error) {
        audio.currentTime = 0;
        setProgressMs(0);
        const requestId = ++playRequestRef.current;
        void tryPlayAudioElement(
          audio,
          () => activeRef.current && requestId === playRequestRef.current
        ).then((ok) => {
          if (!activeRef.current || requestId !== playRequestRef.current) return;
          setPlayback(
            createPlaybackSnapshot({
              record,
              status: ok ? "playing" : "paused",
              positionMs: 0,
              startedAt: ok ? new Date().toISOString() : null
            })
          );
        });
        return;
      }
      void playRecords(
        playbackRecordsRef.current,
        currentIndexRef.current,
        playbackSequenceKindRef.current
      );
      return;
    }
    void onNext();
  }, [createPlaybackSnapshot, onNext, playbackMode, playRecords]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    audio.volume = Math.max(0, Math.min(1, volume));
    const handleEnded = () => handleAudioEnded();
    const handleTimeUpdate = () => {
      if (Number.isFinite(audio.currentTime)) {
        setProgressMs(Math.round(audio.currentTime * 1000));
      }
    };
    const handleDurationChange = () => {
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        setAudioDurationMs(Math.round(audio.duration * 1000));
      }
    };
    audio.addEventListener("ended", handleEnded);
    audio.addEventListener("timeupdate", handleTimeUpdate);
    audio.addEventListener("durationchange", handleDurationChange);
    return () => {
      audio.removeEventListener("ended", handleEnded);
      audio.removeEventListener("timeupdate", handleTimeUpdate);
      audio.removeEventListener("durationchange", handleDurationChange);
    };
  }, [currentRecord, handleAudioEnded, volume]);

  const syncProgressFromAudio = useCallback(() => {
    const audio = audioRef.current;
    if (audio && Number.isFinite(audio.currentTime)) {
      setProgressMs(Math.round(audio.currentTime * 1000));
    }
  }, []);

  const syncDurationFromAudio = useCallback(() => {
    const audio = audioRef.current;
    if (audio && Number.isFinite(audio.duration) && audio.duration > 0) {
      setAudioDurationMs(Math.round(audio.duration * 1000));
    } else if (currentRecordRef.current?.durationMs) {
      setAudioDurationMs(currentRecordRef.current.durationMs);
    }
  }, []);

  const onPlayQueueItem = useCallback(
    async (queueItemId: string) => {
      const index = queueRef.current.findIndex(
        (track) => buildLocalQueueItemId(track.id) === queueItemId
      );
      if (index >= 0) await playRecords(queueRef.current, index, "queue");
    },
    [playRecords]
  );

  const onPlayNextQueueItem = useCallback(async (queueItemId: string) => {
    const index = queueRef.current.findIndex(
      (track) => buildLocalQueueItemId(track.id) === queueItemId
    );
    const currentQueueItemId = currentRecordRef.current
      ? buildLocalQueueItemId(currentRecordRef.current.id)
      : null;
    if (index < 0 || queueItemId === currentQueueItemId) return;

    nextQueueItemIdRef.current = queueItemId;
    setPlayback((current) =>
      current
        ? {
            ...current,
            nextQueueItemId: queueItemId,
            playbackRevision: current.playbackRevision + 1
          }
        : current
    );
  }, []);

  const onRemoveQueueItems = useCallback(
    async (queueItemIds: string[]) => {
      if (queueItemIds.length === 0) return;
      const removedSet = new Set(queueItemIds);
      const previousQueue = queueRef.current;
      const removedTracks = previousQueue.filter((track) =>
        removedSet.has(buildLocalQueueItemId(track.id))
      );
      if (removedTracks.length === 0) return;

      const removedTrackIds = new Set(removedTracks.map((track) => track.id));
      let removedBeforeCurrent = 0;
      const boundedCurrentIndex = Math.min(currentIndexRef.current, previousQueue.length);
      for (let index = 0; index < boundedCurrentIndex; index += 1) {
        if (removedTrackIds.has(previousQueue[index].id)) {
          removedBeforeCurrent += 1;
        }
      }

      const nextRecords = previousQueue.filter((track) => !removedTrackIds.has(track.id));
      if (nextQueueItemIdRef.current && removedSet.has(nextQueueItemIdRef.current)) {
        nextQueueItemIdRef.current = null;
        setPlayback((current) =>
          current
            ? {
                ...current,
                nextQueueItemId: null,
                playbackRevision: current.playbackRevision + 1
              }
            : current
        );
      }

      shuffleBagRef.current = shuffleBagRef.current.filter(
        (trackId) => !removedTrackIds.has(trackId)
      );
      queueRef.current = nextRecords;
      setQueueRecords(nextRecords);

      if (playbackSequenceKindRef.current === "queue") {
        playbackRecordsRef.current = nextRecords;
        currentIndexRef.current -= removedBeforeCurrent;
      } else if (playbackSequenceKindRef.current === "direct" && currentRecordRef.current) {
        playbackRecordsRef.current = [
          currentRecordRef.current,
          ...nextRecords.filter((track) => track.id !== currentRecordRef.current?.id)
        ];
        currentIndexRef.current = 0;
      }

      if (currentRecordRef.current && removedTrackIds.has(currentRecordRef.current.id)) {
        onPause();
      }
    },
    [onPause]
  );

  const onRemoveQueueItem = useCallback(
    async (queueItemId: string) => {
      await onRemoveQueueItems([queueItemId]);
    },
    [onRemoveQueueItems]
  );

  useEffect(() => {
    if (!currentRecord) return;
    if (queueRecords.some((track) => track.id === currentRecord.id)) return;
    clearCurrentPlayback();
  }, [clearCurrentPlayback, currentRecord, queueRecords]);

  const onReorderQueue = useCallback(async (queueItemIds: string[]) => {
    const recordsByQueueId = new Map(
      queueRef.current.map((track) => [buildLocalQueueItemId(track.id), track] as const)
    );
    const nextRecords = queueItemIds
      .map((queueItemId) => recordsByQueueId.get(queueItemId))
      .filter((track): track is LocalPlaylistTrackRecord => Boolean(track));
    if (nextRecords.length !== queueRef.current.length) return;
    const currentId = currentRecordRef.current?.id;
    queueRef.current = nextRecords;
    setQueueRecords(nextRecords);
    if (playbackSequenceKindRef.current === "queue") {
      playbackRecordsRef.current = nextRecords;
      currentIndexRef.current = Math.max(
        0,
        nextRecords.findIndex((track) => track.id === currentId)
      );
    } else if (playbackSequenceKindRef.current === "direct" && currentRecordRef.current) {
      playbackRecordsRef.current = [
        currentRecordRef.current,
        ...nextRecords.filter((track) => track.id !== currentRecordRef.current?.id)
      ];
      currentIndexRef.current = 0;
    }
  }, []);

  const currentTrack = useMemo(
    () => (currentRecord ? toTrackMeta(currentRecord) : null),
    [currentRecord]
  );
  const tracks = useMemo(() => queueRecords.map(toTrackMeta), [queueRecords]);
  const queue = useMemo(
    () =>
      queueRecords.map((track, position) => ({
        id: buildLocalQueueItemId(track.id),
        trackId: track.id,
        requestedBy: "个人队列",
        requestedById: localQueueOwnerId,
        source: "manual" as const,
        sourceSeedTrackId: null,
        position,
        createdAt: track.createdAt
      })),
    [queueRecords]
  );

  const value = useMemo<LocalPlayerContextValue>(
    () => ({
      audioRef,
      playback,
      currentTrack,
      seekDraft,
      setSeekDraft,
      audioDurationMs,
      volume,
      setVolume,
      syncProgressFromAudio,
      syncDurationFromAudio,
      tracks,
      queue,
      currentQueueItemId:
        currentRecord && queueRecords.some((track) => track.id === currentRecord.id)
          ? buildLocalQueueItemId(currentRecord.id)
          : null,
      canControlPlayback: active && Boolean(currentRecord || queueRecords.length > 0),
      canSeekPlayback: active && Boolean(currentRecord),
      playbackMode,
      isTrackPlayable,
      addToQueue,
      playTrack,
      playTracks,
      onPlay,
      onPause,
      onSeek,
      onPrev,
      onNext,
      onCyclePlaybackMode,
      onPlayQueueItem,
      onPlayNextQueueItem,
      onRemoveQueueItem,
      onRemoveQueueItems,
      onReorderQueue
    }),
    [
      active,
      audioDurationMs,
      currentRecord,
      currentTrack,
      addToQueue,
      isTrackPlayable,
      onCyclePlaybackMode,
      onNext,
      onPause,
      onPlay,
      onPlayQueueItem,
      onPlayNextQueueItem,
      onPrev,
      onRemoveQueueItem,
      onRemoveQueueItems,
      onReorderQueue,
      onSeek,
      playTrack,
      playTracks,
      playback,
      playbackMode,
      queue,
      seekDraft,
      syncDurationFromAudio,
      syncProgressFromAudio,
      tracks,
      volume,
      queueRecords
    ]
  );

  return (
    <LocalPlayerContext.Provider value={value}>
      <LocalPlayerProgressContext.Provider value={progressMs}>
        <audio
          ref={audioRef}
          className="hidden"
          data-testid="personal-audio"
          loop={playbackMode === "single" && !playback?.nextQueueItemId}
          playsInline
          onLoadedMetadata={() => {
            syncDurationFromAudio();
            syncProgressFromAudio();
          }}
          onDurationChange={syncDurationFromAudio}
          onPlay={() => {
            if (!activeRef.current) audioRef.current?.pause();
            syncProgressFromAudio();
          }}
          onPause={syncProgressFromAudio}
          onSeeked={() => {
            syncProgressFromAudio();
            const audio = audioRef.current;
            const record = currentRecordRef.current;
            if (
              playbackMode === "single" &&
              !nextQueueItemIdRef.current &&
              audio &&
              record &&
              !audio.paused &&
              audio.currentTime < 1
            ) {
              const currentMs = Math.round(audio.currentTime * 1000);
              setPlayback(
                createPlaybackSnapshot({
                  record,
                  status: "playing",
                  positionMs: currentMs,
                  startedAt: new Date(Date.now() - currentMs).toISOString()
                })
              );
            }
          }}
        />
        {children}
      </LocalPlayerProgressContext.Provider>
    </LocalPlayerContext.Provider>
  );
}

export function useLocalPlayer() {
  const context = useContext(LocalPlayerContext);
  if (!context) {
    throw new Error("useLocalPlayer must be used within LocalPlayerProvider");
  }
  return context;
}

export function usePlayerProgressMs() {
  return useContext(LocalPlayerProgressContext);
}
