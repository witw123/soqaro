"use client";

import { memo, useState } from "react";
import {
  getRoomMemberPermissions,
  type RoomMember,
  type RoomMemberPermissions
} from "@soqaro/shared";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  dedupeRoomMembers,
  formatMemberDuration,
  getMemberDurationMs
} from "./member-data";

type MembersPanelProps = {
  members: RoomMember[];
  now: number;
  activeSessionId: string | null;
  isHost: boolean;
  onUpdateMemberPermissions: (
    memberId: string,
    permissions: RoomMemberPermissions
  ) => Promise<boolean>;
  onRemoveMember: (memberId: string) => Promise<boolean>;
};

const memberPermissionOptions: Array<[keyof RoomMemberPermissions, string, string]> = [
  ["library", "曲库权", "添加和管理房间曲库"],
  ["queue", "队列权", "添加和整理共享队列"],
  ["player", "播放器权", "控制房间播放状态"]
];

export function MemberPermissionControls({
  permissions,
  onChange,
  pendingPermission = null,
  disabled = false
}: {
  permissions: RoomMemberPermissions;
  onChange: (permission: keyof RoomMemberPermissions, checked: boolean) => void;
  pendingPermission?: keyof RoomMemberPermissions | null;
  disabled?: boolean;
}) {
  return (
    <div className="grid gap-2 sm:grid-cols-3">
      {memberPermissionOptions.map(([permission, label, description]) => {
        const checked = permissions[permission];
        const pending = pendingPermission === permission;
        return (
          <div
            key={permission}
            className="flex min-h-9 items-center justify-between gap-2.5 rounded-lg border-[0.5px] border-surface-border px-2.5 py-1.5"
          >
            <span className="min-w-0">
              <span className="block text-xs font-medium text-foreground">{label}</span>
              <span className="mt-0.5 block truncate text-xs text-foreground-muted">
                {description}
              </span>
            </span>
            <button
              aria-checked={checked}
              aria-label={`${label}${checked ? "已开启" : "已关闭"}`}
              className={`relative h-7 w-12 shrink-0 rounded-full transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${checked ? "bg-accent" : "bg-surface-hover"} ${pending ? "cursor-wait opacity-60" : ""}`}
              disabled={disabled || pendingPermission !== null}
              onClick={() => onChange(permission, !checked)}
              role="switch"
              type="button"
            >
              <span
                className={`absolute left-1 top-1 h-5 w-5 rounded-full bg-white shadow-sm transition-transform duration-200 ${checked ? "translate-x-5" : "translate-x-0"}`}
              />
            </button>
          </div>
        );
      })}
    </div>
  );
}

function getPresence(member: RoomMember) {
  if (member.presenceState === "online") {
    return { dot: "animate-pulse bg-green-500", text: "text-green-400", label: "在线" };
  }
  if (member.presenceState === "reconnecting") {
    return { dot: "bg-amber-400", text: "text-amber-300", label: "重连中" };
  }
  return { dot: "bg-neutral-600", text: "text-foreground-muted", label: "离线" };
}

