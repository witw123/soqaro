"use client";

import { memo, useEffect, useState } from "react";
import type { RoomMember, RoomMemberPermissions } from "@soqaro/shared";
import { MembersPanel } from "./MembersPanel";

type MembersTabPanelProps = {
  members: RoomMember[];
  now?: number;
  activeSessionId: string | null;
  isHost: boolean;
  onUpdateMemberPermissions: (
    memberId: string,
    permissions: RoomMemberPermissions
  ) => Promise<boolean>;
  onRemoveMember: (memberId: string) => Promise<boolean>;
};

function MembersTabPanelBase({
  members,
  now,
  activeSessionId,
  isHost,
  onUpdateMemberPermissions,
  onRemoveMember
}: MembersTabPanelProps) {
  const [localNow, setLocalNow] = useState(() => Date.now());

  useEffect(() => {
    if (typeof now === "number") return;
    setLocalNow(Date.now());
    const timer = window.setInterval(() => setLocalNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [now]);

  return (
    <div className="animate-fade-in flex w-full flex-col gap-5">
      <MembersPanel
        members={members}
        now={now ?? localNow}
        activeSessionId={activeSessionId}
        isHost={isHost}
        onUpdateMemberPermissions={onUpdateMemberPermissions}
        onRemoveMember={onRemoveMember}
      />
    </div>
  );
}

export const MembersTabPanel = memo(MembersTabPanelBase);
