import { checkQQLoginQr, getAlbumInfo, getAlbumSongs, getMusicPlay, getQQLoginQr, getSearchByKey, getUserDetail, getUserPlaylists, songListDetail } from "@sansenjian/qq-music-api/services";
import { QqMusicApiClient } from "./qqmusic-api.client";
import { fetchProviderUrl } from "../provider-fetch";

jest.mock("@sansenjian/qq-music-api/services", () => ({
  checkQQLoginQr: jest.fn(),
  getMusicPlay: jest.fn(),
  getQQLoginQr: jest.fn(),
  getSearchByKey: jest.fn(),
  getLyric: jest.fn(),
  getUserPlaylists: jest.fn(),
  songListDetail: jest.fn(),
  getAlbumInfo: jest.fn(),
  getAlbumSongs: jest.fn(),
  getUserDetail: jest.fn()
}));
jest.mock("../provider-fetch", () => ({
  fetchProviderUrl: jest.fn()
}));

const mockedGetQQLoginQr = getQQLoginQr as jest.MockedFunction<typeof getQQLoginQr>;
const mockedCheckQQLoginQr = checkQQLoginQr as jest.MockedFunction<typeof checkQQLoginQr>;
const mockedGetSearchByKey = getSearchByKey as jest.MockedFunction<typeof getSearchByKey>;
const mockedGetMusicPlay = getMusicPlay as jest.MockedFunction<typeof getMusicPlay>;
const mockedGetUserPlaylists = getUserPlaylists as jest.MockedFunction<typeof getUserPlaylists>;
const mockedSongListDetail = songListDetail as jest.MockedFunction<typeof songListDetail>;
const mockedGetAlbumInfo = getAlbumInfo as jest.MockedFunction<typeof getAlbumInfo>;
const mockedGetAlbumSongs = getAlbumSongs as jest.MockedFunction<typeof getAlbumSongs>;
const mockedGetUserDetail = getUserDetail as unknown as jest.Mock;
const mockedFetchProviderUrl = fetchProviderUrl as jest.MockedFunction<typeof fetchProviderUrl>;

