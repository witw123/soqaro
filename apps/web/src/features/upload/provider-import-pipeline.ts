import type { MutableRefObject } from "react";
import type {
  AuthSession,
  ProviderTrackCandidate,
  RoomSnapshot,
  TrackSourceType
} from "@soqaro/shared";
import { soqaroApi, SoqaroApiError } from "@/lib/network/soqaro-api";
import { hasRoomPermission } from "@/features/room/room-permissions";
import { importTaskStore } from "./import-task-store";
import {
  buildProviderSourceRef,
  requestProviderLyricsPayload,
  sourceTypeLabel,
  toProviderImportErrorMessage,
  type ProviderLyricsPayload
} from "./upload-import-helpers";

export type { ProviderTrackCandidate };

const REGISTER_CHUNK_SIZE = 20;
const LYRICS_FETCH_CONCURRENCY = 4;

async function fetchLyricsForCandidates(
  candidates: readonly ProviderTrackCandidate[],
  sourceType: TrackSourceType,
  signal?: AbortSignal
): Promise<Map<string, ProviderLyricsPayload | null>> {
  const results = new Map<string, ProviderLyricsPayload | null>();
  if (sourceType === "alist") return results;

  let cursor = 0;
  const workerCount = Math.min(LYRICS_FETCH_CONCURRENCY, candidates.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < candidates.length) {
        if (signal?.aborted) return;
        const candidate = candidates[cursor++];
        const payload = await requestProviderLyricsPayload(
          sourceType,
          candidate.providerTrackId,
          3000
        );
        results.set(candidate.providerTrackId, payload);
      }
    })
  );
  return results;
}

function buildRegisterTrackInput(
  candidate: ProviderTrackCandidate,
  sourceType: TrackSourceType,
  lyricsPayload: ProviderLyricsPayload | null
) {
  const title = candidate.title.trim().slice(0, 240) || "未命名歌曲";
  const artist = candidate.artist.trim().slice(0, 240) || "未知歌手";
  const album = candidate.album?.trim() ? candidate.album.trim().slice(0, 240) : null;
  const durationMs =
    Number.isFinite(candidate.durationMs) && candidate.durationMs >= 0
      ? Math.min(Math.round(candidate.durationMs), 3 * 60 * 60 * 1000)
      : 0;
  const artworkUrl =
    candidate.artworkUrl && /^https?:\/\//i.test(candidate.artworkUrl)
      ? candidate.artworkUrl.slice(0, 4096)
      : null;

  return {
    title,
    artist,
    album,
    durationMs,
    artworkUrl,
    lyrics: lyricsPayload?.lyrics ?? null,
    translatedLyrics: lyricsPayload?.translatedLyrics ?? null,
    romanizedLyrics: lyricsPayload?.romanizedLyrics ?? null,
    sourceType,
    sourceRef: buildProviderSourceRef(sourceType, candidate.providerTrackId)
  };
}

