import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("SoqaroApp direct playback wiring", () => {
  it("mounts direct upstream playback and provider auth guard", () => {
    const source = readFileSync(new URL("./soqaro-app.tsx", import.meta.url), "utf8");

    expect(source).toContain("useRoomDirectPlayback");
    expect(source).toContain("useRoomProviderAuthGuard");
  });
});
