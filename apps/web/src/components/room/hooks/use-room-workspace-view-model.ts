"use client";

import {
  useRoomDerivedState,
  type UseRoomDerivedStateInput
} from "@/components/room/hooks/use-room-derived-state";

export function useRoomWorkspaceViewModel(input: UseRoomDerivedStateInput) {
  return useRoomDerivedState(input);
}