export async function importProviderTracks(input: {
  activeSession: AuthSession | null;
  candidates: ProviderTrackCandidate[];
  inFlightKeysRef: MutableRefObject<Set<string>>;
  roomSnapshot: RoomSnapshot | null;
  setStatusMessage: (message: string) => void;
  sourceType: TrackSourceType;
  syncRoomSnapshot: (roomId: string) => Promise<void>;
}) {
  const { activeSession, candidates, roomSnapshot, sourceType, inFlightKeysRef } = input;
  if (!activeSession || !roomSnapshot) {
    throw new Error(`请先进入一个房间后再添加${sourceTypeLabel(sourceType)}歌曲。`);
  }
  if (!hasRoomPermission(roomSnapshot, activeSession.userId, "library")) {
    throw new Error("你没有修改房间曲库的权限。请联系房主。");
  }

  const pendingCandidateKeys = new Set<string>();
  const pendingCandidates = candidates.filter((candidate) => {
    const key = `${roomSnapshot.room.id}:${sourceType}:${candidate.providerTrackId}`;
    if (inFlightKeysRef.current.has(key) || pendingCandidateKeys.has(key)) return false;
    const existsInRoom = roomSnapshot.tracks.some(
      (track) =>
        track.sourceType === sourceType &&
        track.sourceRef.provider === sourceType &&
        track.sourceRef.trackId === candidate.providerTrackId
    );
    if (existsInRoom) return false;
    pendingCandidateKeys.add(key);
    return true;
  });

  if (pendingCandidates.length === 0) {
    input.setStatusMessage("所选歌曲已在房间曲库中。");
    return;
  }

  const itemKeys = pendingCandidates.flatMap((c) => [
    `${c.provider}:${c.providerTrackId}`,
    c.providerTrackId
  ]);
  const taskTitle =
    pendingCandidates.length === 1
      ? `添加《${pendingCandidates[0].title}》`
      : `添加歌曲 (${pendingCandidates.length} 首)`;

  const taskId = importTaskStore.startTask({
    type: pendingCandidates.length > 1 ? "provider_batch" : "provider_track",
    title: taskTitle,
    totalCount: pendingCandidates.length,
    itemKeys,
    currentTitle: pendingCandidates[0].title,
    currentStage: "正在添加到房间曲库"
  });
  const cancelSignal = importTaskStore.getAbortSignal(taskId);

  for (const key of pendingCandidateKeys) inFlightKeysRef.current.add(key);

  let totalSuccessfulCount = 0;
  const failures: unknown[] = [];
  let pipelineError: unknown = null;

  try {
    for (let offset = 0; offset < pendingCandidates.length; offset += REGISTER_CHUNK_SIZE) {
      if (cancelSignal?.aborted) break;
      const chunk = pendingCandidates.slice(offset, offset + REGISTER_CHUNK_SIZE);
      const firstCandidate = chunk[0];
      input.setStatusMessage(
        pendingCandidates.length === 1
          ? `正在添加《${firstCandidate.title}》到房间曲库…`
          : `正在添加歌曲 (${offset + 1} - ${offset + chunk.length} / ${pendingCandidates.length})…`
      );
      importTaskStore.updateTaskProgress(taskId, {
        currentTitle: firstCandidate.title,
        currentStage: "获取歌词信息",
        currentStagePercent: 35,
        activeItemKey: `${firstCandidate.provider}:${firstCandidate.providerTrackId}`,
        activeItemAliasKeys: [firstCandidate.providerTrackId]
      });

      // Only pre-fetch lyrics for small batches so bulk playlist imports stay instant.
      const lyricsByTrackId =
        pendingCandidates.length <= 20
          ? await fetchLyricsForCandidates(chunk, sourceType, cancelSignal)
          : new Map<string, ProviderLyricsPayload | null>();

      if (cancelSignal?.aborted) break;

      importTaskStore.updateTaskProgress(taskId, {
        currentTitle: firstCandidate.title,
        currentStage: "写入房间曲库",
        currentStagePercent: 75,
        activeItemKey: `${firstCandidate.provider}:${firstCandidate.providerTrackId}`,
        activeItemAliasKeys: [firstCandidate.providerTrackId]
      });

      const payloads = chunk.map((candidate) =>
        buildRegisterTrackInput(
          candidate,
          sourceType,
          lyricsByTrackId.get(candidate.providerTrackId) ?? null
        )
      );

      try {
        await soqaroApi.registerTracks(roomSnapshot.room.id, { tracks: payloads });
        totalSuccessfulCount += chunk.length;
        for (const candidate of chunk) {
          importTaskStore.completeItem(
            taskId,
            `${candidate.provider}:${candidate.providerTrackId}`,
            [candidate.providerTrackId]
          );
        }
      } catch (batchError) {
        if (batchError instanceof SoqaroApiError && batchError.code === "RATE_LIMITED") {
          failures.push(batchError);
          break;
        }
        // Fallback to per-track registration so one invalid entry doesn't reject the chunk.
        for (let i = 0; i < chunk.length; i += 1) {
          if (cancelSignal?.aborted) break;
          const candidate = chunk[i];
          const itemKey = `${candidate.provider}:${candidate.providerTrackId}`;
          try {
            await soqaroApi.registerTracks(roomSnapshot.room.id, { tracks: [payloads[i]] });
            totalSuccessfulCount += 1;
            importTaskStore.completeItem(taskId, itemKey, [candidate.providerTrackId]);
          } catch (singleError) {
            failures.push(singleError);
            importTaskStore.failItem(
              taskId,
              itemKey,
              toProviderImportErrorMessage(singleError),
              [candidate.providerTrackId]
            );
          }
        }
      }
    }

    if (cancelSignal?.aborted) {
      input.setStatusMessage(
        totalSuccessfulCount > 0
          ? `已取消添加（已完成 ${totalSuccessfulCount} 首）。`
          : "已取消添加。"
      );
      return;
    }

    if (totalSuccessfulCount === 0) {
      throw failures[0] ?? new Error("未能成功添加任何歌曲。");
    }

    input.setStatusMessage(
      `已添加 ${totalSuccessfulCount} 首歌曲${failures.length > 0 ? `，${failures.length} 首失败` : ""}。`
    );
  } catch (error) {
    if (cancelSignal?.aborted) return;
    pipelineError = error;
    throw error;
  } finally {
    for (const key of pendingCandidateKeys) {
      inFlightKeysRef.current.delete(key);
    }
    if (totalSuccessfulCount > 0) {
      await input.syncRoomSnapshot(roomSnapshot.room.id).catch(() => undefined);
    }
    if (cancelSignal?.aborted) {
      importTaskStore.cancelTask(taskId);
    } else {
      importTaskStore.finishTask(taskId, {
        error: pipelineError ? toProviderImportErrorMessage(pipelineError) : undefined
      });
    }
  }
}