describe("QqMusicApiClient", () => {
  beforeEach(() => {
    jest.resetAllMocks();
  });

  it("reads the flat QR payload returned by qq-music-api", async () => {
    mockedGetQQLoginQr.mockResolvedValue({
      status: 200,
      body: {
        img: "data:image/png;base64,qr",
        qrsig: "qr-signature",
        ptqrtoken: "qr-token"
      }
    } as never);

    await expect(new QqMusicApiClient().createQrCode()).resolves.toEqual({
      qrimg: "data:image/png;base64,qr",
      qrsig: "qr-signature",
      ptqrtoken: "qr-token"
    });
  });

  it("accepts the nested QR payload used by older provider versions", async () => {
    mockedGetQQLoginQr.mockResolvedValue({
      status: 200,
      body: {
        response: {
          img: "data:image/png;base64:qr",
          qrsig: "qr-signature",
          ptqrtoken: "qr-token"
        }
      }
    } as never);

    await expect(new QqMusicApiClient().createQrCode()).resolves.toEqual({
      qrimg: "data:image/png;base64:qr",
      qrsig: "qr-signature",
      ptqrtoken: "qr-token"
    });
  });

  it("keeps polling when the flat QR status says the code is not scanned", async () => {
    mockedCheckQQLoginQr.mockResolvedValue({
      status: 200,
      body: { isOk: false, refresh: false, message: "未扫描二维码" }
    } as never);

    await expect(new QqMusicApiClient().checkQrCode({ qrsig: "qr-signature", ptqrtoken: "qr-token" })).resolves.toEqual({
      status: "pending",
      session: null,
      message: "未扫描二维码"
    });
    expect(mockedCheckQQLoginQr).toHaveBeenCalledWith({ params: { qrsig: "qr-signature", ptqrtoken: "qr-token" } });
  });

  it("returns a session when the flat QR status reports a completed login", async () => {
    mockedCheckQQLoginQr.mockResolvedValue({
      status: 200,
      body: {
        isOk: true,
        refresh: false,
        message: "登录成功",
        session: {
          uin: "123456",
          cookie: "uin=o123456; skey=secret"
        }
      }
    } as never);

    await expect(new QqMusicApiClient().checkQrCode({ qrsig: "qr-signature", ptqrtoken: "qr-token" })).resolves.toEqual({
      status: "connected",
      session: {
        cookie: "uin=o123456; skey=secret",
        userId: "123456",
        nickname: null,
        avatarUrl: null
      }
    });
  });

  it("normalizes lyric, playlist, and album SDK envelopes", async () => {
    mockedFetchProviderUrl.mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ req_0: { data: { lyric: Buffer.from("[00:01]Line").toString("base64") } } })
    } as never);
    mockedGetUserPlaylists.mockResolvedValue({ status: 200, body: { response: { code: 0, data: { playlists: [{ dissid: "1", dissname: "Favorites" }] } } } } as never);
    mockedSongListDetail.mockResolvedValue({ status: 200, body: { response: { cdlist: [{ disstid: "1", dissname: "Favorites", songlist: [] }] } } } as never);
    mockedGetAlbumInfo.mockResolvedValue({ status: 200, body: { data: { albumMid: "alb1", albumName: "Album" } } } as never);
    mockedGetAlbumSongs.mockResolvedValue({ status: 200, body: { data: { songList: [] } } } as never);

    const client = new QqMusicApiClient();
    await expect(client.getLyrics({ trackId: "song1", cookie: "secret" })).resolves.toMatchObject({ lyric: "[00:01]Line" });
    await expect(client.getUserPlaylists({ userId: "123", limit: 30, offset: 0, cookie: "secret" })).resolves.toMatchObject({ data: { playlists: [{ dissid: "1" }] } });
    await expect(client.getPlaylist({ playlistId: "1", cookie: "secret" })).resolves.toMatchObject({ cdlist: [{ disstid: "1" }] });
    await expect(client.getAlbum({ albumId: "alb1", cookie: "secret" })).resolves.toMatchObject({ info: { data: { albumMid: "alb1" } }, songs: { data: { songList: [] } } });
  });

  it("reads both nested and flat QQ search envelopes", async () => {
    mockedGetSearchByKey
      .mockResolvedValueOnce({ status: 200, body: { response: { data: { song: { list: [{ songmid: "song-mid" }] } } } } } as never)
      .mockResolvedValueOnce({ status: 200, body: { data: { song: { list: [{ songmid: "song-mid-2" }] } } } } as never);

    const client = new QqMusicApiClient();
    await expect(client.searchTracks({ keywords: "song", limit: 20, offset: 0, cookie: "secret" })).resolves.toEqual([{ songmid: "song-mid" }]);
    await expect(client.searchTracks({ keywords: "song", limit: 20, offset: 20, cookie: "secret" })).resolves.toEqual([{ songmid: "song-mid-2" }]);
  });

  it("uses QQ search types and reads a result envelope", async () => {
    mockedGetSearchByKey.mockResolvedValue({
      status: 200,
      body: { response: { data: { result: { albumList: [{ albumMID: "album-mid", albumName: "Album" }] } } } }
    } as never);

    await expect(new QqMusicApiClient().searchTracks({ keywords: "album", limit: 20, offset: 0, cookie: "secret", kind: "album" }))
      .resolves.toEqual([{ albumMID: "album-mid", albumName: "Album" }]);
    expect(mockedGetSearchByKey).toHaveBeenCalledWith(expect.objectContaining({
      params: expect.objectContaining({ t: 8, remoteplace: "txt.yqq.album" })
    }));
  });

  it("reads QQ albumList search results", async () => {
    mockedGetSearchByKey.mockResolvedValue({
      status: 200,
      body: { response: { data: { albumList: [{ albumMID: "album-mid", albumName: "Album" }] } } }
    } as never);

    await expect(new QqMusicApiClient().searchTracks({ keywords: "album", limit: 20, offset: 0, cookie: "secret", kind: "album" }))
      .resolves.toEqual([{ albumMID: "album-mid", albumName: "Album" }]);
  });

  it("reads QQ play URLs from current and nested response envelopes", async () => {
    mockedGetMusicPlay
      .mockResolvedValueOnce({ status: 200, body: { data: { playUrl: { "song-mid": { url: "http://aqqmusic.tc.qq.com/song.mp3" } } } } } as never)
      .mockResolvedValueOnce({ status: 200, body: { response: { data: { playUrl: { "song-mid": "https://aqqmusic.tc.qq.com/song.mp3" } } } } } as never)
      .mockResolvedValueOnce({ status: 200, body: { playUrl: { "song-mid": { purl: "https://aqqmusic.tc.qq.com/song.mp3" } } } } as never);

    const client = new QqMusicApiClient();
    await expect(client.getAudioUrl({ trackId: "song-mid", quality: "exhigh", cookie: "secret" })).resolves.toEqual({ url: "http://aqqmusic.tc.qq.com/song.mp3" });
    await expect(client.getAudioUrl({ trackId: "song-mid", quality: "high", cookie: "secret" })).resolves.toEqual({ url: "https://aqqmusic.tc.qq.com/song.mp3" });
    await expect(client.getAudioUrl({ trackId: "song-mid", quality: "standard", cookie: "secret" })).resolves.toEqual({ url: "https://aqqmusic.tc.qq.com/song.mp3" });
    expect(mockedGetMusicPlay.mock.calls.map(([arg]) => arg.params.quality)).toEqual(["320", "128", "128"]);

    mockedGetMusicPlay.mockResolvedValueOnce({
      status: 200,
      body: { data: { playUrl: { "song-mid": { url: "https://aqqmusic.tc.qq.com/song.flac" } } } }
    } as never);
    await expect(client.getAudioUrl({ trackId: "song-mid", quality: "lossless", cookie: "secret" })).resolves.toEqual({
      url: "https://aqqmusic.tc.qq.com/song.flac"
    });
    expect(mockedGetMusicPlay).toHaveBeenLastCalledWith(
      expect.objectContaining({
        params: expect.objectContaining({ quality: "flac" })
      })
    );
  });

  it("detects an expired QQ login from the profile response", async () => {
    mockedGetUserDetail.mockResolvedValue({
      status: 200,
      body: { response: { code: 1000, subcode: 1000, data: {} } }
    } as never);

    await expect(new QqMusicApiClient().validateCookie({ userId: "123", cookie: "uin=o123; qqmusic_key=expired" }))
      .rejects.toMatchObject({ kind: "auth-expired" });
  });

  it("accepts a valid QQ profile response", async () => {
    mockedGetUserDetail.mockResolvedValue({
      status: 200,
      body: { response: { code: 0, data: { nickname: "用户" } } }
    } as never);

    await expect(new QqMusicApiClient().validateCookie({ userId: "o123", cookie: "uin=o123; qqmusic_key=valid" }))
      .resolves.toEqual({ valid: true });
    expect(mockedGetUserDetail).toHaveBeenCalledWith({ uin: "123", cookie: "uin=o123; qqmusic_key=valid" });
  });

  it("searches QQ playlists through the current songlist endpoint", async () => {
    mockedFetchProviderUrl.mockResolvedValue(new Response(JSON.stringify({
      code: 0,
      subcode: 0,
      data: { list: [{ dissid: "playlist-id", dissname: "Playlist", imgurl: "https://img.qq.com/cover.jpg" }] }
    })));

    await expect(new QqMusicApiClient().searchPlaylists({ keywords: "song", limit: 20, offset: 0, cookie: "secret" }))
      .resolves.toEqual([{ dissid: "playlist-id", dissname: "Playlist", imgurl: "https://img.qq.com/cover.jpg" }]);
    expect(mockedFetchProviderUrl).toHaveBeenCalledWith(
      expect.objectContaining({
        hostname: "c.y.qq.com",
        pathname: "/soso/fcgi-bin/client_music_search_songlist"
      }),
      expect.objectContaining({ headers: expect.objectContaining({ Cookie: "secret" }) }),
      expect.any(Number),
      expect.any(Function),
      { allowSyntheticDns: true }
    );
  });

  it("does not turn QQ upstream playlist errors into an empty playlist", async () => {
    mockedGetUserPlaylists.mockResolvedValue({ status: 502, body: { error: "获取用户歌单失败" } } as never);
    await expect(new QqMusicApiClient().getUserPlaylists({ userId: "123", limit: 30, offset: 0, cookie: "secret" })).rejects.toMatchObject({ kind: "unavailable" });
  });

});
