"use client";

import { useCallback } from "react";
import type { RoomSnapshot, RoomType, TrackMeta } from "@soqaro/shared";

type UseRoomClipboardActionsInput = {
  roomSnapshot: RoomSnapshot | null;
  setStatusMessage: (message: string) => void;
};

const ROOM_TYPE_LABELS: Record<RoomType, string> = {
  interactive: "多人互动",
  request: "点歌房",
  radio: "自由电台"
};

export function buildRoomShareUrl(origin: string, roomId: string) {
  return new URL(`/room/${encodeURIComponent(roomId)}`, origin).toString();
}

function formatShareTrackLine(roomSnapshot: RoomSnapshot): string | null {
  const tracksById = new Map<string, TrackMeta>();
  for (const track of roomSnapshot.tracks) {
    tracksById.set(track.id, track);
  }

  const currentTrackId = roomSnapshot.room.playback.currentTrackId;
  const currentTrack = currentTrackId ? tracksById.get(currentTrackId) ?? null : null;
  const formatTrack = (track: TrackMeta) => {
    const artist = track.artist?.trim();
    return artist ? `《${track.title}》 - ${artist}` : `《${track.title}》`;
  };

  if (currentTrack) {
    const prefix = roomSnapshot.room.playback.status === "playing" ? "正在播放" : "当前曲目";
    return `${prefix}：${formatTrack(currentTrack)}`;
  }

  const nextQueuedTrackId = roomSnapshot.queue[0]?.trackId ?? null;
  const nextQueuedTrack = nextQueuedTrackId ? tracksById.get(nextQueuedTrackId) ?? null : null;
  if (nextQueuedTrack) {
    return `即将播放：${formatTrack(nextQueuedTrack)}`;
  }

  if (roomSnapshot.tracks.length > 0) {
    return `曲库已收录 ${roomSnapshot.tracks.length} 首歌曲`;
  }

  return null;
}

export function buildRoomShareText(roomSnapshot: RoomSnapshot, origin: string): string {
  const roomName = roomSnapshot.room.name?.trim() || "未命名房间";
  const roomTypeLabel = ROOM_TYPE_LABELS[roomSnapshot.room.roomType];
  const onlineCount = roomSnapshot.room.members.filter(
    (member) => member.presenceState === "online"
  ).length;
  const roomContext = onlineCount > 0
    ? `${roomTypeLabel}，${onlineCount} 人在线`
    : roomTypeLabel;
  const shareUrl = buildRoomShareUrl(origin, roomSnapshot.room.id);
  const trackLine = formatShareTrackLine(roomSnapshot);
  const joinCodeLine = roomSnapshot.room.hasPassword
    ? `房间码：${roomSnapshot.room.joinCode}（私密房间）`
    : `房间码：${roomSnapshot.room.joinCode}`;

  return [
    `来「${roomName}」一起听歌（${roomContext}）`,
    ...(trackLine ? [trackLine] : []),
    joinCodeLine,
    `点击加入 ${shareUrl}`
  ].join("\n");
}

export function useRoomClipboardActions({
  roomSnapshot,
  setStatusMessage
}: UseRoomClipboardActionsInput) {
  const handleCopyJoinCode = useCallback(async () => {
    if (!roomSnapshot) {
      return;
    }

    try {
      await navigator.clipboard.writeText(roomSnapshot.room.joinCode);
      setStatusMessage(`已复制房间码 ${roomSnapshot.room.joinCode}。`);
    } catch {
      setStatusMessage("复制房间码失败，请手动复制。");
    }
  }, [roomSnapshot, setStatusMessage]);

  const handleShareRoom = useCallback(async () => {
    if (!roomSnapshot) {
      return;
    }

    try {
      const shareText = buildRoomShareText(roomSnapshot, window.location.origin);
      await navigator.clipboard.writeText(shareText);
      setStatusMessage("已复制房间分享信息，好友打开链接即可加入听歌。");
    } catch {
      setStatusMessage("复制房间分享信息失败，请手动复制浏览器地址。");
    }
  }, [roomSnapshot, setStatusMessage]);

  return {
    handleCopyJoinCode,
    handleShareRoom
  };
}
