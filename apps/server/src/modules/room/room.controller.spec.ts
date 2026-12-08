import type { Room, RoomSnapshot } from "@soqaro/shared";
import { RoomController } from "./room.controller";

function buildSnapshot(overrides?: Partial<Room>): RoomSnapshot {
  return {
    room: {
      id: "room_1",
      hostId: "guest_host",
      joinCode: "ABC123",
      visibility: "private",
      roomType: overrides?.roomType ?? "interactive",
      members: [
        {
          id: "guest_host",
          nickname: "Host",
          role: "host",
          joinedAt: new Date().toISOString(),
          presenceState: "offline"
        }
      ],
      presenceRevision: 0,
      roomRevision: 0,
      playback: {
        status: "paused",
        currentTrackId: null,
        currentQueueItemId: null,
        positionMs: 0,
        startedAt: null,
        queueVersion: 1,
        playbackRevision: 1,
        mediaEpoch: 0
      },
      ...overrides,
      radioAutopilot: overrides?.radioAutopilot ?? {
        enabled: false
      }
    },
    tracks: [],
    queue: [],
    playlists: []
  };
}

function createRoomRealtimePublisherMock() {
  return {
    emitSnapshot: jest.fn(),
    emitTopologySnapshot: jest.fn(),
    emitRoomDeleted: jest.fn(),
    emitRoomMissing: jest.fn(),
    emitLibrarySnapshot: jest.fn(),
    emitPlaybackPatch: jest.fn(),
    emitMemberRemoved: jest.fn(),
    evictMemberSession: jest.fn()
  };
}

function buildTrackRegistration() {
  return {
    title: "Song",
    artist: "Artist",
    album: null,
    durationMs: 2_000,
    bitrate: 320_000,
    artworkUrl: null,
    sourceType: "netease" as const,
    sourceRef: { provider: "netease" as const, trackId: "123456" }
  };
}

