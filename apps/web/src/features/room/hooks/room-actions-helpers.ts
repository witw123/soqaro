import type { PlaybackSnapshot } from "@soqaro/shared";

export type PlaybackMutationTarget = Pick<
  PlaybackSnapshot,
  "currentTrackId" | "currentQueueItemId"
> & {
  startedAt?: string | null;
  startAt?: string | null;
  status?: PlaybackSnapshot["status"];
};

export type PlaybackMutationOptions = {
  refreshSnapshotOnSuccess?: boolean;
  requireSameTimelineAnchor?: boolean;
  preserveExpectedVersion?: boolean;
  silentOnConflictSkip?: boolean;
  returnSnapshotOnConflictSkip?: boolean;
  expectedPlayback?: PlaybackSnapshot;
};

export type PlaybackMutationPreflightResult =
  | { action: "skip" }
  | { action: "proceed"; expectedVersion: number };

export function resolvePlaybackMutationPreflight(input: {
  expectedVersion: number;
  latestPlayback: PlaybackSnapshot | null;
  retryTarget?: PlaybackMutationTarget;
  options?: Pick<PlaybackMutationOptions, "requireSameTimelineAnchor" | "preserveExpectedVersion">;
}): PlaybackMutationPreflightResult {
  if (input.options?.requireSameTimelineAnchor && input.retryTarget) {
    if (
      input.latestPlayback &&
      !shouldRetryPlaybackMutationAfterConflict(
        input.retryTarget,
        input.latestPlayback,
        input.options
      )
    ) {
      return { action: "skip" };
    }
    return {
      action: "proceed",
      expectedVersion: input.expectedVersion
    };
  }

  if (input.options?.preserveExpectedVersion) {
    return {
      action: "proceed",
      expectedVersion: input.expectedVersion
    };
  }

  return {
    action: "proceed",
    expectedVersion: Math.max(
      input.expectedVersion,
      input.latestPlayback?.playbackRevision ?? 0
    )
  };
}

export async function runBestEffortRoomLeave(input: {
  roomId: string;
  leaveRemote: (roomId: string) => Promise<unknown>;
  completeLocalExit: () => Promise<void> | void;
  onRemoteSettled?: (outcome: {
    remoteStatus: "confirmed" | "failed";
    remoteError: unknown;
  }) => Promise<void> | void;
  remoteWaitMs?: number;
}) {
  const remoteLeave = Promise.resolve()
    .then(() => input.leaveRemote(input.roomId))
    .then(() => ({
      remoteStatus: "confirmed" as const,
      remoteError: null
    }))
    .catch((error) => ({
      remoteStatus: "failed" as const,
      remoteError: error
    }))
    .then(async (outcome) => {
      await input.onRemoteSettled?.(outcome);
      return outcome;
    });

  await input.completeLocalExit();

  const remoteWaitMs = input.remoteWaitMs ?? 1_200;
  return Promise.race([
    remoteLeave,
    new Promise<{ remoteStatus: "pending"; remoteError: null }>((resolve) => {
      globalThis.setTimeout(() => {
        resolve({
          remoteStatus: "pending",
          remoteError: null
        });
      }, remoteWaitMs);
    })
  ]);
}

export function shouldResetPlayerAfterQueueRemoval(
  previousPlayback: Pick<PlaybackSnapshot, "currentTrackId">,
  nextPlayback: Pick<PlaybackSnapshot, "currentTrackId">
) {
  return Boolean(previousPlayback.currentTrackId && !nextPlayback.currentTrackId);
}

export function shouldResetPlayerAfterTrackRemoval(
  removedTrackId: string,
  currentTrackId: string | null | undefined
) {
  return removedTrackId === currentTrackId;
}

export function shouldRetryPlaybackMutationAfterConflict(
  expectedTarget: PlaybackMutationTarget,
  latestPlayback: PlaybackMutationTarget,
  options?: Pick<PlaybackMutationOptions, "requireSameTimelineAnchor">
) {
  if (
    expectedTarget.currentTrackId !== latestPlayback.currentTrackId ||
    expectedTarget.currentQueueItemId !== latestPlayback.currentQueueItemId
  ) {
    return false;
  }

  if (options?.requireSameTimelineAnchor) {
    if (
      expectedTarget.status !== undefined &&
      latestPlayback.status !== undefined &&
      expectedTarget.status !== latestPlayback.status
    ) {
      return false;
    }

    const expectedAnchor = expectedTarget.startAt ?? expectedTarget.startedAt ?? null;
    const latestAnchor = latestPlayback.startAt ?? latestPlayback.startedAt ?? null;
    if (expectedAnchor !== latestAnchor) {
      return false;
    }
  }

  return true;
}

export function hasPlaybackTimelineAdvanced(
  previousPlayback: Pick<
    PlaybackSnapshot,
    | "currentTrackId"
    | "currentQueueItemId"
    | "status"
    | "startAt"
    | "startedAt"
  >,
  nextPlayback: PlaybackSnapshot | null | undefined
) {
  if (!nextPlayback) {
    return false;
  }

  return (
    nextPlayback.currentTrackId !== previousPlayback.currentTrackId ||
    nextPlayback.currentQueueItemId !== previousPlayback.currentQueueItemId ||
    nextPlayback.status !== previousPlayback.status ||
    (nextPlayback.startAt ?? nextPlayback.startedAt ?? null) !==
      (previousPlayback.startAt ?? previousPlayback.startedAt ?? null)
  );
}

export function createPendingSeekPlayback(input: {
  playback: PlaybackSnapshot;
  positionMs: number;
  durationMs?: number | null;
}) {
  const durationMs = input.durationMs ?? 0;
  const positionMs =
    durationMs > 0
      ? Math.min(Math.max(0, input.positionMs), durationMs)
      : Math.max(0, input.positionMs);
  return {
    ...input.playback,
    positionMs,
    // Stop the old segmented timeline immediately, but do not create a
    // client-clock timeline that will be replaced by the server clock.
    startAt: null,
    startedAt: null,
    playbackRevision: input.playback.playbackRevision + 1
  } satisfies PlaybackSnapshot;
}

export function createPendingPausePlayback(input: {
  playback: PlaybackSnapshot;
  positionMs: number;
  durationMs?: number | null;
}) {
  const durationMs = input.durationMs ?? 0;
  const positionMs =
    durationMs > 0
      ? Math.min(Math.max(0, input.positionMs), durationMs)
      : Math.max(0, input.positionMs);

  return {
    ...input.playback,
    status: "paused",
    positionMs,
    startedAt: null,
    startAt: null,
    playbackRevision: input.playback.playbackRevision + 1
  } satisfies PlaybackSnapshot;
}
