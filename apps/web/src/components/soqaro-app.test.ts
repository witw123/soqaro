import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("SoqaroApp direct playback wiring", () => {
  it("mounts direct upstream playback and provider auth guard", () => {
    const source = readFileSync(new URL("./soqaro-app.tsx", import.meta.url), "utf8");

    expect(source).toContain("useRoomDirectPlayback");
    expect(source).toContain("useRoomProviderAuthGuard");
  });

  it("scopes retryNonce per track identity and suppresses initial auth-hydration retry", () => {
    const playbackSource = readFileSync(
      new URL("../features/room/hooks/use-room-direct-playback.ts", import.meta.url),
      "utf8"
    );
    const guardSource = readFileSync(
      new URL("../features/room/hooks/use-room-provider-auth-guard.ts", import.meta.url),
      "utf8"
    );

    expect(playbackSource).toContain("retryState.key === sourceIdentityKey ? retryState.nonce : 0");
    expect(guardSource).toContain("prev.netease === false && neteaseConnected");
    expect(guardSource).toContain("prev.qqmusic === false && qqmusicConnected");
    expect(guardSource).toContain('currentTrackSourceType === "netease"');
  });
});
