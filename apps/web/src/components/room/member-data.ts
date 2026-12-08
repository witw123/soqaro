import type { RoomMember } from "@soqaro/shared";

const presencePriority: Record<RoomMember["presenceState"], number> = {
  online: 3,
  reconnecting: 2,
  offline: 1
};

function preferMember(current: RoomMember, candidate: RoomMember) {
  const currentScore = presencePriority[current.presenceState];
  const candidateScore = presencePriority[candidate.presenceState];
  return candidateScore >= currentScore ? candidate : current;
}

export function dedupeRoomMembers(members: RoomMember[]) {
  const byMemberId = new Map<string, RoomMember>();
  for (const member of members) {
    const current = byMemberId.get(member.id);
    byMemberId.set(member.id, current ? preferMember(current, member) : member);
  }
  return [...byMemberId.values()];
}

export function getMemberDurationMs(
  member: Pick<RoomMember, "joinedAt">,
  now = Date.now()
) {
  const joinedAtMs = new Date(member.joinedAt).getTime();
  if (!Number.isFinite(joinedAtMs) || !Number.isFinite(now)) {
    return 0;
  }

  return Math.max(0, now - joinedAtMs);
}

export function formatMemberDuration(durationMs: number) {
  const totalSeconds = Math.floor(Math.max(0, durationMs) / 1_000);
  const seconds = totalSeconds % 60;
  const minutes = Math.floor(totalSeconds / 60) % 60;
  const hours = Math.floor(totalSeconds / 3_600);

  return [hours, minutes, seconds]
    .map((value) => String(value).padStart(2, "0"))
    .join(":");
}