describe("RoomController", () => {
  function createAuthServiceMock() {
    return {
      getAuthSessionByTokenOrThrow: jest.fn().mockResolvedValue({
        id: "guest_host",
        userId: "guest_host",
        username: "host",
        nickname: "Host",
        token: "token",
        createdAt: new Date().toISOString()
      })
    };
  }

  function createPlaylistServiceMock() {
    return {
      listPlaylistsForRoom: jest.fn().mockResolvedValue([]),
      deletePlaylistsForRoom: jest.fn().mockResolvedValue(undefined),
      removeTrackFromPlaylists: jest.fn().mockResolvedValue(undefined)
    };
  }

  it("registers upstream provider tracks and rejects mismatched sourceRef", async () => {
    const payload = buildTrackRegistration();
    const roomService = {
      registerTrack: jest.fn(async (_roomId, _userId, track) => ({ id: "track_1", ...track }))
    };
    const roomRealtimePublisher = createRoomRealtimePublisherMock();
    const controller = new RoomController(
      roomService as never,
      roomRealtimePublisher as never,
      createAuthServiceMock() as never,
      createPlaylistServiceMock() as never,
      undefined as never,
      undefined as never
    );

    await expect(controller.registerTrack("room_1", "token", payload)).resolves.toMatchObject({
      id: "track_1",
      sourceType: "netease",
      sourceRef: { provider: "netease", trackId: "123456" }
    });
    expect(roomRealtimePublisher.emitLibrarySnapshot).toHaveBeenCalledWith("room_1");

    await expect(
      controller.registerTrack("room_1", "token", {
        ...payload,
        sourceType: "qqmusic",
        sourceRef: { provider: "netease", trackId: "123456" }
      } as never)
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: "VALIDATION_FAILED" })
    });
    expect(roomService.registerTrack).toHaveBeenCalledTimes(1);
  });

  it("returns the recent room snapshot for a session", async () => {
    const snapshot = buildSnapshot();
    const roomService = {
      getRecentRoomSnapshotForSession: jest.fn().mockResolvedValue(snapshot)
    };
    const controller = new RoomController(
      roomService as never,
      createRoomRealtimePublisherMock() as never,
      createAuthServiceMock() as never,
      createPlaylistServiceMock() as never,
      undefined as never,
      undefined as never
    );

    await expect(controller.getRecentRoom("token")).resolves.toEqual(snapshot);
    expect(roomService.getRecentRoomSnapshotForSession).toHaveBeenCalledWith("guest_host");
  });

  it("returns a recoverable room snapshot for a valid member", async () => {
    const snapshot = buildSnapshot();
    const roomService = {
      getRecoverableRoomSnapshot: jest.fn().mockResolvedValue(snapshot)
    };
    const controller = new RoomController(
      roomService as never,
      createRoomRealtimePublisherMock() as never,
      createAuthServiceMock() as never,
      createPlaylistServiceMock() as never,
      undefined as never,
      undefined as never
    );

    await expect(controller.recoverRoom("room_1", "token")).resolves.toEqual(snapshot);
    expect(roomService.getRecoverableRoomSnapshot).toHaveBeenCalledWith("room_1", "guest_host");
  });

  it("emits a topology snapshot and evicts session after leave", async () => {
    const emptyRoom = buildSnapshot({ members: [] }).room;
    const roomService = {
      leaveRoom: jest.fn().mockResolvedValue(emptyRoom)
    };
    const roomRealtimePublisher = createRoomRealtimePublisherMock();
    const controller = new RoomController(
      roomService as never,
      roomRealtimePublisher as never,
      createAuthServiceMock() as never,
      createPlaylistServiceMock() as never,
      undefined as never,
      undefined as never
    );

    const result = await controller.leaveRoom("room_1", "token");
    expect(result).toEqual(emptyRoom);
    expect(roomRealtimePublisher.emitTopologySnapshot).toHaveBeenCalledWith("room_1");
    expect(roomRealtimePublisher.evictMemberSession).toHaveBeenCalledWith("room_1", "guest_host");
  });

  it("returns a lightweight join ack without waiting for the topology snapshot", async () => {
    const snapshot = buildSnapshot();
    const roomService = {
      findRoomByJoinCode: jest.fn().mockResolvedValue(snapshot.room),
      joinRoom: jest.fn().mockResolvedValue(snapshot.room)
    };
    let resolveTopologySnapshot: ((value: RoomSnapshot) => void) | undefined;
    const topologySnapshotPromise = new Promise<RoomSnapshot>((resolve) => {
      resolveTopologySnapshot = resolve;
    });
    const roomRealtimePublisher = {
      ...createRoomRealtimePublisherMock(),
      emitTopologySnapshot: jest.fn().mockReturnValue(topologySnapshotPromise)
    };
    const controller = new RoomController(
      roomService as never,
      roomRealtimePublisher as never,
      createAuthServiceMock() as never,
      createPlaylistServiceMock() as never,
      undefined as never,
      undefined as never
    );

    const result = await controller.joinRoomByCode("token", { joinCode: "abc123" });
    expect(result).toEqual({
      roomId: snapshot.room.id,
      roomRevision: snapshot.room.roomRevision,
      room: snapshot.room
    });
    expect(roomService.findRoomByJoinCode).toHaveBeenCalledWith("ABC123");
    expect(roomRealtimePublisher.emitTopologySnapshot).toHaveBeenCalledWith(snapshot.room.id);

    resolveTopologySnapshot?.(snapshot);
    await topologySnapshotPromise;
  });

  it("rejects invalid create room payloads before calling the service", async () => {
    const roomService = { createRoom: jest.fn() };
    const controller = new RoomController(
      roomService as never,
      createRoomRealtimePublisherMock() as never,
      createAuthServiceMock() as never,
      createPlaylistServiceMock() as never,
      undefined as never,
      undefined as never
    );

    await expect(
      controller.createRoom("token", { visibility: "friends" as never, roomType: "interactive" })
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: "VALIDATION_FAILED" })
    });
    expect(roomService.createRoom).not.toHaveBeenCalled();
  });

  it("removes a track and emits library snapshot", async () => {
    const roomService = {
      removeTrack: jest.fn().mockResolvedValue({ ok: true })
    };
    const roomRealtimePublisher = createRoomRealtimePublisherMock();
    const playlistService = createPlaylistServiceMock();
    const controller = new RoomController(
      roomService as never,
      roomRealtimePublisher as never,
      createAuthServiceMock() as never,
      playlistService as never,
      undefined as never,
      undefined as never
    );

    await expect(controller.deleteTrack("room_1", "track_1", "token")).resolves.toEqual({
      ok: true
    });
    expect(playlistService.removeTrackFromPlaylists).toHaveBeenCalledWith("track_1");
    expect(roomRealtimePublisher.emitLibrarySnapshot).toHaveBeenCalledWith("room_1");
  });
});
