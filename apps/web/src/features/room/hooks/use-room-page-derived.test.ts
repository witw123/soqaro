import { describe, expect, it } from "vitest";
import type { RoomSnapshot } from "@soqaro/shared";
import {
  resolveRoomPagePlaybackState,
  resolveStableCurrentTrack
} from "./use-room-page-derived";

const track = {
  id: "track_1",
  title: "晴天",
  artist: "周杰伦",
  album: null,
  durationMs: 120_000,
  bitrate: null,
  artworkUrl: null,
  ownerSessionId: "host",
  ownerNickname: "Host",
  sourceType: "netease",
  sourceRef: { provider: "netease", trackId: "186016" }
} satisfies RoomSnapshot["tracks"][number];

function createSnapshot(input: {
  track?: RoomSnapshot["tracks"][number];
} = {}) {
  return {
    room: {
      id: "room_1",
      hostId: "host",
      joinCode: "ROOM42",
      visibility: "public",
      roomType: "interactive",
      radioAutopilot: { enabled: false },
      playback: {
        status: "playing",
        currentTrackId: "track_1",
        currentQueueItemId: "queue_1",
        positionMs: 12_000,
        startedAt: "2026-07-06T00:00:01.000Z",
        queueVersion: 3,
        playbackRevision: 5,
        mediaEpoch: 7
      },
      members: [
        {
          id: "host",
          nickname: "Host",
          role: "host",
          joinedAt: "2026-07-06T00:00:00.000Z",
          presenceState: "online"
        }
      ],
      presenceRevision: 1,
      roomRevision: 1
    },
    tracks: [input.track ?? track],
    queue: [
      {
        id: "queue_1",
        trackId: "track_1",
        requestedBy: "Host",
        requestedById: "host",
        source: "manual",
        sourceSeedTrackId: null,
        position: 0,
        createdAt: "2026-07-06T00:00:00.000Z"
      }
    ],
    playlists: []
  } satisfies RoomSnapshot;
}

describe("room page derived state", () => {
  it("keeps currentTrack stable across equivalent snapshot track refreshes", () => {
    const refreshedTrack = { ...track };
    expect(resolveStableCurrentTrack(track, "track_1", [refreshedTrack])).toBe(track);
  });

  it("refreshes the stable track when provider track identity changes", () => {
    const refreshedTrack = {
      ...track,
      sourceRef: {
        provider: "netease" as const,
        trackId: "999999"
      }
    };

    expect(resolveStableCurrentTrack(track, "track_1", [refreshedTrack])).toBe(refreshedTrack);
  });

  it("derives scalar playback state fields from room snapshot", () => {
    const first = resolveRoomPagePlaybackState({ roomSnapshot: createSnapshot() });
    const refreshed = resolveRoomPagePlaybackState({
      roomSnapshot: createSnapshot({ track: { ...track } })
    });

    expect(refreshed.currentPlaybackTrackId).toBe(first.currentPlaybackTrackId);
    expect(refreshed.playbackMediaEpoch).toBe(7);
    expect(refreshed.playbackQueueVersion).toBe(3);
    expect(refreshed.playbackRevision).toBe(5);
    expect(refreshed.playbackStatus).toBe("playing");
  });
});
