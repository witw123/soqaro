import { RoomSessionRegistryService } from "./room-session-registry.service";
import { SignalingGateway } from "./signaling.gateway";

type TestClient = {
  id: string;
  data: Record<string, unknown>;
  leave: jest.Mock;
};

type GatewayWithCleanup = {
  cleanupFailedRoomSubscribe: (
    client: TestClient,
    roomId: string,
    sessionId: string,
    previousLease?: unknown
  ) => Promise<void>;
};

describe("SignalingGateway subscription cleanup", () => {
  it("cleans every local and persisted presence artifact after a failed subscribe", async () => {
    const registry = {
      isActiveSessionSocket: jest.fn().mockReturnValue(true),
      cancelPendingDisconnectCleanup: jest.fn(),
      unregisterSessionSocket: jest.fn(),
      updateMemberPresence: jest.fn().mockResolvedValue(true)
    };
    const sessionLease = {
      belongsTo: jest.fn().mockResolvedValue(true),
      release: jest.fn().mockResolvedValue(undefined),
      invalidateSocket: jest.fn()
    };
    const metrics = { unbindRealtimeSocket: jest.fn() };
    const client: TestClient = {
      id: "socket-1",
      data: {
        roomId: "room-1",
        sessionId: "session-1",
        sessionFenceToken: "fence-1",
        isRealtimeAuthenticated: true
      },
      leave: jest.fn()
    };
    const gateway = Object.assign(Object.create(SignalingGateway.prototype), {
      registry,
      sessionLease,
      metrics
    }) as GatewayWithCleanup;

    await gateway.cleanupFailedRoomSubscribe(client, "room-1", "session-1");

    expect(registry.updateMemberPresence).toHaveBeenCalledWith("room-1", "session-1", "offline");
    expect(sessionLease.release).toHaveBeenCalledWith(client);
    expect(client.leave).toHaveBeenCalledWith("room-1");
    expect(client.data.isRealtimeAuthenticated).toBe(false);
    expect(client.data.roomId).toBeUndefined();
  });

  it("does not mark a replaced socket offline during failed subscribe cleanup", async () => {
    const registry = {
      isActiveSessionSocket: jest.fn().mockReturnValue(false),
      cancelPendingDisconnectCleanup: jest.fn(),
      unregisterSessionSocket: jest.fn(),
      updateMemberPresence: jest.fn().mockResolvedValue(true)
    };
    const client: TestClient = {
      id: "socket-old",
      data: {
        roomId: "room-1",
        sessionId: "session-1",
        sessionFenceToken: "old-fence"
      },
      leave: jest.fn()
    };
    const gateway = Object.assign(Object.create(SignalingGateway.prototype), {
      registry,
      sessionLease: {
        belongsTo: jest.fn().mockResolvedValue(false),
        release: jest.fn().mockResolvedValue(undefined),
        invalidateSocket: jest.fn()
      },
      metrics: { unbindRealtimeSocket: jest.fn() }
    }) as GatewayWithCleanup;

    await gateway.cleanupFailedRoomSubscribe(client, "room-1", "session-1");

    expect(registry.updateMemberPresence).not.toHaveBeenCalled();
  });

  it("rolls back lease to previousLease and does not mark presence offline when previousLease belongs to another socket", async () => {
    const registry = {
      isActiveSessionSocket: jest.fn().mockReturnValue(true),
      cancelPendingDisconnectCleanup: jest.fn(),
      unregisterSessionSocket: jest.fn(),
      updateMemberPresence: jest.fn().mockResolvedValue(true)
    };
    const sessionLease = {
      belongsTo: jest.fn().mockResolvedValue(true),
      rollback: jest.fn().mockResolvedValue(true),
      release: jest.fn().mockResolvedValue(undefined),
      invalidateSocket: jest.fn()
    };
    const metrics = { unbindRealtimeSocket: jest.fn() };
    const client: TestClient = {
      id: "socket-new",
      data: {
        roomId: "room-1",
        sessionId: "session-1",
        sessionFenceToken: "fence-new",
        isRealtimeAuthenticated: true
      },
      leave: jest.fn()
    };
    const gateway = Object.assign(Object.create(SignalingGateway.prototype), {
      registry,
      sessionLease,
      metrics
    }) as GatewayWithCleanup;

    const previousLease = {
      socketId: "socket-old",
      fenceToken: "fence-old"
    };

    await gateway.cleanupFailedRoomSubscribe(client, "room-1", "session-1", previousLease);

    expect(sessionLease.rollback).toHaveBeenCalledWith("room-1", "session-1", previousLease, {
      socketId: "socket-new",
      fenceToken: "fence-new"
    });
    expect(registry.updateMemberPresence).not.toHaveBeenCalled();
    expect(client.leave).toHaveBeenCalledWith("room-1");
  });
});

