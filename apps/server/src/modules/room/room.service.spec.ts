import { AuthService } from "../auth/auth.service";
import { createRoomCoreServices } from "./room-graph";

function createPrismaMock() {
  return {
    isAvailable: jest.fn(() => false),
    ensureAvailable: jest.fn(async () => false)
  };
}

function createRedisMock() {
  const store = new Map<string, string>();
  const sets = new Map<string, Set<string>>();
  return {
    isAvailable: jest.fn(() => true),
    setJson: jest.fn(async (key: string, payload: unknown) => {
      store.set(key, JSON.stringify(payload));
    }),
    getJson: jest.fn(async (key: string) => {
      const value = store.get(key);
      return value ? JSON.parse(value) : null;
    }),
    setString: jest.fn(async (key: string, value: string) => {
      store.set(key, value);
    }),
    getString: jest.fn(async (key: string) => store.get(key) ?? null),
    delete: jest.fn(async (key: string) => {
      store.delete(key);
    }),
    addToSet: jest.fn(async (key: string, value: string) => {
      const existing = sets.get(key) ?? new Set<string>();
      existing.add(value);
      sets.set(key, existing);
    }),
    removeFromSet: jest.fn(async (key: string, value: string) => {
      const existing = sets.get(key);
      existing?.delete(value);
    }),
    getSetMembers: jest.fn(async (key: string) => [...(sets.get(key) ?? new Set<string>())]),
    publish: jest.fn().mockResolvedValue(undefined),
    subscribe: jest.fn().mockResolvedValue(undefined)
  };
}

function buildProviderTrack(
  provider: "netease" | "qqmusic" | "bilibili",
  trackId: string,
  title: string,
  ownerSessionId: string,
  ownerNickname: string
) {
  return {
    title,
    artist: "Artist",
    album: "Album",
    durationMs: 180_000,
    bitrate: 320_000,
    artworkUrl: null,
    ownerSessionId,
    ownerNickname,
    sourceType: provider,
    sourceRef: { provider, trackId }
  } as const;
}

