import { useCallback, useRef, type Dispatch, type MutableRefObject } from "react";
import type {
  AuthSession,
  BilibiliTrackCandidate,
  NeteaseTrackCandidate,
  ProviderTrackCandidate,
  QqMusicTrackCandidate,
  RoomSnapshot,
  TrackSourceType
} from "@soqaro/shared";
import type { RoomStateEvent } from "@/features/room/room-state-reducer";
import { soqaroApi } from "@/lib/network/soqaro-api";
import { importProviderTracks } from "./provider-import-pipeline";

type UploadPipelineActionsInput = {
  activeSession: AuthSession | null;
  dispatchRoomStateEvent: Dispatch<RoomStateEvent>;
  inFlightKeysRef: MutableRefObject<Set<string>>;
  roomSnapshot: RoomSnapshot | null;
  setStatusMessage: (message: string) => void;
};

export function useUploadPipelineActions({
  activeSession,
  dispatchRoomStateEvent,
  inFlightKeysRef,
  roomSnapshot,
  setStatusMessage
}: UploadPipelineActionsInput) {
  const latestActiveSessionRef = useRef(activeSession);
  latestActiveSessionRef.current = activeSession;
  const latestRoomSnapshotRef = useRef(roomSnapshot);
  latestRoomSnapshotRef.current = roomSnapshot;
  const taskChainRef = useRef<Promise<void>>(Promise.resolve());

  const enqueueTask = useCallback(<T>(task: () => Promise<T>): Promise<T> => {
    const next = taskChainRef.current.then(task, task);
    taskChainRef.current = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }, []);

  const syncRoomSnapshot = useCallback(
    async (roomId: string) => {
      try {
        const latestSnapshot = await soqaroApi.getRoom(roomId);
        dispatchRoomStateEvent({
          type: "recover-snapshot",
          snapshot: latestSnapshot
        });
      } catch {
        // The realtime snapshot remains the source of truth.
      }
    },
    [dispatchRoomStateEvent]
  );

  const runProviderImport = useCallback(
    (candidates: ProviderTrackCandidate[], sourceType: TrackSourceType) =>
      enqueueTask(() =>
        importProviderTracks({
          activeSession: latestActiveSessionRef.current,
          candidates,
          inFlightKeysRef,
          roomSnapshot: latestRoomSnapshotRef.current,
          setStatusMessage,
          sourceType,
          syncRoomSnapshot
        })
      ),
    [enqueueTask, inFlightKeysRef, setStatusMessage, syncRoomSnapshot]
  );

  const handleNeteaseTrackImport = useCallback(
    (candidate: NeteaseTrackCandidate) => runProviderImport([candidate], "netease"),
    [runProviderImport]
  );

  const handleQqMusicTrackImport = useCallback(
    (candidate: QqMusicTrackCandidate) => runProviderImport([candidate], "qqmusic"),
    [runProviderImport]
  );

  const handleBilibiliTrackImport = useCallback(
    (candidate: BilibiliTrackCandidate) => runProviderImport([candidate], "bilibili"),
    [runProviderImport]
  );

  const handleNeteaseTrackImports = useCallback(
    (candidates: NeteaseTrackCandidate[]) => runProviderImport(candidates, "netease"),
    [runProviderImport]
  );

  const handleQqMusicTrackImports = useCallback(
    (candidates: QqMusicTrackCandidate[]) => runProviderImport(candidates, "qqmusic"),
    [runProviderImport]
  );

  const handleBilibiliTrackImports = useCallback(
    (candidates: BilibiliTrackCandidate[]) => runProviderImport(candidates, "bilibili"),
    [runProviderImport]
  );

  return {
    syncRoomSnapshot,
    handleNeteaseTrackImport,
    handleQqMusicTrackImport,
    handleBilibiliTrackImport,
    handleNeteaseTrackImports,
    handleQqMusicTrackImports,
    handleBilibiliTrackImports
  };
}

export { importProviderTracks, type ProviderTrackCandidate } from "./provider-import-pipeline";
