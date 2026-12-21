import { HttpException, HttpStatus, NotFoundException } from "@nestjs/common";
import { createApiErrorResponse, errorCodes } from "@soqaro/shared";
import { EventEmitter } from "node:events";
import type { Request, Response } from "express";
import type { AbuseProtectionService } from "../../../common/security/abuse-protection.service";
import type { AuthService } from "../../auth/auth.service";
import * as providerStream from "../provider-stream";
import { BilibiliController } from "./bilibili.controller";
import type { BilibiliService } from "./bilibili.service";

function createRequest(ip = "198.51.100.7"): Request {
  const req = new EventEmitter() as unknown as Request & {
    ip: string;
    headers: Record<string, string>;
    socket: { remoteAddress: string };
  };
  req.ip = ip;
  req.headers = {};
  req.socket = { remoteAddress: ip } as never;
  return req;
}

function createResponse() {
  const headers: Record<string, string> = {};
  const res = new EventEmitter() as unknown as Response & {
    statusCode: number;
  };
  res.statusCode = 200;
  res.status = jest.fn((code: number) => {
    res.statusCode = code;
    return res;
  }) as never;
  res.setHeader = jest.fn((name: string, value: string | string[]) => {
    headers[name.toLowerCase()] = Array.isArray(value) ? value.join(",") : String(value);
    return res;
  }) as never;
  res.end = jest.fn(() => res) as never;
  return { res, headers };
}

