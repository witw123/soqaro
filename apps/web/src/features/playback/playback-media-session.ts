import type { PlaybackSnapshot, TrackMeta } from "@soqaro/shared";
import { notifyTrackChange } from "@/features/playback/system-notifications";
import { capacitorPlugin, isCapacitorRuntime, listenTauri } from "@/lib/desktop/tauri";

export type BrowserMediaSessionActionHandlers = {
  onPlay?: () => void | Promise<unknown>;
  onPause?: () => void | Promise<unknown>;
  onToggle?: () => void | Promise<unknown>;
  onStop?: () => void | Promise<unknown>;
  onPreviousTrack?: () => void | Promise<unknown>;
  onNextTrack?: () => void | Promise<unknown>;
  getPositionMs?: () => number;
  onSeek?: (positionMs: number) => void | Promise<unknown>;
};

type BrowserMediaSession = {
  metadata: MediaMetadata | null;
  playbackState: MediaSessionPlaybackState;
  setActionHandler: (
    action: MediaSessionAction,
    handler: MediaSessionActionHandler | null
  ) => void;
  setPositionState?: (state: MediaPositionState) => void;
};

const mediaSessionActions: MediaSessionAction[] = [
  "play",
  "pause",
  "stop",
  "previoustrack",
  "nexttrack",
  "seekbackward",
  "seekforward",
  "seekto"
];

function getBrowserMediaSession(): BrowserMediaSession | null {
  if (typeof navigator === "undefined" || !("mediaSession" in navigator)) {
    return null;
  }

  return navigator.mediaSession as BrowserMediaSession;
}

// Android Capacitor: once the native SystemMediaControls plugin exists it
// owns the system media session, and the WebView's own MediaSession
// passthrough is unreliable — running both would surface duplicate entries.
// Tauri keeps the browser path because Windows SMTC is driven by it.
function nativeSystemMediaOwnsSession() {
  return isCapacitorRuntime() && Boolean(capacitorPlugin("SystemMediaControls"));
}

function invokeMediaSessionAction(action: (() => void | Promise<unknown>) | undefined) {
  if (!action) return;
  void Promise.resolve(action()).catch(() => undefined);
}

export function installBrowserMediaSessionActionHandlers(
  input: BrowserMediaSessionActionHandlers
) {
  const mediaSession = getBrowserMediaSession();

  let unlistenTauriMediaKeys: (() => void) | undefined;
  let disposed = false;
  void listenTauri<string>("media-key", (key) => {
    if (disposed) return;
    switch (key) {
      case "play-pause":
        invokeMediaSessionAction(input.onToggle);
        break;
      case "next-track":
        invokeMediaSessionAction(input.onNextTrack);
        break;
      case "previous-track":
        invokeMediaSessionAction(input.onPreviousTrack);
        break;
      case "stop":
        invokeMediaSessionAction(input.onStop ?? input.onPause);
        break;
    }
  }).then((unlisten) => {
    if (disposed) unlisten?.();
    else unlistenTauriMediaKeys = unlisten;
  });

  if (!mediaSession || typeof mediaSession.setActionHandler !== "function" || nativeSystemMediaOwnsSession()) {
    return () => {
      disposed = true;
      unlistenTauriMediaKeys?.();
    };
  }

  const handlers: Partial<Record<MediaSessionAction, MediaSessionActionHandler>> = {
    play: () => invokeMediaSessionAction(input.onPlay),
    pause: () => invokeMediaSessionAction(input.onPause),
    stop: () => invokeMediaSessionAction(input.onStop ?? input.onPause),
    previoustrack: () => invokeMediaSessionAction(input.onPreviousTrack),
    nexttrack: () => invokeMediaSessionAction(input.onNextTrack),
    seekbackward: (details) => {
      const offsetMs = Math.max(1, (details.seekOffset ?? 10) * 1000);
      invokeMediaSessionAction(() => input.onSeek?.(
        Math.max(0, getCurrentPositionMs(input.getPositionMs) - offsetMs)
      ));
    },
    seekforward: (details) => {
      const offsetMs = Math.max(1, (details.seekOffset ?? 10) * 1000);
      invokeMediaSessionAction(() => input.onSeek?.(
        getCurrentPositionMs(input.getPositionMs) + offsetMs
      ));
    },
    seekto: (details) => {
      const seekTime = details.seekTime;
      if (typeof seekTime !== "number" || !Number.isFinite(seekTime)) return;
      invokeMediaSessionAction(() => input.onSeek?.(Math.max(0, seekTime * 1000)));
    }
  };

  for (const action of mediaSessionActions) {
    try {
      mediaSession.setActionHandler(action, handlers[action] ?? null);
    } catch {
      // Browsers expose the API before supporting every individual action.
    }
  }

  return () => {
    disposed = true;
    unlistenTauriMediaKeys?.();
    for (const action of mediaSessionActions) {
      try {
        mediaSession.setActionHandler(action, null);
      } catch {
        // Cleanup is best effort because action support varies by browser.
      }
    }
  };
}

let lastTrackNotifiedId = "";

type MediaSessionSyncCache = {
  metadataKey: string | null;
  playbackState: MediaSessionPlaybackState | null;
  lastPositionSyncAtMs: number;
  lastPositionSec: number | null;
  lastDurationSec: number | null;
};

