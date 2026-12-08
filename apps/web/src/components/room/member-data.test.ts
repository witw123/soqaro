import { describe, expect, it } from "vitest";
import {
  dedupeRoomMembers,
  formatMemberDuration,
  getMemberDurationMs
} from "./member-data";

describe("member data normalization", () => {
  it("keeps one authoritative member record per member id", () => {
    const members = dedupeRoomMembers([
      {
        id: "member_1",
        nickname: "Member",
        role: "member",
        joinedAt: "2026-07-15T09:00:00.000Z",
        presenceState: "offline"
      },
      {
        id: "member_1",
        nickname: "Member",
        role: "member",
        joinedAt: "2026-07-15T09:00:00.000Z",
        presenceState: "online"
      }
    ]);

    expect(members).toHaveLength(1);
    expect(members[0]).toMatchObject({ presenceState: "online" });
  });

  it("calculates and formats the duration since a member joined", () => {
    const joinedAt = "2026-07-15T09:00:00.000Z";
    const now = Date.parse("2026-07-15T10:02:03.000Z");

    expect(getMemberDurationMs({ joinedAt }, now)).toBe(3_723_000);
    expect(formatMemberDuration(getMemberDurationMs({ joinedAt }, now))).toBe("01:02:03");
  });

  it("keeps invalid join timestamps safe for member cards", () => {
    expect(getMemberDurationMs({ joinedAt: "not-a-date" }, Date.now())).toBe(0);
    expect(formatMemberDuration(-1)).toBe("00:00:00");
  });
});