describe("BilibiliController", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  function createController() {
    const service = {
      search: jest.fn().mockResolvedValue({ items: [] }),
      getRanking: jest.fn().mockResolvedValue({ items: [] }),
      importFavorite: jest.fn().mockResolvedValue({ items: [], total: 0 }),
      getVideoDetail: jest.fn().mockResolvedValue({ bvid: "BV1xx411c7mD" }),
      getVideoParts: jest.fn().mockResolvedValue([]),
      resolveTrack: jest.fn().mockResolvedValue({}),
      getLyrics: jest.fn().mockResolvedValue({ lines: [] }),
      resolveAudio: jest.fn().mockResolvedValue({ url: "https://cdn.bilivideo.com/a.m4s" }),
      openAudioStream: jest.fn().mockResolvedValue({
        status: 200,
        headers: { "content-length": "123" },
        body: null
      })
    } as unknown as BilibiliService;

    const auth = {
      getAuthSessionByTokenOrThrow: jest.fn(async (token?: string) => {
        if (token === "valid-token") return { userId: "user-42" };
        throw new Error("Unauthorized.");
      })
    } as unknown as AuthService;

    const abuseProtection = {
      enforce: jest.fn().mockResolvedValue(undefined)
    } as unknown as AbuseProtectionService;

    return {
      controller: new BilibiliController(service, auth, abuseProtection),
      service,
      abuseProtection
    };
  }

  it("allows anonymous favorite import, audio-url, and audio stream with IP rate limits", async () => {
    jest.spyOn(providerStream, "pipeWebStreamToResponse").mockResolvedValue(undefined);
    const { controller, abuseProtection } = createController();
    const { res } = createResponse();

    await expect(
      controller.importFavorite(undefined, createRequest("203.0.113.10"), { url: "123456" }, {})
    ).resolves.toEqual({ items: [], total: 0 });

    await expect(
      controller.getAudioUrl("BV1xx411c7mD", {}, undefined, createRequest("203.0.113.10"))
    ).resolves.toEqual({ url: "https://cdn.bilivideo.com/a.m4s" });

    await controller.getAudioStream(
      "BV1xx411c7mD",
      {},
      undefined,
      undefined,
      createRequest("203.0.113.10"),
      res
    );

    expect(abuseProtection.enforce).toHaveBeenCalledWith(
      "bilibili:favorites:import",
      [{ name: "ip", value: "203.0.113.10" }],
      expect.any(Object)
    );
    expect(abuseProtection.enforce).toHaveBeenCalledWith(
      "bilibili:audio-url",
      [{ name: "ip", value: "203.0.113.10" }],
      expect.any(Object)
    );
    expect(abuseProtection.enforce).toHaveBeenCalledWith(
      "bilibili:audio",
      [{ name: "ip", value: "203.0.113.10" }],
      expect.any(Object)
    );
  });

  it("validates trackId bvid/cid and favorite pagination bounds", async () => {
    const { controller } = createController();

    await expect(
      controller.getTrack("../../etc/passwd", undefined, undefined, createRequest())
    ).rejects.toThrow(HttpException);

    await expect(
      controller.getTrack("BV1xx411c7mD:notanumber", undefined, undefined, createRequest())
    ).rejects.toThrow(HttpException);

    await expect(
      controller.importFavorite("valid-token", createRequest(), { url: "123456" }, { pageSize: "999" })
    ).rejects.toThrow(HttpException);
  });

  it("enforces IP rate limits without an anonymous user bucket on public routes", async () => {
    const { controller, abuseProtection } = createController();
    await controller.search({ keyword: "test" }, undefined, createRequest("203.0.113.99"));

    expect(abuseProtection.enforce).toHaveBeenCalledWith(
      "bilibili:search",
      [{ name: "ip", value: "203.0.113.99" }],
      expect.any(Object)
    );
  });

  it("omits wildcard CORS and sets nosniff on authenticated audio stream", async () => {
    jest.spyOn(providerStream, "pipeWebStreamToResponse").mockResolvedValue(undefined);
    const { controller } = createController();
    const { res, headers } = createResponse();

    await controller.getAudioStream(
      "BV1xx411c7mD",
      {},
      "valid-token",
      "bytes=0-100",
      createRequest(),
      res
    );

    expect(headers["access-control-allow-origin"]).toBeUndefined();
    expect(headers["x-content-type-options"]).toBe("nosniff");
    expect(headers["content-type"]).toBe("audio/mp4");
  });

  it("normalizes application/octet-stream to audio/mp4 and supports HEAD + If-Range/ETag passthrough", async () => {
    const pipeSpy = jest.spyOn(providerStream, "pipeWebStreamToResponse").mockResolvedValue(undefined);
    const { controller, service } = createController();
    (service.openAudioStream as jest.Mock).mockResolvedValueOnce({
      status: 200,
      headers: {
        "content-type": "application/octet-stream",
        "content-length": "4096",
        etag: '"abc123"',
        "last-modified": "Wed, 21 Oct 2025 07:28:00 GMT"
      },
      body: null
    });
    const { res, headers } = createResponse();

    await controller.headAudioStream(
      "BV1xx411c7mD",
      { quality: "high" },
      "valid-token",
      undefined,
      '"abc123"',
      createRequest(),
      res
    );

    expect(service.openAudioStream).toHaveBeenCalledWith(
      "BV1xx411c7mD",
      undefined,
      "high",
      undefined,
      { method: "HEAD", ifRange: '"abc123"' }
    );
    expect(headers["content-type"]).toBe("audio/mp4");
    expect(headers["content-length"]).toBe("4096");
    expect(headers.etag).toBe('"abc123"');
    expect(headers["last-modified"]).toBe("Wed, 21 Oct 2025 07:28:00 GMT");
    expect(res.end).toHaveBeenCalledTimes(1);
    expect(pipeSpy).not.toHaveBeenCalled();
  });

  it("accepts cache-busting retry query parameter r on audio stream requests", async () => {
    jest.spyOn(providerStream, "pipeWebStreamToResponse").mockResolvedValue(undefined);
    const { controller, service } = createController();
    const { res } = createResponse();

    await controller.getAudioStream(
      "BV197Yw65E4p:42354607695",
      { quality: "lossless", r: "1" },
      "valid-token",
      "bytes=0-1023",
      createRequest(),
      res
    );

    expect(service.openAudioStream).toHaveBeenCalledWith(
      "BV197Yw65E4p",
      42354607695,
      "lossless",
      "bytes=0-1023"
    );
  });

  it("tags upstream audio stream failures with BILIBILI_UNAVAILABLE and preserves 404s", async () => {
    const { controller, service } = createController();
    const { res } = createResponse();

    (service.openAudioStream as jest.Mock).mockRejectedValueOnce(new Error("CDN rejected with 403"));
    let capturedError: unknown;
    try {
      await controller.getAudioStream("BV1xx411c7mD", {}, "valid-token", undefined, createRequest(), res);
    } catch (error) {
      capturedError = error;
    }
    expect(capturedError).toBeInstanceOf(HttpException);
    expect((capturedError as HttpException).getStatus()).toBe(HttpStatus.BAD_GATEWAY);
    expect((capturedError as HttpException).getResponse()).toEqual(
      createApiErrorResponse(errorCodes.bilibiliUnavailable, "CDN rejected with 403")
    );

    const notFound = new NotFoundException(
      createApiErrorResponse(errorCodes.bilibiliTrackNotFound, "missing audio stream")
    );
    (service.openAudioStream as jest.Mock).mockRejectedValueOnce(notFound);
    await expect(
      controller.getAudioStream("BV1xx411c7mD", {}, "valid-token", undefined, createRequest(), res)
    ).rejects.toBe(notFound);
  });
});