describe("RoomService", () => {
  function setup() {
    const prisma = createPrismaMock();
    const redis = createRedisMock();
    const authService = new AuthService(prisma as never, redis as never);
    const { roomService } = createRoomCoreServices({ authService, prisma, redis });
    return { authService, roomService, prisma, redis };
  }

  it("creates rooms, joins by code, enforces passwords, and lists directory with required login providers", async () => {
    const { authService, roomService } = setup();
    const host = await authService.register({
      username: "host_user",
      password: "password123",
      nickname: "Host"
    });
    const member = await authService.register({
      username: "member_user",
      password: "password123",
      nickname: "Member"
    });

    const created = await roomService.createRoom(host.userId, "public", {
      name: "Night Radio",
      roomType: "interactive",
      password: "secret"
    });

    await expect(roomService.joinRoom(created.room.id, member.userId)).rejects.toThrow(
      "请输入房间密码。"
    );
    await roomService.joinRoom(created.room.id, member.userId, "secret");

    const track1 = await roomService.registerTrack(
      created.room.id,
      host.userId,
      buildProviderTrack("netease", "1001", "Song 1", host.userId, "Host")
    );
    const track2 = await roomService.registerTrack(
      created.room.id,
      member.userId,
      buildProviderTrack("qqmusic", "mid_2", "Song 2", member.userId, "Member")
    );
    await roomService.addQueueItem(created.room.id, host.userId, track1.id);
    await roomService.addQueueItem(created.room.id, member.userId, track2.id);
    await roomService.updatePlayback(created.room.id, {
      action: "play",
      trackId: track2.id,
      actorSessionId: host.userId,
      expectedVersion: created.room.playback.playbackRevision
    });

    const directory = await roomService.listRoomDirectoryForSession(member.userId);
    expect(directory).toHaveLength(1);
    expect(directory[0]?.room.directoryRequiredProviders).toEqual(["qqmusic", "netease"]);
    expect(directory[0]?.room.directoryNowPlaying?.title).toBe("Song 2");
  });

  it("deduplicates registered tracks by sourceRef and plays immediately without source owner online", async () => {
    const { authService, roomService } = setup();
    const host = await authService.register({
      username: "host_2",
      password: "password123",
      nickname: "Host2"
    });
    const member = await authService.register({
      username: "member_2",
      password: "password123",
      nickname: "Member2"
    });

    const created = await roomService.createRoom(host.userId, "public", {
      roomType: "interactive"
    });
    await roomService.joinRoom(created.room.id, member.userId);

    const first = await roomService.registerTrack(
      created.room.id,
      host.userId,
      buildProviderTrack("netease", "999", "Original Title", host.userId, "Host2")
    );
    const duplicate = await roomService.registerTrack(
      created.room.id,
      member.userId,
      buildProviderTrack("netease", "999", "Updated Title", member.userId, "Member2")
    );

    expect(duplicate.id).toBe(first.id);
    expect((await roomService.getTracks(created.room.id))).toHaveLength(1);

    await roomService.addQueueItem(created.room.id, host.userId, first.id);
    const playback = await roomService.updatePlayback(created.room.id, {
      action: "play",
      trackId: first.id,
      actorSessionId: member.userId,
      expectedVersion: 1
    });

    expect(playback.status).toBe("playing");
    expect(playback.currentTrackId).toBe(first.id);
  });

  it("enforces member permissions and host-only song request decisions", async () => {
    const { authService, roomService } = setup();
    const host = await authService.register({
      username: "host_3",
      password: "password123",
      nickname: "Host3"
    });
    const member = await authService.register({
      username: "member_3",
      password: "password123",
      nickname: "Member3"
    });

    const created = await roomService.createRoom(host.userId, "public", {
      roomType: "request"
    });
    await roomService.joinRoom(created.room.id, member.userId);

    const request = await roomService.createRoomRequest(created.room.id, member.userId, {
      provider: "bilibili",
      providerTrackId: "BV1xx411c7mD",
      title: "Bili Song",
      artist: "UP",
      album: null,
      durationMs: 120_000,
      artworkUrl: null
    });
    expect(request.status).toBe("pending");

    await expect(
      roomService.decideRoomRequest(created.room.id, member.userId, request.id, "approved")
    ).rejects.toThrow("Only the host can decide song requests.");

    const approved = await roomService.decideRoomRequest(
      created.room.id,
      host.userId,
      request.id,
      "approved"
    );
    expect(approved.status).toBe("approved");
  });

  it("keeps playback playing when a member leaves while another remains online, and pauses when room empties", async () => {
    const { authService, roomService } = setup();
    const host = await authService.register({
      username: "host_4",
      password: "password123",
      nickname: "Host4"
    });
    const member = await authService.register({
      username: "member_4",
      password: "password123",
      nickname: "Member4"
    });

    const created = await roomService.createRoom(host.userId, "public", {
      roomType: "interactive"
    });
    await roomService.joinRoom(created.room.id, member.userId);
    await roomService.updateMemberPresence(created.room.id, host.userId, "online");
    await roomService.updateMemberPresence(created.room.id, member.userId, "online");

    const track = await roomService.registerTrack(
      created.room.id,
      host.userId,
      buildProviderTrack("bilibili", "BV1xx411c7mD", "Stream Song", host.userId, "Host4")
    );
    await roomService.addQueueItem(created.room.id, host.userId, track.id);
    await roomService.updatePlayback(created.room.id, {
      action: "play",
      trackId: track.id,
      actorSessionId: host.userId,
      expectedVersion: 1
    });

    // Host goes offline while member is still online -> playback keeps running
    await roomService.updateMemberPresence(created.room.id, host.userId, "offline");
    let snap = await roomService.getRoomSnapshot(created.room.id, []);
    expect(snap.room.playback.status).toBe("playing");

    // Member goes offline -> room is now empty -> playback pauses
    await roomService.updateMemberPresence(created.room.id, member.userId, "offline");
    snap = await roomService.getRoomSnapshot(created.room.id, []);
    expect(snap.room.playback.status).toBe("paused");
  });

  it("syncRoom returns unchanged when revision matches and roomDeleted after deletion", async () => {
    const { authService, roomService } = setup();
    const host = await authService.register({
      username: "host_5",
      password: "password123",
      nickname: "Host5"
    });

    const created = await roomService.createRoom(host.userId, "private", {
      roomType: "interactive"
    });
    const full = await roomService.syncRoom(created.room.id, host.userId, 0, []);
    expect(full.roomDeleted).toBe(false);
    expect(full.snapshot?.room.id).toBe(created.room.id);

    await roomService.touchRoomRevision(created.room.id);
    const unchanged = await roomService.syncRoom(created.room.id, host.userId, 1, []);
    expect(unchanged.unchanged).toBe(true);
    expect(unchanged.snapshot).toBeNull();

    await roomService.deleteRoom(created.room.id, host.userId);
    const deleted = await roomService.syncRoom(created.room.id, host.userId, 1, []);
    expect(deleted.roomDeleted).toBe(true);
    expect(deleted.snapshot).toBeNull();
  });
});