const mediaSessionSyncCaches = new WeakMap<BrowserMediaSession, MediaSessionSyncCache>();
const POSITION_STATE_SYNC_INTERVAL_MS = 1_000;
const POSITION_JUMP_THRESHOLD_SEC = 1.5;

function getSyncCache(mediaSession: BrowserMediaSession): MediaSessionSyncCache {
  let cache = mediaSessionSyncCaches.get(mediaSession);
  if (!cache) {
    cache = {
      metadataKey: null,
      playbackState: null,
      lastPositionSyncAtMs: 0,
      lastPositionSec: null,
      lastDurationSec: null
    };
    mediaSessionSyncCaches.set(mediaSession, cache);
  }
  return cache;
}

export function syncBrowserMediaSession(input: {
  track: TrackMeta | null | undefined;
  playback: Pick<PlaybackSnapshot, "currentTrackId" | "status" | "positionMs"> | null | undefined;
  positionMs?: number | null;
}) {
  const mediaSession = getBrowserMediaSession();
  const track = input.track;
  const playback = input.playback;

  if (track && playback?.status === "playing" && playback.currentTrackId === track.id) {
    if (lastTrackNotifiedId !== track.id) {
      lastTrackNotifiedId = track.id;
      notifyTrackChange({
        title: track.title,
        artist: track.artist,
        artworkUrl: track.artworkUrl
      });
    }
  }

  if (nativeSystemMediaOwnsSession()) return;

  if (!mediaSession) return;

  const cache = getSyncCache(mediaSession);

  if (!track || !playback?.currentTrackId || playback.currentTrackId !== track.id) {
    if (cache.metadataKey !== null || mediaSession.metadata !== null) {
      mediaSession.metadata = null;
      cache.metadataKey = null;
    }
    if (cache.playbackState !== "none") {
      mediaSession.playbackState = "none";
      cache.playbackState = "none";
    }
    cache.lastPositionSec = null;
    cache.lastDurationSec = null;
    cache.lastPositionSyncAtMs = 0;
    return;
  }

  const albumName = track.album ?? "音乐房";
  const nextMetadataKey = `${track.id}|${track.title}|${track.artist}|${albumName}|${track.artworkUrl ?? ""}`;
  const metadataChanged = cache.metadataKey !== nextMetadataKey;

  if (metadataChanged && typeof MediaMetadata !== "undefined") {
    try {
      const artworkUrl = track.artworkUrl;
      // The library exposes a single artwork URL, so each entry declares the
      // same source at a different size hint; OS surfaces pick the one that
      // best matches their notification artwork instead of stretching one.
      const artwork = artworkUrl
        ? ["96x96", "256x256", "512x512"].map((sizes) => ({
          src: artworkUrl,
          sizes,
          type: "image/*"
        }))
        : [];
      mediaSession.metadata = new MediaMetadata({
        title: track.title,
        artist: track.artist,
        album: albumName,
        artwork
      });
      cache.metadataKey = nextMetadataKey;
    } catch {
      mediaSession.metadata = null;
      cache.metadataKey = null;
    }
  }

  const nextPlaybackState: MediaSessionPlaybackState =
    playback.status === "playing" ? "playing" : "paused";
  const playbackStateChanged = cache.playbackState !== nextPlaybackState;
  if (playbackStateChanged) {
    mediaSession.playbackState = nextPlaybackState;
    cache.playbackState = nextPlaybackState;
  }

  const duration = track.durationMs / 1000;
  const position = Math.min(
    duration,
    Math.max(0, (input.positionMs ?? playback.positionMs) / 1000)
  );
  if (
    mediaSession.setPositionState &&
    Number.isFinite(duration) &&
    duration > 0 &&
    Number.isFinite(position)
  ) {
    const now = Date.now();
    const elapsedSec =
      cache.lastPositionSyncAtMs > 0 ? Math.max(0, (now - cache.lastPositionSyncAtMs) / 1000) : 0;
    const expectedPositionSec =
      cache.lastPositionSec !== null
        ? cache.lastPositionSec + (nextPlaybackState === "playing" ? elapsedSec : 0)
        : null;
    const positionJumped =
      expectedPositionSec === null ||
      Math.abs(position - expectedPositionSec) >= POSITION_JUMP_THRESHOLD_SEC;
    const durationChanged =
      cache.lastDurationSec === null || Math.abs(cache.lastDurationSec - duration) >= 0.5;
    const intervalElapsed = now - cache.lastPositionSyncAtMs >= POSITION_STATE_SYNC_INTERVAL_MS;

    if (metadataChanged || playbackStateChanged || durationChanged || positionJumped || intervalElapsed) {
      try {
        mediaSession.setPositionState({ duration, position, playbackRate: 1 });
        cache.lastPositionSec = position;
        cache.lastDurationSec = duration;
        cache.lastPositionSyncAtMs = now;
      } catch {
        // Position state is optional and rejects invalid or stale timelines.
      }
    }
  }
}

function getCurrentPositionMs(getPositionMs: (() => number) | undefined) {
  const positionMs = getPositionMs?.() ?? 0;
  return Number.isFinite(positionMs) ? Math.max(0, positionMs) : 0;
}
