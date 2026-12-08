import { describe, expect, it } from "vitest";
import {
  createInitialRoomPageState,
  roomPageStateReducer
} from "./use-room-page-state";

describe("roomPageStateReducer", () => {
  it("initializes default room page controls", () => {
    expect(createInitialRoomPageState()).toMatchObject({
      activeDashboardTab: "library",
      availableRooms: [],
      playlists: [],
      isRecoveringRoom: false,
      isNavigatingRoomExit: false,
      volume: 0.72,
      playerResetEpoch: 0,
      suppressRoomRecovery: false
    });
  });

  it("accepts direct values and updater functions like React setState", () => {
    const initial = createInitialRoomPageState();
    const withEpoch = roomPageStateReducer(initial, {
      type: "set",
      key: "playerResetEpoch",
      value: 1
    });
    const withSameEpoch = roomPageStateReducer(withEpoch, {
      type: "set",
      key: "playerResetEpoch",
      value: (current) => (current === 1 ? current : 0)
    });

    expect(withSameEpoch).toBe(withEpoch);
    expect(withSameEpoch.playerResetEpoch).toBe(1);
  });

  it("updates state without losing other page state", () => {
    const initial = createInitialRoomPageState();
    const withRecovery = roomPageStateReducer(initial, {
      type: "set",
      key: "isRecoveringRoom",
      value: true
    });
    const withVolume = roomPageStateReducer(withRecovery, {
      type: "set",
      key: "volume",
      value: 0.5
    });

    expect(withVolume).toMatchObject({
      isRecoveringRoom: true,
      volume: 0.5
    });
  });
});