describe("SignalingGateway chat & reactions", () => {
  it("persists a canonical message and broadcasts it to every room client", async () => {
    const emit = jest.fn();
    const message = {
      id: "chat_1",
      roomId: "room_1",
      senderId: "user_1",
      senderName: "Alice",
      content: "hello",
      timestamp: 1
    };
    const roomChatService = { append: jest.fn().mockResolvedValue(message) };
    const server = { to: jest.fn().mockReturnValue({ emit }) };
    const gateway = Object.assign(Object.create(SignalingGateway.prototype), {
      assertRealtimeRateLimit: jest.fn(),
      assertRealtimeClient: jest.fn(),
      sessionLease: { assert: jest.fn().mockResolvedValue(undefined) },
      authService: {
        getUserOrThrow: jest.fn().mockResolvedValue({ id: "user_1", nickname: "Alice" })
      },
      roomChatService,
      server
    }) as {
      handleRoomChat: (
        client: { data: Record<string, unknown> },
        payload: unknown
      ) => Promise<unknown>;
    };

    await expect(
      gateway.handleRoomChat(
        { data: { sessionId: "user_1" } },
        { roomId: "room_1", content: "hello" }
      )
    ).resolves.toEqual(message);

    expect(roomChatService.append).toHaveBeenCalledWith({
      roomId: "room_1",
      sessionId: "user_1",
      senderName: "Alice",
      content: "hello"
    });
    expect(server.to).toHaveBeenCalledWith("room_1");
    expect(emit).toHaveBeenCalledWith("room.chat", message);
  });

  it("sanitizes trackId and broadcasts reaction", async () => {
    const emit = jest.fn();
    const server = { to: jest.fn().mockReturnValue({ emit }) };
    const roomService = {
      getRoomSnapshot: jest.fn(),
      getRoomCurrentTrackId: jest.fn().mockResolvedValue("track_current"),
      recordRoomReaction: jest.fn().mockResolvedValue(5)
    };
    const gateway = Object.assign(Object.create(SignalingGateway.prototype), {
      assertRealtimeRateLimit: jest.fn(),
      assertRealtimeClient: jest.fn(),
      sessionLease: { assert: jest.fn().mockResolvedValue(undefined) },
      authService: {
        getUserOrThrow: jest.fn().mockResolvedValue({ id: "user_1", nickname: "Alice" })
      },
      roomService,
      server
    }) as {
      handleRoomReaction: (
        client: { data: Record<string, unknown> },
        payload: unknown
      ) => Promise<unknown>;
    };

    const result = await gateway.handleRoomReaction(
      { data: { sessionId: "user_1" } },
      { roomId: "room_1", reaction: "like", trackId: "   " }
    );

    expect(roomService.recordRoomReaction).toHaveBeenCalledWith({
      roomId: "room_1",
      userId: "user_1",
      trackId: "track_current",
      reactionType: "like"
    });
    expect(result).toMatchObject({
      roomId: "room_1",
      senderId: "user_1",
      reaction: "like",
      trackId: "track_current",
      totalCount: 5
    });
  });

  it("returns lease-missing when the session lease expired so the client can resubscribe", async () => {
    const gateway = Object.assign(Object.create(SignalingGateway.prototype), {
      ensureBroadcasterServer: jest.fn(),
      assertRealtimeClient: jest.fn(),
      assertUserStillActive: jest.fn().mockResolvedValue(undefined),
      sessionLease: {
        checkSocketLease: jest.fn().mockResolvedValue("missing")
      }
    }) as {
      handleRoomPresence: (
        client: { data: Record<string, unknown> },
        payload: unknown
      ) => Promise<unknown>;
    };

    await expect(
      gateway.handleRoomPresence(
        { data: { roomId: "room_1", sessionId: "user_1", isRealtimeAuthenticated: true } },
        { roomId: "room_1", sessionId: "user_1" }
      )
    ).resolves.toEqual({ ok: false, reason: "lease-missing" });
  });

  it("evicts member sockets through RoomSessionRegistryService", async () => {
    const socket = {
      id: "socket-1",
      data: { roomId: "room-1", sessionId: "user-1", sessionFenceToken: "fence-1" },
      leave: jest.fn(),
      emit: jest.fn()
    };
    const sessionLease = {
      invalidateSocket: jest.fn(),
      release: jest.fn().mockResolvedValue(undefined),
      forceDelete: jest.fn().mockResolvedValue(undefined)
    };
    const metrics = { unbindRealtimeSocket: jest.fn(), clearRoom: jest.fn() };
    const registry = new RoomSessionRegistryService(
      sessionLease as never,
      {} as never,
      {} as never,
      metrics as never
    );
    registry.setServer({ sockets: { sockets: new Map([["socket-1", socket]]) } } as never);
    registry.registerSessionSocket("room-1", "user-1", "socket-1", "fence-1");

    await registry.evictMemberSockets("room-1", "user-1");

    expect(socket.leave).toHaveBeenCalledWith("room-1");
    expect(sessionLease.release).toHaveBeenCalledWith(socket);
    expect(sessionLease.forceDelete).toHaveBeenCalledWith("room-1", "user-1");
    expect(registry.isActiveSessionSocket("room-1", "user-1", "socket-1")).toBe(false);
  });
});
