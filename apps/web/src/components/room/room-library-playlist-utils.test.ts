import { describe, expect, it } from "vitest";
import type { Playlist, TrackMeta } from "@soqaro/shared";
import {
  buildFallbackPlaylistTracks,
  buildRoomTrackKeySet,
  getRoomPlaylistSource,
  getRoomPlaylistSourceKey,
  isTrackInRoom,
  parsePlaylistProviderTrack
} from "./room-library-playlist-utils";

function makePlaylist(tags: string[], trackIds: string[] = []): Playlist {
  return {
    id: "pl-1",
    ownerId: "user-1",
    title: "测试歌单",
    description: null,
    coverUrl: null,
    tags,
    isCollaborative: false,
    trackIds,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z"
  };
}

describe("room-library-playlist-utils", () => {
  it("resolves album, network, and direct playlist sources and stable keys", () => {
    const albumSource = getRoomPlaylistSource(makePlaylist(["album:qqmusic:00123"]));
    expect(albumSource).toEqual({ type: "album", provider: "qqmusic", albumId: "00123" });
    expect(getRoomPlaylistSourceKey(albumSource)).toBe("album:qqmusic:00123");

    const neteaseSource = getRoomPlaylistSource(makePlaylist(["network:netease:998877"]));
    expect(neteaseSource).toEqual({ type: "playlist", provider: "netease", playlistId: "998877" });
    expect(getRoomPlaylistSourceKey(neteaseSource)).toBe("playlist:netease:998877");

    const bilibiliSource = getRoomPlaylistSource(makePlaylist(["bilibili:BV1xx411c7mD"]));
    expect(bilibiliSource).toEqual({ type: "bilibili", bvid: "BV1xx411c7mD" });
    expect(getRoomPlaylistSourceKey(bilibiliSource)).toBe("bilibili:BV1xx411c7mD");

    expect(getRoomPlaylistSource(makePlaylist(["custom"]))).toBeNull();
    expect(getRoomPlaylistSourceKey(null)).toBe("");
  });

  it("parses provider-prefixed track IDs without dropping bilibili cid", () => {
    const netease = parsePlaylistProviderTrack("provider:netease:1859245776");
    expect(netease).toMatchObject({ provider: "netease", providerTrackId: "1859245776" });

    expect(parsePlaylistProviderTrack("provider:netease:abc")).toBeNull();

    const qq = parsePlaylistProviderTrack("qqmusic:0039MnYb0qxYhV");
    expect(qq).toMatchObject({ provider: "qqmusic", providerTrackId: "0039MnYb0qxYhV" });

    const biliWithCid = parsePlaylistProviderTrack("provider:bilibili:BV1xx411c7mD:987654");
    expect(biliWithCid).toMatchObject({
      provider: "bilibili",
      providerTrackId: "BV1xx411c7mD:987654",
      bvid: "BV1xx411c7mD",
      cid: 987654
    });

    const bareBvid = parsePlaylistProviderTrack("BV1xx411c7mD");
    expect(bareBvid).toMatchObject({
      provider: "bilibili",
      providerTrackId: "BV1xx411c7mD",
      bvid: "BV1xx411c7mD"
    });
  });

  it("matches room tracks across provider: and raw keys", () => {
    const roomTracks: TrackMeta[] = [
      {
        id: "track-1",
        title: "NetEase Song",
        artist: "Artist A",
        album: null,
        lyrics: null,
        artworkUrl: null,
        durationMs: 180_000,
        bitrate: null,
        ownerSessionId: "user-1",
        ownerNickname: "Tester",
        sourceType: "netease",
        sourceRef: { provider: "netease", trackId: "12345" }
      }
    ];

    const keySet = buildRoomTrackKeySet(roomTracks);
    expect(isTrackInRoom(keySet, "provider:netease:12345")).toBe(true);
    expect(isTrackInRoom(keySet, "netease:12345")).toBe(true);
    expect(isTrackInRoom(keySet, "provider:qqmusic:999")).toBe(false);
  });

  it("builds fallback tracks from raw provider IDs", () => {
    const resolved = buildFallbackPlaylistTracks([
      "provider:qqmusic:001122",
      "provider:bilibili:BV1ab411c7mD:5566",
      "unknown-id"
    ]);

    expect(resolved[0]?.providerTrack).toMatchObject({
      provider: "qqmusic",
      providerTrackId: "001122"
    });

    expect(resolved[1]?.providerTrack).toMatchObject({
      provider: "bilibili",
      providerTrackId: "BV1ab411c7mD:5566",
      bvid: "BV1ab411c7mD",
      cid: 5566
    });

    expect(resolved[2]).toMatchObject({
      key: "unknown-id",
      title: "曲目 3",
      providerTrack: null
    });
  });
});
