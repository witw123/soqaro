import type { PlaybackSnapshot, TrackMeta } from "@soqaro/shared";
import type { RoomRecord } from "../room.types";
import { RoomPlaybackService } from "./room-playback.service";

function track(
  id: string,
  ownerSessionId: string,
  durationMs: number,
  provider: "netease" | "qqmusic" | "bilibili" = "netease"
): TrackMeta {
  const trackId = provider === "netease" ? String(1000 + id.length) : `${provider}_${id}`;
  return {
    id,
    title: id,
    artist: "Artist",
    album: null,
    durationMs,
    bitrate: 320_000,
    artworkUrl: null,
    ownerSessionId,
    ownerNickname: ownerSessionId,
    sourceType: provider,
    sourceRef: { provider, trackId }
  };
}

function record(positionMs: number, nextOwnerSessionId = "owner"): RoomRecord {
  const first = track("track_1", "owner", 5_000, "netease");
  const second = track("track_2", nextOwnerSessionId, 6_000, "qqmusic");
  const startedAt = "2026-07-20T00:00:00.000Z";
  const playback: PlaybackSnapshot = {
    status: "playing",
    currentTrackId: first.id,
    currentQueueItemId: "queue_1",
    positionMs,
    startedAt,
    queueVersion: 1,
    playbackRevision: 1,
    mediaEpoch: 1,
    playbackMode: "sequence"
  };

  return {
    room: {
      id: "room_1",
      hostId: "owner",
      joinCode: "ROOM01",
      name: "Room",
      description: null,
      hasPassword: false,
      visibility: "private",
      roomType: "interactive",
      radioAutopilot: { enabled: false },
      members: [],
      playback,
      presenceRevision: 1,
      roomRevision: 1
    },
    tracks: [first, second],
    queue: [
      {
        id: "queue_1",
        trackId: first.id,
        requestedBy: "owner",
        requestedById: "owner",
        source: "manual" as const,
        sourceSeedTrackId: null,
        position: 0,
        createdAt: "2026-07-19T00:00:00.000Z"
      },
      {
        id: "queue_2",
        trackId: second.id,
        requestedBy: "owner",
        requestedById: "owner",
        source: "manual" as const,
        sourceSeedTrackId: null,
        position: 1,
        createdAt: "2026-07-19T00:00:01.000Z"
      }
    ]
  };
}

