import { describe, expect, it } from "vitest";
import type { RoomSnapshot } from "@soqaro/shared";
import { buildRoomShareText, buildRoomShareUrl } from "./use-room-clipboard-actions";
import { parseJoinCodeInput } from "@/components/room-home/JoinCodeDialogModal";

function buildSnapshot(overrides: Partial<RoomSnapshot> = {}): RoomSnapshot {
  return {
    room: {
      id: "room_1",
      joinCode: "A1B2C3",
      name: "周杰伦专场",
      description: null,
      hasPassword: false,
      visibility: "public",
      roomType: "request",
      radioAutopilot: { enabled: false },
      hostId: "host_1",
      newMemberPermissions: {
        library: true,
        queue: true,
        player: true
      },
      playback: {
        status: "playing",
        currentTrackId: "track_1",
        currentQueueItemId: "q_1",
        playbackAssetId: null,
        sourceSessionId: null,
        sourcePeerId: null,
        sourceTrackId: null,
        positionMs: 0,
        startAt: "2026-11-29T00:00:00.000Z",
        startedAt: "2026-11-29T00:00:00.000Z",
        nextQueueItemId: null,
        playbackRevision: 1,
        queueVersion: 1,
        mediaEpoch: 1
      },
      members: [
        {
          id: "host_1",
          nickname: "房主",
          role: "host",
          joinedAt: "2026-11-29T00:00:00.000Z",
          peerId: "peer_1",
          presenceState: "online"
        },
        {
          id: "member_2",
          nickname: "听众",
          role: "member",
          joinedAt: "2026-11-29T00:01:00.000Z",
          peerId: "peer_2",
          presenceState: "online"
        }
      ],
      roomRevision: 1,
      presenceRevision: 1
    },
    tracks: [
      {
        id: "track_1",
        title: "晴天",
        artist: "周杰伦",
        album: "叶惠美",
        durationMs: 269000,
        bitrate: 320000,
        sizeBytes: 10000000,
        codec: "mp3",
        mimeType: "audio/mpeg",
        fileHash: "hash_1",
        artworkUrl: null,
        ownerSessionId: "host_1",
        ownerNickname: "房主",
        sourceType: "netease",
        sourceRef: { provider: "netease", trackId: "186016" }
      }
    ],
    queue: [],
    playlists: [],
    ...overrides
  };
}

describe("room sharing", () => {
  it("builds an absolute room URL from the current website origin", () => {
    expect(buildRoomShareUrl("https://music.example.com", "room/42")).toBe(
      "https://music.example.com/room/room%2F42"
    );
  });

  it("formats room share copy with room metadata, active song, join code, and URL", () => {
    const text = buildRoomShareText(buildSnapshot(), "https://soqaro.witw.top");
    expect(text).toBe(
      [
        "来「周杰伦专场」一起听歌（点歌房，2 人在线）",
        "正在播放：《晴天》 - 周杰伦",
        "房间码：A1B2C3",
        "点击加入 https://soqaro.witw.top/room/room_1"
      ].join("\n")
    );
    expect(text).not.toContain("·");
    expect(parseJoinCodeInput(text)).toBe("A1B2C3");
  });

  it("falls back to queued or library summary when no track is active", () => {
    const snapshot = buildSnapshot({
      room: {
        ...buildSnapshot().room,
        hasPassword: true,
        playback: {
          ...buildSnapshot().room.playback,
          status: "paused",
          currentTrackId: null
        }
      },
      queue: [
        {
          id: "q_1",
          trackId: "track_1",
          requestedBy: "房主",
          requestedById: "host_1",
          source: "manual",
          sourceSeedTrackId: null,
          position: 0,
          createdAt: "2026-11-29T00:00:00.000Z"
        }
      ]
    });

    const text = buildRoomShareText(snapshot, "https://soqaro.witw.top");
    expect(text).toContain("即将播放：《晴天》 - 周杰伦");
    expect(text).toContain("房间码：A1B2C3（私密房间）");
  });
});
