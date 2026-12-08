import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildRoomExitHref } from "./use-room-runtime";

const hooksDir = dirname(fileURLToPath(import.meta.url));
const readHookSource = (filename: string) =>
  readFileSync(join(hooksDir, filename), "utf8").replace(/\r\n/g, "\n");

describe("room runtime helpers", () => {
  it("routes authenticated room exits to the workspace", () => {
    expect(buildRoomExitHref({
      activeSession: { userId: "user_1" },
      workspaceEntryHref: "/app",
      authEntryHref: "/auth"
    })).toBe("/app");
  });

  it("routes unauthenticated room exits through auth", () => {
    expect(buildRoomExitHref({
      activeSession: null,
      workspaceEntryHref: "/app",
      authEntryHref: "/auth"
    })).toBe("/auth");
  });

  it("restarts the presence heartbeat when room.subscribe applies bootstrap state", () => {
    const realtimeRuntimeSource = readHookSource("room-realtime-runtime.ts");
    const bootstrapBlockMatch = realtimeRuntimeSource.match(
      /if \(bootstrapApplied\) \{[\s\S]*?\n\s*\}/
    );
    expect(bootstrapBlockMatch).not.toBeNull();
    expect(bootstrapBlockMatch?.[0] ?? "").toContain("startPresenceHeartbeatRef.current()");
  });
});