function MembersPanelBase({
  members,
  now,
  activeSessionId,
  isHost,
  onUpdateMemberPermissions,
  onRemoveMember
}: MembersPanelProps) {
  const [openSettingsMemberId, setOpenSettingsMemberId] = useState<string | null>(null);
  const [pendingPermission, setPendingPermission] = useState<string | null>(null);
  const [removeTarget, setRemoveTarget] = useState<RoomMember | null>(null);
  const [isRemoving, setIsRemoving] = useState(false);
  const normalizedMembers = dedupeRoomMembers(members);

  const handlePermissionChange = async (
    member: RoomMember,
    permission: keyof RoomMemberPermissions,
    checked: boolean
  ) => {
    const key = `${member.id}:${permission}`;
    setPendingPermission(key);
    try {
      await onUpdateMemberPermissions(member.id, {
        ...getRoomMemberPermissions(member),
        [permission]: checked
      });
    } finally {
      setPendingPermission(null);
    }
  };

  const handleRemove = async () => {
    if (!removeTarget) return;
    setIsRemoving(true);
    try {
      const removed = await onRemoveMember(removeTarget.id);
      if (removed) setRemoveTarget(null);
    } finally {
      setIsRemoving(false);
    }
  };

  return (
    <section className="flex w-full flex-col gap-1.5" data-testid="members-panel">
      {normalizedMembers.length > 0 ? (
        <div className="divide-y divide-surface-border/40">
          {normalizedMembers.map((member) => {
            const presence = getPresence(member);
            const canManageMember =
              isHost && member.role !== "host" && member.id !== activeSessionId;
            const isSettingsOpen = openSettingsMemberId === member.id;

            return (
              <div key={member.id} className="group">
                <article>
                  <button
                    aria-controls={`member-permissions-${member.id}`}
                    aria-expanded={isSettingsOpen}
                    className="flex w-full min-w-0 items-center gap-2.5 px-2.5 py-1.5 text-left transition-colors duration-200 hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-accent sm:px-3"
                    data-testid={`member-settings-${member.id}`}
                    onClick={() => setOpenSettingsMemberId(isSettingsOpen ? null : member.id)}
                    type="button"
                  >
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border-[0.5px] border-surface-border/60 bg-surface text-xs font-semibold text-foreground">
                      {member.nickname.slice(0, 1).toUpperCase()}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex min-w-0 items-center gap-2">
                        <strong className="truncate text-xs sm:text-sm font-semibold text-foreground">
                          {member.nickname}
                        </strong>
                        {member.id === activeSessionId ? (
                          <span className="shrink-0 text-xs text-foreground-muted">本机</span>
                        ) : null}
                      </span>
                      <span className="block text-xs text-foreground-muted">
                        {member.role === "host" ? "房主" : "成员"}
                      </span>
                    </span>
                    <span className={`flex shrink-0 items-center gap-1.5 text-xs ${presence.text}`}>
                      <span className={`h-1.5 w-1.5 rounded-full ${presence.dot}`} />
                      {presence.label}
                    </span>
                    <svg
                      aria-hidden="true"
                      className={`h-3.5 w-3.5 shrink-0 text-foreground-muted transition-transform duration-200 ${isSettingsOpen ? "rotate-180" : ""}`}
                      fill="none"
                      viewBox="0 0 24 24"
                      stroke="currentColor"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth="1.8"
                    >
                      <path d="m6 9 6 6 6-6" />
                    </svg>
                  </button>
                </article>
                {isSettingsOpen ? (
                  <div
                    className="motion-safe:animate-fade-in border-t border-surface-border/40 bg-surface/30 px-2.5 py-2 sm:px-3"
                    data-testid={`member-permissions-${member.id}`}
                    id={`member-permissions-${member.id}`}
                  >
                    <div className="mb-2 flex items-start justify-between gap-2.5">
                      <div>
                        <span className="block text-xs font-semibold text-foreground">
                          房间权限
                        </span>
                        <span
                          className="mt-0.5 block text-xs tabular-nums text-foreground-muted"
                          data-testid={`member-duration-${member.id}`}
                        >
                          已在房间 {formatMemberDuration(getMemberDurationMs(member, now))}
                        </span>
                      </div>
                      {canManageMember ? (
                        <Button
                          aria-label={`移除 ${member.nickname}`}
                          className="h-7 px-2 text-xs text-red-300 hover:text-red-200"
                          data-testid={`member-remove-${member.id}`}
                          onClick={() => setRemoveTarget(member)}
                          title="移除成员"
                          type="button"
                          variant="ghost"
                        >
                          移除成员
                        </Button>
                      ) : (
                        <span className="pt-0.5 text-xs text-foreground-muted">仅房主可修改</span>
                      )}
                    </div>
                    <MemberPermissionControls
                      disabled={!canManageMember || pendingPermission !== null}
                      onChange={(permission, checked) =>
                        void handlePermissionChange(member, permission, checked)
                      }
                      pendingPermission={
                        pendingPermission?.startsWith(`${member.id}:`)
                          ? (pendingPermission.slice(
                              member.id.length + 1
                            ) as keyof RoomMemberPermissions)
                          : null
                      }
                      permissions={getRoomMemberPermissions(member)}
                    />
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : (
        <p className="px-4 py-8 text-center text-xs text-foreground-muted">
          当前还没有成员进入房间。
        </p>
      )}
      <ConfirmDialog
        open={removeTarget !== null}
        title="移除房间成员"
        description={
          removeTarget
            ? `确定要将“${removeTarget.nickname}”移出这个房间吗？对方会立即失去房间访问权限。`
            : ""
        }
        confirmLabel="移除成员"
        destructive
        pending={isRemoving}
        onCancel={() => setRemoveTarget(null)}
        onConfirm={() => void handleRemove()}
      />
    </section>
  );
}

export const MembersPanel = memo(MembersPanelBase);
