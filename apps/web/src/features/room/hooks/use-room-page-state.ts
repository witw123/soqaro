"use client";

import { useCallback, useReducer, type SetStateAction } from "react";
import type { Playlist, RoomDirectoryItem } from "@soqaro/shared";

export type RoomPageState = {
  activeDashboardTab: "library" | "search" | "local" | "members";
  availableRooms: RoomDirectoryItem[];
  playlists: Playlist[];
  suppressRoomRecovery: boolean;
  isRecoveringRoom: boolean;
  isNavigatingRoomExit: boolean;
  volume: number;
  playerResetEpoch: number;
};

type RoomPageStateKey = keyof RoomPageState;

type RoomPageStateAction = {
  [TKey in RoomPageStateKey]: {
    type: "set";
    key: TKey;
    value: SetStateAction<RoomPageState[TKey]>;
  };
}[RoomPageStateKey];

export function createInitialRoomPageState(): RoomPageState {
  return {
    activeDashboardTab: "library",
    availableRooms: [],
    playlists: [],
    suppressRoomRecovery: false,
    isRecoveringRoom: false,
    isNavigatingRoomExit: false,
    volume: 0.72,
    playerResetEpoch: 0
  };
}

function resolveSetStateAction<TValue>(current: TValue, value: SetStateAction<TValue>) {
  return typeof value === "function" ? (value as (current: TValue) => TValue)(current) : value;
}

export function roomPageStateReducer(
  state: RoomPageState,
  action: RoomPageStateAction
): RoomPageState {
  const currentValue = state[action.key];
  const nextValue = resolveSetStateAction(
    currentValue,
    action.value as SetStateAction<typeof currentValue>
  );
  return Object.is(nextValue, currentValue)
    ? state
    : {
        ...state,
        [action.key]: nextValue
      };
}

export function useRoomPageState() {
  const [state, dispatch] = useReducer(
    roomPageStateReducer,
    undefined,
    createInitialRoomPageState
  );

  const setAvailableRooms = useCallback(
    (value: SetStateAction<RoomDirectoryItem[]>) =>
      dispatch({ type: "set", key: "availableRooms", value }),
    []
  );
  const setPlaylists = useCallback(
    (value: SetStateAction<Playlist[]>) => dispatch({ type: "set", key: "playlists", value }),
    []
  );
  const setSuppressRoomRecovery = useCallback(
    (value: SetStateAction<boolean>) =>
      dispatch({ type: "set", key: "suppressRoomRecovery", value }),
    []
  );
  const setIsRecoveringRoom = useCallback(
    (value: SetStateAction<boolean>) =>
      dispatch({ type: "set", key: "isRecoveringRoom", value }),
    []
  );
  const setIsNavigatingRoomExit = useCallback(
    (value: SetStateAction<boolean>) =>
      dispatch({ type: "set", key: "isNavigatingRoomExit", value }),
    []
  );
  const setActiveDashboardTab = useCallback(
    (value: SetStateAction<RoomPageState["activeDashboardTab"]>) =>
      dispatch({ type: "set", key: "activeDashboardTab", value }),
    []
  );
  const setVolume = useCallback(
    (value: SetStateAction<number>) => dispatch({ type: "set", key: "volume", value }),
    []
  );
  const setPlayerResetEpoch = useCallback(
    (value: SetStateAction<number>) => dispatch({ type: "set", key: "playerResetEpoch", value }),
    []
  );

  return {
    ...state,
    setAvailableRooms,
    setPlaylists,
    setSuppressRoomRecovery,
    setIsRecoveringRoom,
    setIsNavigatingRoomExit,
    setActiveDashboardTab,
    setVolume,
    setPlayerResetEpoch
  };
}
