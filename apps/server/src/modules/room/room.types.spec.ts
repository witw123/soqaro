import {
  deserializeRoomRecord,
  normalizeRoomRecord,
  serializePlaybackForPersistence,
  type PersistedRoomRecord
} from "./room.types";

describe("room.types persistence helpers", () => {
  it("serializes presenceRevision into the persisted playback payload", () => {
    expect(
      serializePlaybackForPersistence({
        presenceRevision: 7,
        roomRevision: 11,
        radioAutopilot: { enabled: false },
        playback: {
          status: "paused",
          currentTrackId: null,
          currentQueueItemId: null,
          positionMs: 0,
          startedAt: null,
          queueVersion: 3,
          playbackRevision: 3,
          mediaEpoch: 1
        }
      })
    ).toMatchObject({
      queueVersion: 3,
      playbackRevision: 3,
      mediaEpoch: 1,
      presenceRevision: 7,
      roomRevision: 11
    });
  });

  it("restores presenceRevision from persisted playback when the top-level field is absent", () => {
    const record = deserializeRoomRecord({
      id: "room_1",
      hostId: "host_1",
      joinCode: "ABC123",
      visibility: "public",
      roomType: "interactive",
      playback: {
        status: "paused",
        currentTrackId: null,
        currentQueueItemId: null,
        positionMs: 0,
        startedAt: null,
        queueVersion: 2,
        playbackRevision: 2,
        mediaEpoch: 0,
        presenceRevision: 5,
        roomRevision: 9,
        radioAutopilot: { enabled: false }
      },
      members: [],
      tracks: [],
      queue: []
    } satisfies PersistedRoomRecord);

    expect(record.room.presenceRevision).toBe(5);
    expect(record.room.roomRevision).toBe(9);
    expect(record.room.playback.playbackRevision).toBe(2);
  });

  it("restores room and member permissions from the persisted playback payload", () => {
    const record = deserializeRoomRecord({
      id: "room_permissions",
      hostId: "host_1",
      joinCode: "ABC123",
      visibility: "public",
      roomType: "interactive",
      playback: {
        status: "paused",
        currentTrackId: null,
        currentQueueItemId: null,
        positionMs: 0,
        startedAt: null,
        queueVersion: 1,
        playbackRevision: 1,
        mediaEpoch: 0,
        newMemberPermissions: { library: false, queue: true, player: false },
        radioAutopilot: { enabled: false },
        memberPermissionProfiles: {
          member_1: { library: true, queue: false, player: true }
        }
      },
      members: [],
      tracks: [],
      queue: []
    } satisfies PersistedRoomRecord);

    expect(record.room.newMemberPermissions).toEqual({
      library: false,
      queue: true,
      player: false
    });
    expect(record.memberPermissionProfiles).toEqual({
      member_1: { library: true, queue: false, player: true }
    });
  });

  it("uses permission profiles when a cached member array is stale", () => {
    const record = normalizeRoomRecord({
      room: {
        id: "room_cached_permissions",
        hostId: "host_1",
        joinCode: "ABC123",
        visibility: "public",
        roomType: "interactive",
        radioAutopilot: { enabled: false },
        members: [
          {
            id: "host_1",
            nickname: "Host",
            role: "host",
            joinedAt: "2026-01-01T00:00:00.000Z",
            presenceState: "offline"
          },
          {
            id: "member_1",
            nickname: "Member",
            role: "member",
            joinedAt: "2026-01-01T00:01:00.000Z",
            presenceState: "offline",
            permissions: { library: true, queue: true, player: true }
          }
        ],
        presenceRevision: 4,
        roomRevision: 9,
        playback: {
          status: "paused",
          currentTrackId: null,
          currentQueueItemId: null,
          positionMs: 0,
          startedAt: null,
          queueVersion: 1,
          playbackRevision: 1,
          mediaEpoch: 0
        }
      },
      tracks: [],
      queue: [],
      memberPermissionProfiles: {
        member_1: { library: false, queue: true, player: false }
      }
    });

    expect(record?.room.members.find((member) => member.id === "member_1")?.permissions).toEqual({
      library: false,
      queue: true,
      player: false
    });
  });

  it("persists and restores the remaining shuffle bag", () => {
    const playback = {
      status: "paused" as const,
      currentTrackId: "track_3",
      currentQueueItemId: "queue_3",
      positionMs: 0,
      startedAt: null,
      queueVersion: 3,
      playbackRevision: 4,
      mediaEpoch: 1,
      playbackMode: "shuffle" as const,
      shuffleBagTrackIds: ["track_1", "track_2"]
    };
    const persisted = serializePlaybackForPersistence({
      presenceRevision: 0,
      roomRevision: 8,
      radioAutopilot: { enabled: false },
      playback
    });
    const record = deserializeRoomRecord({
      id: "room_shuffle",
      hostId: "host_1",
      joinCode: "ABC123",
      visibility: "public",
      roomType: "interactive",
      playback: persisted,
      members: [],
      tracks: [],
      queue: []
    } satisfies PersistedRoomRecord);

    expect(record.room.playback.shuffleBagTrackIds).toEqual(["track_1", "track_2"]);
  });

  it("drops obsolete local_upload tracks while keeping provider tracks readable", () => {
    const record = deserializeRoomRecord({
      id: "room_mixed",
      hostId: "host_1",
      joinCode: "ABC123",
      visibility: "public",
      roomType: "interactive",
      playback: {
        status: "paused",
        currentTrackId: null,
        currentQueueItemId: null,
        positionMs: 0,
        startedAt: null,
        queueVersion: 1,
        playbackRevision: 1,
        mediaEpoch: 0,
        radioAutopilot: { enabled: false }
      },
      members: [],
      tracks: [
        {
          id: "track_legacy_local",
          title: "Legacy Local",
          artist: "Artist",
          album: null,
          durationMs: 120_000,
          artworkUrl: null,
          ownerSessionId: "host_1",
          ownerNickname: "Host",
          sourceType: "local_upload"
        },
        {
          id: "track_netease",
          title: "Provider Song",
          artist: "Artist",
          album: null,
          durationMs: 120_000,
          artworkUrl: null,
          ownerSessionId: "host_1",
          ownerNickname: "Host",
          sourceType: "netease",
          sourceRef: { provider: "netease", trackId: "12345" }
        }
      ],
      queue: [
        {
          id: "queue_1",
          trackId: "track_netease",
          requestedBy: "Host",
          requestedById: "host_1",
          source: "manual",
          sourceSeedTrackId: null,
          position: 0,
          createdAt: "2026-01-01T00:00:00.000Z"
        }
      ]
    } satisfies PersistedRoomRecord);

    expect(record.tracks).toHaveLength(1);
    expect(record.tracks[0]?.id).toBe("track_netease");
    expect(record.queue).toHaveLength(1);
  });
});