describe("RoomPlaybackService", () => {
  it("plays the selected next item without changing queue order", async () => {
    const room = record(0);
    room.room.playback.nextQueueItemId = "queue_2";
    const originalQueueIds = room.queue.map((item) => item.id);
    const service = new RoomPlaybackService({
      getActivePresence: async () => new Set(["owner"])
    } as never);

    const snapshot = await service.updatePlayback(room, { action: "next" });

    expect(snapshot.currentQueueItemId).toBe("queue_2");
    expect(snapshot.currentTrackId).toBe("track_2");
    expect(snapshot.nextQueueItemId).toBeNull();
    expect(room.queue.map((item) => item.id)).toEqual(originalQueueIds);
    expect(room.queue.map((item) => item.position)).toEqual([0, 1]);
  });

  it("wraps sequence next from the final queue item to the first", async () => {
    const room = record(0);
    room.room.playback.currentTrackId = "track_2";
    room.room.playback.currentQueueItemId = "queue_2";
    const service = new RoomPlaybackService({
      getActivePresence: async () => new Set(["owner"])
    } as never);

    const snapshot = await service.updatePlayback(room, { action: "next" });

    expect(snapshot.currentQueueItemId).toBe("queue_1");
    expect(snapshot.currentTrackId).toBe("track_1");
  });

  it("wraps sequence previous from the first queue item to the final", async () => {
    const room = record(0);
    const service = new RoomPlaybackService({
      getActivePresence: async () => new Set(["owner"])
    } as never);

    const snapshot = await service.updatePlayback(room, { action: "prev" });

    expect(snapshot.currentQueueItemId).toBe("queue_2");
    expect(snapshot.currentTrackId).toBe("track_2");
  });

  it("loops a one-item sequence queue", async () => {
    const room = record(0);
    room.queue = [room.queue[0]!];
    room.room.playback.currentTrackId = "track_1";
    room.room.playback.currentQueueItemId = "queue_1";
    const service = new RoomPlaybackService({
      getActivePresence: async () => new Set(["owner"])
    } as never);

    const snapshot = await service.updatePlayback(room, { action: "next" });

    expect(snapshot.currentQueueItemId).toBe("queue_1");
    expect(snapshot.currentTrackId).toBe("track_1");
    expect(snapshot.status).toBe("playing");
  });

  it("plays each unique track once per shuffle cycle and avoids a boundary repeat", async () => {
    const room = record(0);
    const extraTracks = ["track_3", "track_4"].map((id) => track(id, "owner", 7_000));
    room.tracks.push(...extraTracks);
    room.queue.push(
      ...extraTracks.map((item, index) => ({
        id: `queue_${index + 3}`,
        trackId: item.id,
        requestedBy: "owner",
        requestedById: "owner",
        source: "manual" as const,
        sourceSeedTrackId: null,
        position: index + 2,
        createdAt: `2026-07-19T00:00:0${index + 2}.000Z`
      }))
    );

    const service = new RoomPlaybackService({
      getActivePresence: async () => new Set(["owner"])
    } as never);
    await service.updatePlayback(room, { action: "set-mode", playbackMode: "shuffle" });

    const firstTrackId = room.room.playback.currentTrackId!;
    const cycle = [firstTrackId];
    for (let index = 0; index < room.queue.length - 1; index += 1) {
      const snapshot = await service.updatePlayback(room, { action: "next" });
      cycle.push(snapshot.currentTrackId!);
    }

    expect(new Set(cycle).size).toBe(room.queue.length);
    const lastTrackId = cycle.at(-1);
    const nextCycleTrack = await service.updatePlayback(room, { action: "next" });
    expect(nextCycleTrack.currentTrackId).not.toBe(lastTrackId);
    expect(cycle).toContain(nextCycleTrack.currentTrackId);
  });

  it("plays any provider track immediately even if the original adder is offline", async () => {
    const room = record(0);
    room.tracks[1] = { ...room.tracks[1]!, ownerSessionId: "offline-owner" };
    const service = new RoomPlaybackService({
      getActivePresence: async () => new Set<string>()
    } as never);

    const snapshot = await service.updatePlayback(room, {
      action: "play",
      trackId: "track_2"
    });

    expect(snapshot.status).toBe("playing");
    expect(snapshot.currentTrackId).toBe("track_2");
  });

  it("advances at track end while at least one member is online and pauses when room is empty", async () => {
    const room = record(5_000, "offline-owner");
    const onlineService = new RoomPlaybackService({
      getActivePresence: async () => new Set(["listener"])
    } as never);

    await expect(onlineService.advanceIfTrackEnded(room)).resolves.toBe(true);
    expect(room.room.playback.status).toBe("playing");
    expect(room.room.playback.currentTrackId).toBe("track_2");

    room.room.playback.positionMs = 6_000;
    const emptyService = new RoomPlaybackService({
      getActivePresence: async () => new Set<string>()
    } as never);
    await expect(emptyService.advanceIfTrackEnded(room)).resolves.toBe(true);
    expect(room.room.playback.status).toBe("paused");
  });

  it("keeps playing when a member leaves if other members remain online, and pauses when empty", () => {
    const room = record(1_500);
    const service = new RoomPlaybackService({} as never);

    expect(service.pauseIfRoomEmpty(room, true)).toBe(false);
    expect(room.room.playback.status).toBe("playing");

    expect(service.pauseIfRoomEmpty(room, false)).toBe(true);
    expect(room.room.playback.status).toBe("paused");
  });

  it("restarts from 0 when resuming playback that was paused at the end of the track", async () => {
    const room = record(5_000);
    room.room.playback.status = "paused";
    room.room.playback.startedAt = null;
    const service = new RoomPlaybackService({
      getActivePresence: async () => new Set(["owner"])
    } as never);

    const snapshot = await service.updatePlayback(room, { action: "play" });
    expect(snapshot.status).toBe("playing");
    expect(snapshot.positionMs).toBe(0);
  });
});
