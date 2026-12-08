import type { Socket } from "socket.io";
import type { RoomSnapshot, RoomSubscribeAckPayload } from "@soqaro/shared";
import { readUserSessionCookie } from "../auth/auth.cookies";
import { isPrivateAddress } from "../providers/provider-fetch";

export type RealtimeRateLimitBucket = {
  windowStartedAt: number;
  count: number;
};

export function getSocketSessionToken(client: Socket): string | undefined {
  const authToken =
    typeof client.handshake.auth?.sessionToken === "string"
      ? client.handshake.auth.sessionToken
      : undefined;

  if (authToken) {
    return authToken;
  }

  const headerToken = client.handshake.headers["x-session-token"];
  if (typeof headerToken === "string") {
    return headerToken;
  }

  return readUserSessionCookie(client.handshake.headers.cookie);
}

export function getSocketIp(client: Socket): string {
  const directAddress =
    client.handshake.address || client.conn.remoteAddress || "unknown";
  if (isPrivateAddress(directAddress)) {
    const realIp = client.handshake.headers["x-real-ip"];
    if (typeof realIp === "string" && realIp.trim()) {
      return realIp.trim();
    }
  }
  return directAddress;
}

export function buildSubscribeAck(snapshot: RoomSnapshot): RoomSubscribeAckPayload {
  return {
    ok: true,
    serverNow: new Date().toISOString(),
    bootstrap: {
      roomId: snapshot.room.id,
      roomRevision: snapshot.room.roomRevision ?? 0,
      presenceRevision: snapshot.room.presenceRevision ?? 0,
      playback: snapshot.room.playback,
      members: snapshot.room.members.map((member) => ({
        id: member.id,
        presenceState: member.presenceState,
        role: member.role
      }))
    }
  };
}
