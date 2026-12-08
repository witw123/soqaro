"use client";

import { useEffect, useMemo, useState, type DragEvent } from "react";
import type { AdminRoomSummary, RoomDirectoryItem } from "@soqaro/shared";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpToLine,
  GripVertical,
  Pin,
  RotateCcw,
  Save,
  X
} from "lucide-react";
import { adminApi } from "@/lib/network/admin-api";
import {
  packRoomsIntoContentMosaic,
  sortCuratedRooms,
  type MosaicTileSpan
} from "@/components/room-home/room-gallery-layout";

const PREVIEW_LG_SPAN: Record<MosaicTileSpan["lgSpan"], string> = {
  3: "col-span-3",
  4: "col-span-4",
  5: "col-span-5",
  6: "col-span-6",
  7: "col-span-7"
};

function getPersistedOrderedIds(rooms: AdminRoomSummary[]): string[] {
  return rooms
    .filter((room) => typeof room.homeOrder === "number")
    .sort((a, b) => (a.homeOrder ?? 0) - (b.homeOrder ?? 0))
    .map((room) => room.id);
}

function areIdArraysEqual(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

function toPreviewDirectoryItem(
  room: AdminRoomSummary,
  homeOrder: number | null
): RoomDirectoryItem {
  const roomType =
    room.roomType === "request" || room.roomType === "radio" ? room.roomType : "interactive";
  return {
    room: {
      id: room.id,
      joinCode: room.joinCode,
      name: room.name || "未命名房间",
      description: room.description ?? null,
      hasPassword: false,
      visibility: room.visibility === "private" ? "private" : "public",
      roomType,
      homeOrder,
      directoryHostNickname: room.hostNickname || room.hostId,
      directoryMemberCount: room.memberCount,
      directoryOnlineMemberCount: room.onlineMemberCount,
      directoryIsMember: false,
      directoryQueueDepth: 0,
      directoryPendingRequestCount: 0,
      directoryBroadcastState:
        roomType === "radio"
          ? room.playbackStatus === "playing"
            ? "on_air"
            : "off_air"
          : null,
      directoryNowPlaying: room.currentTrackTitle
        ? {
            title: room.currentTrackTitle,
            artist: "",
            artworkUrl: null
          }
        : null,
      directoryRequiredProviders: [],
      playbackStatus: room.playbackStatus === "playing" ? "playing" : "paused"
    }
  };
}

export function RoomHomeOrderPanel({
  rooms,
  onRefresh
}: {
  rooms: AdminRoomSummary[];
  onRefresh: () => Promise<void>;
}) {
  const persistedIds = useMemo(() => getPersistedOrderedIds(rooms), [rooms]);
  const [draftIds, setDraftIds] = useState<string[]>(persistedIds);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);

  const isDirty = useMemo(
    () => !areIdArraysEqual(draftIds, persistedIds),
    [draftIds, persistedIds]
  );

  // Sync draft with server refreshes only when the admin has no unsaved edits.
  useEffect(() => {
    if (!isDirty) {
      setDraftIds(persistedIds);
    }
  }, [isDirty, persistedIds]);

  const roomById = useMemo(() => new Map(rooms.map((room) => [room.id, room])), [rooms]);

  const pinnedRooms = useMemo(
    () =>
      draftIds
        .map((id) => roomById.get(id))
        .filter((room): room is AdminRoomSummary => Boolean(room)),
    [draftIds, roomById]
  );

  const pinnedIdSet = useMemo(() => new Set(pinnedRooms.map((room) => room.id)), [pinnedRooms]);

  const unpinnedPublicRooms = useMemo(
    () =>
      rooms
        .filter((room) => room.visibility !== "private" && !pinnedIdSet.has(room.id))
        .sort((a, b) => b.onlineMemberCount - a.onlineMemberCount),
    [pinnedIdSet, rooms]
  );

  // Build the exact 12-column desktop preview that users will see on the home page.
  const previewPacked = useMemo(() => {
    const publicRooms = rooms.filter(
      (room) => room.visibility !== "private" || pinnedIdSet.has(room.id)
    );
    const items = publicRooms.map((room) => {
      const orderIndex = draftIds.indexOf(room.id);
      return toPreviewDirectoryItem(room, orderIndex >= 0 ? orderIndex : null);
    });
    const sorted = sortCuratedRooms(items, null);
    return packRoomsIntoContentMosaic(sorted, null);
  }, [draftIds, pinnedIdSet, rooms]);

  function moveRoom(roomId: string, targetIndex: number) {
    setDraftIds((current) => {
      const next = current.filter((id) => id !== roomId);
      const bounded = Math.max(0, Math.min(next.length, targetIndex));
      next.splice(bounded, 0, roomId);
      return next;
    });
    setMessage(null);
  }

  function pinRoom(roomId: string, atTop = false) {
    setDraftIds((current) => {
      const filtered = current.filter((id) => id !== roomId);
      return atTop ? [roomId, ...filtered] : [...filtered, roomId];
    });
    setMessage(null);
  }

  function unpinRoom(roomId: string) {
    setDraftIds((current) => current.filter((id) => id !== roomId));
    setMessage(null);
  }

  function pinAllInPreviewOrder() {
    setDraftIds(previewPacked.map((entry) => entry.item.room.id));
    setMessage(null);
  }

  function clearAllPinned() {
    setDraftIds([]);
    setMessage(null);
  }

  function handleDragStart(event: DragEvent<HTMLElement>, roomId: string) {
    setDraggingId(roomId);
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", roomId);
  }

  function handleDragOver(event: DragEvent<HTMLElement>, targetRoomId: string) {
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    if (dragOverId !== targetRoomId) {
      setDragOverId(targetRoomId);
    }
  }

  function handleDropOnOrdered(event: DragEvent<HTMLElement>, targetRoomId: string) {
    event.preventDefault();
    const sourceId = draggingId || event.dataTransfer.getData("text/plain");
    setDraggingId(null);
    setDragOverId(null);
    if (!sourceId || sourceId === targetRoomId) return;

    setDraftIds((current) => {
      const targetIndex = current.indexOf(targetRoomId);
      if (targetIndex < 0) {
        // Dropped onto a room in the preview that wasn't pinned yet:
        // pin all preview items up to and including the target, then place source there.
        const previewIds = previewPacked.map((entry) => entry.item.room.id);
        const previewTargetIdx = previewIds.indexOf(targetRoomId);
        if (previewTargetIdx < 0) return current;
        const next = previewIds.filter((id) => id !== sourceId);
        next.splice(Math.min(previewTargetIdx, next.length), 0, sourceId);
        return next;
      }
      const next = current.filter((id) => id !== sourceId);
      next.splice(Math.min(targetIndex, next.length), 0, sourceId);
      return next;
    });
    setMessage(null);
  }

  function handleDragEnd() {
    setDraggingId(null);
    setDragOverId(null);
  }

  async function handleSave() {
    if (saving || !isDirty) return;
    setSaving(true);
    setMessage(null);
    try {
      const result = await adminApi.updateRoomHomeOrder(draftIds);
      setDraftIds(result.orderedRoomIds);
      await onRefresh();
      setMessage({
        tone: "ok",
        text:
          result.orderedRoomIds.length > 0
            ? `已保存首页排列（固定 ${result.orderedRoomIds.length} 个房间）`
            : "已恢复首页默认自动排序"
      });
    } catch (error) {
      setMessage({
        tone: "error",
        text: error instanceof Error ? error.message : "保存首页排列失败"
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-4">
      {/* 操作栏 */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border-[0.5px] border-[var(--slate-6)] bg-[var(--slate-2)] px-3.5 py-2.5">
        <div className="flex items-center gap-2 text-xs text-[var(--slate-11)]">
          <span className="font-medium text-[var(--slate-12)]">
            已固定 {pinnedRooms.length} 个
          </span>
          <span className="text-[var(--slate-8)]">/</span>
          <span>自动排序 {unpinnedPublicRooms.length} 个</span>
          {isDirty ? (
            <span className="rounded border-[0.5px] border-[var(--amber-6)] bg-[var(--amber-3)] px-1.5 py-0.5 text-xs text-[var(--amber-11)]">
              未保存
            </span>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {unpinnedPublicRooms.length > 0 ? (
            <button
              type="button"
              onClick={pinAllInPreviewOrder}
              disabled={saving}
              className="inline-flex h-7 items-center gap-1 rounded-md border-[0.5px] border-[var(--slate-6)] bg-[var(--slate-3)] px-2.5 text-xs text-[var(--slate-12)] transition-colors duration-[250ms] ease-out hover:bg-[var(--slate-4)] disabled:opacity-45 cursor-pointer"
            >
              <Pin className="h-3.5 w-3.5" />
              <span>固定全部房间</span>
            </button>
          ) : null}
          {draftIds.length > 0 ? (
            <button
              type="button"
              onClick={clearAllPinned}
              disabled={saving}
              className="inline-flex h-7 items-center gap-1 rounded-md border-[0.5px] border-[var(--slate-6)] bg-[var(--slate-2)] px-2.5 text-xs text-[var(--slate-11)] transition-colors duration-[250ms] ease-out hover:bg-[var(--slate-4)] hover:text-[var(--slate-12)] disabled:opacity-45 cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>恢复默认</span>
            </button>
          ) : null}
          {isDirty ? (
            <button
              type="button"
              onClick={() => {
                setDraftIds(persistedIds);
                setMessage(null);
              }}
              disabled={saving}
              className="inline-flex h-7 items-center rounded-md border-[0.5px] border-[var(--slate-6)] bg-[var(--slate-2)] px-2.5 text-xs text-[var(--slate-11)] transition-colors duration-[250ms] ease-out hover:bg-[var(--slate-4)] hover:text-[var(--slate-12)] disabled:opacity-45 cursor-pointer"
            >
              放弃更改
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={saving || !isDirty}
            className="inline-flex h-7 items-center gap-1.5 rounded-md bg-[var(--blue-9)] px-3 text-xs font-medium text-white transition-colors duration-[250ms] ease-out hover:bg-[var(--blue-10)] disabled:opacity-45 cursor-pointer"
          >
            <Save className="h-3.5 w-3.5" />
            <span>{saving ? "保存中..." : "保存排列"}</span>
          </button>
        </div>
      </div>

      {message ? (
        <div
          role="status"
          className={`rounded-lg border-[0.5px] px-3.5 py-2 text-xs ${
            message.tone === "ok"
              ? "border-[var(--green-6)] bg-[var(--green-3)] text-[var(--green-11)]"
              : "border-[var(--red-6)] bg-[var(--red-3)] text-[var(--red-11)]"
          }`}
        >
          {message.text}
        </div>
      ) : null}

      {/* 首页 12 列网格实时预览（可直接拖拽卡片交换位置） */}
      <section className="rounded-lg border-[0.5px] border-[var(--slate-6)] bg-[var(--slate-2)] p-3.5 space-y-2.5">
        <div className="flex items-center justify-between text-xs">
          <h3 className="font-medium text-[var(--slate-12)]">首页桌面端位置预览</h3>
          <span className="text-[var(--slate-11)]">拖拽卡片可直接调整位置</span>
        </div>

        {previewPacked.length > 0 ? (
          <div className="grid grid-cols-12 gap-2">
            {previewPacked.map(({ item, span }, idx) => {
              const roomId = item.room.id;
              const isPinned = pinnedIdSet.has(roomId);
              const isOver = dragOverId === roomId && draggingId !== roomId;
              const isDragging = draggingId === roomId;
              return (
                <div
                  key={roomId}
                  draggable
                  onDragStart={(event) => handleDragStart(event, roomId)}
                  onDragOver={(event) => handleDragOver(event, roomId)}
                  onDrop={(event) => handleDropOnOrdered(event, roomId)}
                  onDragEnd={handleDragEnd}
                  className={`${PREVIEW_LG_SPAN[span.lgSpan]} flex flex-col justify-between gap-2 rounded-lg border-[0.5px] p-2.5 select-none cursor-grab active:cursor-grabbing transition-colors duration-[250ms] ease-out ${
                    isOver
                      ? "border-[var(--blue-8)] bg-[var(--blue-3)]"
                      : isPinned
                      ? "border-[var(--blue-6)] bg-[var(--slate-3)]"
                      : "border-[var(--slate-6)] bg-[var(--slate-1)]"
                  } ${isDragging ? "opacity-50" : ""}`}
                >
                  <div className="flex items-center justify-between gap-1.5 min-w-0">
                    <span
                      className={`inline-flex shrink-0 items-center rounded px-1.5 py-0.5 font-mono text-xs ${
                        isPinned
                          ? "bg-[var(--blue-3)] text-[var(--blue-11)] border-[0.5px] border-[var(--blue-6)]"
                          : "bg-[var(--slate-3)] text-[var(--slate-11)] border-[0.5px] border-[var(--slate-6)]"
                      }`}
                    >
                      {isPinned ? `#${idx + 1}` : "自动"}
                    </span>
                    <span className="font-mono text-xs text-[var(--slate-10)] shrink-0">
                      {span.lgSpan}/12
                    </span>
                  </div>

                  <div className="min-w-0">
                    <div className="truncate text-xs font-medium text-[var(--slate-12)]">
                      {item.room.name}
                    </div>
                    <div className="mt-0.5 flex items-center justify-between gap-2 text-xs text-[var(--slate-11)] font-mono">
                      <span className="truncate">{item.room.joinCode}</span>
                      <span className="shrink-0">{item.room.directoryOnlineMemberCount} 人</span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="py-6 text-center text-xs text-[var(--slate-11)]">
            当前没有可展示的公开房间
          </div>
        )}
      </section>

      {/* 双栏列表：已固定顺序 + 未固定自动排序 */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* 已固定顺序 */}
        <section className="rounded-lg border-[0.5px] border-[var(--slate-6)] bg-[var(--slate-2)] overflow-hidden">
          <div className="flex items-center justify-between border-b-[0.5px] border-[var(--slate-6)] px-3.5 py-2.5 text-xs">
            <h3 className="font-medium text-[var(--slate-12)]">已固定顺序</h3>
            <span className="font-mono text-[var(--slate-11)]">{pinnedRooms.length} 个</span>
          </div>

          {pinnedRooms.length > 0 ? (
            <div className="divide-y divide-[var(--slate-6)]/60">
              {pinnedRooms.map((room, index) => {
                const isOver = dragOverId === room.id && draggingId !== room.id;
                const isDragging = draggingId === room.id;
                return (
                  <div
                    key={room.id}
                    draggable
                    onDragStart={(event) => handleDragStart(event, room.id)}
                    onDragOver={(event) => handleDragOver(event, room.id)}
                    onDrop={(event) => handleDropOnOrdered(event, room.id)}
                    onDragEnd={handleDragEnd}
                    className={`flex items-center gap-2.5 px-3 py-2 text-xs transition-colors duration-[250ms] ease-out ${
                      isOver ? "bg-[var(--blue-3)]" : "hover:bg-[var(--slate-3)]"
                    } ${isDragging ? "opacity-50" : ""}`}
                  >
                    <GripVertical className="h-3.5 w-3.5 shrink-0 text-[var(--slate-10)] cursor-grab" />
                    <span className="w-6 shrink-0 font-mono text-center text-[var(--blue-11)] font-medium">
                      {index + 1}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="truncate font-medium text-[var(--slate-12)]">
                          {room.name || "未命名房间"}
                        </span>
                        {room.visibility === "private" ? (
                          <span className="shrink-0 rounded border-[0.5px] border-[var(--slate-6)] bg-[var(--slate-3)] px-1 text-xs text-[var(--slate-11)]">
                            私密
                          </span>
                        ) : null}
                      </div>
                      <div className="truncate font-mono text-xs text-[var(--slate-11)]">
                        {room.joinCode} / {room.onlineMemberCount} 人在线
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        aria-label="置顶"
                        title="置顶"
                        disabled={index === 0}
                        onClick={() => moveRoom(room.id, 0)}
                        className="inline-flex h-6 w-6 items-center justify-center rounded border-[0.5px] border-[var(--slate-6)] bg-[var(--slate-2)] text-[var(--slate-11)] hover:bg-[var(--slate-4)] hover:text-[var(--slate-12)] disabled:opacity-35 cursor-pointer"
                      >
                        <ArrowUpToLine className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        aria-label="上移"
                        title="上移"
                        disabled={index === 0}
                        onClick={() => moveRoom(room.id, index - 1)}
                        className="inline-flex h-6 w-6 items-center justify-center rounded border-[0.5px] border-[var(--slate-6)] bg-[var(--slate-2)] text-[var(--slate-11)] hover:bg-[var(--slate-4)] hover:text-[var(--slate-12)] disabled:opacity-35 cursor-pointer"
                      >
                        <ArrowUp className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        aria-label="下移"
                        title="下移"
                        disabled={index === pinnedRooms.length - 1}
                        onClick={() => moveRoom(room.id, index + 1)}
                        className="inline-flex h-6 w-6 items-center justify-center rounded border-[0.5px] border-[var(--slate-6)] bg-[var(--slate-2)] text-[var(--slate-11)] hover:bg-[var(--slate-4)] hover:text-[var(--slate-12)] disabled:opacity-35 cursor-pointer"
                      >
                        <ArrowDown className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        aria-label="取消固定"
                        title="取消固定"
                        onClick={() => unpinRoom(room.id)}
                        className="inline-flex h-6 w-6 items-center justify-center rounded border-[0.5px] border-[var(--slate-6)] bg-[var(--slate-2)] text-[var(--slate-11)] hover:border-[var(--red-6)] hover:bg-[var(--red-3)] hover:text-[var(--red-11)] cursor-pointer"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="px-4 py-8 text-center text-xs text-[var(--slate-11)]">
              尚未固定房间，首页按在线人数与播放活跃度自动排列
            </div>
          )}
        </section>

        {/* 未固定房间 */}
        <section className="rounded-lg border-[0.5px] border-[var(--slate-6)] bg-[var(--slate-2)] overflow-hidden">
          <div className="flex items-center justify-between border-b-[0.5px] border-[var(--slate-6)] px-3.5 py-2.5 text-xs">
            <h3 className="font-medium text-[var(--slate-12)]">未固定公开房间</h3>
            <span className="font-mono text-[var(--slate-11)]">{unpinnedPublicRooms.length} 个</span>
          </div>

          {unpinnedPublicRooms.length > 0 ? (
            <div className="divide-y divide-[var(--slate-6)]/60">
              {unpinnedPublicRooms.map((room) => (
                <div
                  key={room.id}
                  className="flex items-center justify-between gap-2.5 px-3 py-2 text-xs hover:bg-[var(--slate-3)] transition-colors duration-[250ms] ease-out"
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium text-[var(--slate-12)]">
                      {room.name || "未命名房间"}
                    </div>
                    <div className="truncate font-mono text-xs text-[var(--slate-11)]">
                      {room.joinCode} / {room.onlineMemberCount} 人在线
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => pinRoom(room.id, true)}
                      className="inline-flex h-6 items-center gap-1 rounded border-[0.5px] border-[var(--slate-6)] bg-[var(--slate-2)] px-2 text-xs text-[var(--slate-11)] hover:bg-[var(--slate-4)] hover:text-[var(--slate-12)] cursor-pointer"
                    >
                      <ArrowUpToLine className="h-3 w-3" />
                      <span>置顶</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => pinRoom(room.id, false)}
                      className="inline-flex h-6 items-center gap-1 rounded border-[0.5px] border-[var(--slate-6)] bg-[var(--slate-3)] px-2 text-xs text-[var(--slate-12)] hover:bg-[var(--slate-4)] cursor-pointer"
                    >
                      <Pin className="h-3 w-3" />
                      <span>加入排列</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="px-4 py-8 text-center text-xs text-[var(--slate-11)]">
              全部公开房间均已固定顺序
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
