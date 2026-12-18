import crypto from "node:crypto";
import { Injectable, Logger } from "@nestjs/common";
import type {
  BilibiliSubtitleItem,
  BilibiliSubtitleMeta
} from "./bilibili-subtitle";
import { BilibiliWbiSigner, shouldRefreshWbi } from "./bilibili-wbi";
import { ConcurrencyGate } from "../provider-concurrency";
import { fetchProviderUrl } from "../provider-fetch";

export const BILIBILI_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36";
export const BILIBILI_REFERER = "https://www.bilibili.com/";

const BILIBILI_TV_APPKEY = "4409e200fedc5a43";
const BILIBILI_TV_APPSEC = "59b43e04ad6965f34319062b425580dd";
const BILIBILI_TV_UA = "Bilibili/7.20.0 (Android; 10)";
const AUDIO_PROBE_RANGE = "bytes=0-4095";
const AUDIO_PROBE_TIMEOUT_MS = 3_000;

/** Browser-playable Bilibili guest AAC track IDs ordered highest to lowest. */
export const BILIBILI_AAC_AUDIO_IDS = [30280, 30232, 30216] as const;

export type BilibiliRequestedQuality = "standard" | "high" | "exhigh" | "lossless" | "hires";

const BILIBILI_SUBTITLE_HOST_SUFFIXES = ["hdslb.com", "bilibili.com", "biliapi.net"] as const;
const BILIBILI_AUDIO_HOST_SUFFIXES = [
  "bilivideo.com",
  "bilivideo.cn",
  "hdslb.com",
  "akamaized.net",
  "biliapi.net",
  "acgvideo.com",
  "szbdyd.com",
  "mountaintoys.cn"
] as const;

function matchesAllowedSuffix(hostname: string, suffixes: readonly string[]): boolean {
  const normalized = hostname.trim().toLowerCase();
  return suffixes.some((suffix) => normalized === suffix || normalized.endsWith(`.${suffix}`));
}

export function isAllowedBilibiliSubtitleHost(hostname: string): boolean {
  return matchesAllowedSuffix(hostname, BILIBILI_SUBTITLE_HOST_SUFFIXES);
}

export function isAllowedBilibiliAudioHost(hostname: string): boolean {
  return matchesAllowedSuffix(hostname, BILIBILI_AUDIO_HOST_SUFFIXES);
}

export function normalizeBilibiliHttpsUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (trimmed.startsWith("//")) {
    return `https:${trimmed}`;
  }
  return trimmed.replace(/^http:\/\//i, "https://");
}

/**
 * Checks whether the leading bytes look like an ISO BMFF / MP4 container (`ftyp` box at offset 4..8).
 * Prevents feeding legacy FLV durl streams that `<audio>` cannot decode.
 */
export function looksLikeMp4Container(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 8) return false;
  return (
    bytes[4] === 0x66 && // f
    bytes[5] === 0x74 && // t
    bytes[6] === 0x79 && // y
    bytes[7] === 0x70 // p
  );
}

export function extractBilibiliAudioTier(quality?: BilibiliRequestedQuality): "192k" | "132k" | "64k" {
  if (quality === "standard") return "64k";
  if (quality === "high") return "132k";
  return "192k";
}

/**
 * Maps requested audio quality to Bilibili AAC stream ID priority order (matching bili-music).
 */
export function getBilibiliAacCandidateIds(quality?: BilibiliRequestedQuality): readonly number[] {
  switch (extractBilibiliAudioTier(quality)) {
    case "64k":
      return [30216, 30232, 30280];
    case "132k":
      return [30232, 30216, 30280];
    case "192k":
    default:
      return [30280, 30232, 30216];
  }
}

function extractUrlHost(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "<invalid-host>";
  }
}

function extractResponseHeaders(res: Response): Record<string, string> {
  const responseHeaders: Record<string, string> = {};
  for (const [key, value] of res.headers.entries()) {
    responseHeaders[key.toLowerCase()] = value;
  }
  return responseHeaders;
}

// 仅约束“建连 + 响应头”阶段：响应头到达后即解除，
// 保证代理流式转发（Range 透传）不会被计时器中断。
const UPSTREAM_HEADER_TIMEOUT_MS = 6000;

const upstreamGate = new ConcurrencyGate(
  Number(process.env.BILIBILI_MAX_CONCURRENCY ?? 16),
  "Bilibili"
);

async function fetchUpstream(
  url: string,
  init: RequestInit = {},
  headerTimeoutMs = UPSTREAM_HEADER_TIMEOUT_MS
): Promise<Response> {
  return upstreamGate.run(async () => {
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(new Error(`Bilibili upstream header timeout (${headerTimeoutMs}ms)`)),
      headerTimeoutMs
    );
    try {
      return await fetch(url, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  });
}

export type BilibiliViewData = {
  bvid: string;
  aid: number;
  title: string;
  pic: string;
  desc: string;
  duration: number;
  owner: {
    mid: number;
    name: string;
    face: string;
  };
  pages: Array<{
    cid: number;
    page: number;
    part: string;
    duration: number;
  }>;
  v_voucher?: string;
};

export type BilibiliDashAudioStream = {
  id: number;
  baseUrl?: string;
  base_url?: string;
  backupUrl?: string[];
  backup_url?: string[];
  bandwidth: number;
  codecs?: string;
  mimeType?: string;
  mime_type?: string;
};

export type BilibiliDurlStream = {
  order: number;
  length: number;
  size: number;
  url: string;
  backup_url?: string[];
  backupUrl?: string[];
};

export type BilibiliPlayUrlData = {
  v_voucher?: string;
  dash?: {
    audio?: BilibiliDashAudioStream[];
  };
  durl?: BilibiliDurlStream[];
};

export type BilibiliSearchItem = {
  id: number;
  type: string;
  author: string;
  mid: number;
  typeid: string;
  typename: string;
  arcurl: string;
  aid: number;
  bvid: string;
  title: string;
  description: string;
  pic: string;
  play: number;
  video_review: number;
  favorites: number;
  tag: string;
  review: number;
  pubdate: number;
  senddate: number;
  duration: string;
  badgepay: boolean;
  hit_columns?: string[];
  view_type?: string;
  is_pay?: number;
  is_union_video?: number;
  like?: number;
  upic?: string;
  corner?: string;
  cover?: string;
  desc?: string;
  url?: string;
  danmaku?: number;
};

export type BilibiliFavoriteItem = {
  id: number;
  type: number;
  title: string;
  cover: string;
  intro: string;
  page: number;
  duration: number;
  upper: {
    mid: number;
    name: string;
    face: string;
  };
  attr: number;
  cnt_info: {
    collect: number;
    play: number;
    danmaku: number;
  };
  link: string;
  bvid: string;
};

export type BilibiliRankingItem = {
  aid: string;
  bvid: string;
  title: string;
  pic: string;
  desc: string;
  duration: number;
  owner: {
    mid: number;
    name: string;
    face: string;
  };
};

export function extractDashStreamUrls(stream: BilibiliDashAudioStream): string[] {
  const baseUrl = stream.baseUrl ?? stream.base_url;
  const backups = [
    ...(Array.isArray(stream.backupUrl) ? stream.backupUrl : []),
    ...(Array.isArray(stream.backup_url) ? stream.backup_url : [])
  ];
  return sortBilibiliAudioUrls(baseUrl, backups).map(normalizeBilibiliHttpsUrl);
}

export function extractDurlStreamUrls(durl: BilibiliDurlStream): string[] {
  const backups = [
    ...(Array.isArray(durl.backupUrl) ? durl.backupUrl : []),
    ...(Array.isArray(durl.backup_url) ? durl.backup_url : [])
  ];
  return sortBilibiliAudioUrls(durl.url, backups).map(normalizeBilibiliHttpsUrl);
}

/**
 * CDN 节点优先级评分：
 * 官方骨干 CDN (如 upos-*.bilivideo.com, *.hdslb.com, akamaized.net) -> +10
 * 区域节点 (cn-*.bilivideo.com) -> +5
 * 边缘 P2P MCDN (如 mcdn., szbdyd.com, mountaintoys.cn) -> -10 (存活短、易 404/403)
 */
export function scoreBilibiliCdnUrl(url: string): number {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    if (
      host.includes("mcdn") ||
      host.includes("szbdyd.com") ||
      host.includes("mountaintoys.cn") ||
      host.includes("ws.hw.biliapi.net")
    ) {
      return -10;
    }
    if (host.startsWith("cn-") && (host.endsWith("bilivideo.com") || host.endsWith("bilivideo.cn"))) {
      return 5;
    }
    if (
      host.endsWith("bilivideo.com") ||
      host.endsWith("bilivideo.cn") ||
      host.endsWith("hdslb.com") ||
      host.includes("akamaized.net")
    ) {
      return 10;
    }
  } catch {
    return 0;
  }
  return 0;
}

export function sortBilibiliAudioUrls(baseUrl?: string, backupUrls: string[] = []): string[] {
  const allUrls: string[] = [];
  if (baseUrl?.trim()) allUrls.push(baseUrl.trim());
  if (Array.isArray(backupUrls)) {
    for (const item of backupUrls) {
      if (typeof item === "string" && item.trim()) {
        allUrls.push(item.trim());
      }
    }
  }

  // Deduplicate while preserving order within same score tier
  const uniqueUrls = Array.from(new Set(allUrls));

  // Stable sort by CDN score descending (mirrors before cn- before mcdn)
  return uniqueUrls.sort((a, b) => scoreBilibiliCdnUrl(b) - scoreBilibiliCdnUrl(a));
}

function readSetCookieHeaders(response: Response): string[] {
  const headersWithGetSetCookie = response.headers as unknown as {
    getSetCookie?: () => string[];
  };
  if (typeof headersWithGetSetCookie.getSetCookie === "function") {
    return headersWithGetSetCookie.getSetCookie();
  }
  const single = response.headers.get("set-cookie");
  return single ? [single] : [];
}

@Injectable()
export class BilibiliApiClient {
  private readonly logger = new Logger(BilibiliApiClient.name);

  private cachedCookies: string | null = null;
  private cookiesExpiresAt = 0;
  private readonly videoViewCache = new Map<string, { data: BilibiliViewData; expiresAt: number }>();

  invalidateGuestCookies(): void {
    this.cachedCookies = null;
    this.cookiesExpiresAt = 0;
  }

  /**
   * 免登录获取完整访客 Cookie（b_nut, buvid3, buvid4），参考 bili-music 的两步发行策略：
   * 1. 请求主页获取 Set-Cookie (buvid3 / buvid4 / b_nut)；
   * 2. 若缺 buvid3 或 buvid4，携带已有 Cookie 调用 SPI 补齐。
   */
  async getGuestCookies(forceRefresh = false): Promise<string> {
    const now = Date.now();
    if (!forceRefresh && this.cachedCookies && now < this.cookiesExpiresAt) {
      return this.cachedCookies;
    }

    try {
      const cookieMap = new Map<string, string>();
      try {
        const homeRes = await fetchUpstream("https://www.bilibili.com/", {
          headers: {
            "User-Agent": BILIBILI_UA,
            Referer: BILIBILI_REFERER,
            "Accept-Encoding": "identity"
          }
        });
        for (const raw of readSetCookieHeaders(homeRes)) {
          const first = raw.split(";")[0]?.trim();
          if (!first) continue;
          const eq = first.indexOf("=");
          if (eq <= 0) continue;
          const key = first.slice(0, eq).trim();
          const val = first.slice(eq + 1).trim();
          if (key && val) {
            cookieMap.set(key, val);
          }
        }
        await homeRes.body?.cancel().catch(() => {});
      } catch (err) {
        this.logger.warn(`Failed to fetch Bilibili homepage cookie: ${err instanceof Error ? err.message : String(err)}`);
      }

      if (!cookieMap.has("buvid3") || !cookieMap.has("buvid4")) {
        const spiHeaders: Record<string, string> = {
          "User-Agent": BILIBILI_UA,
          Referer: BILIBILI_REFERER,
          "Accept-Encoding": "identity"
        };
        if (cookieMap.size > 0) {
          spiHeaders.Cookie = Array.from(cookieMap.entries())
            .map(([k, v]) => `${k}=${v}`)
            .join("; ");
        }
        const spiRes = await fetchUpstream("https://api.bilibili.com/x/frontend/finger/spi", {
          headers: spiHeaders
        });
        if (spiRes.ok) {
          const spiJson = (await spiRes.json()) as {
            code: number;
            data?: { b_3?: string; b_4?: string };
          };
          if (spiJson.code === 0 && spiJson.data?.b_3) {
            if (!cookieMap.has("buvid3")) {
              cookieMap.set("buvid3", encodeURIComponent(spiJson.data.b_3));
            }
            if (!cookieMap.has("buvid4")) {
              cookieMap.set("buvid4", encodeURIComponent(spiJson.data.b_4 ?? spiJson.data.b_3));
            }
          }
        } else {
          await spiRes.body?.cancel().catch(() => {});
        }
      }

      const hasRealBuvid = cookieMap.has("buvid3") || cookieMap.has("buvid4");
      if (!hasRealBuvid) {
        // Avoid caching a buvid-less cookie string, which triggers Bilibili 412 WAF.
        this.invalidateGuestCookies();
        return "buvid3=auto; buvid4=auto; CURRENT_FNVAL=4048;";
      }

      cookieMap.set("CURRENT_FNVAL", "4048");
      const combined = Array.from(cookieMap.entries())
        .map(([k, v]) => `${k}=${v}`)
        .join("; ");

      this.cachedCookies = combined;
      this.cookiesExpiresAt = now + 6 * 3600 * 1000;
      return this.cachedCookies;
    } catch (err) {
      this.logger.warn(`Failed to fetch guest SPI cookie: ${err instanceof Error ? err.message : String(err)}`);
    }

    this.invalidateGuestCookies();
    return "buvid3=auto; buvid4=auto; CURRENT_FNVAL=4048;";
  }

  private async fetchWebApiJson<T>(
    url: string,
    label: string
  ): Promise<{ code: number; message?: string; data?: T }> {
    let cookie = await this.getGuestCookies();

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const res = await fetchUpstream(url, {
        headers: {
          "User-Agent": BILIBILI_UA,
          Referer: BILIBILI_REFERER,
          "Accept-Encoding": "identity",
          Cookie: cookie
        }
      });

      if (!res.ok) {
        const shouldRetry = attempt === 0 && (res.status === 412 || res.status === 403);
        await res.body?.cancel().catch(() => {});
        if (shouldRetry) {
          this.invalidateGuestCookies();
          cookie = await this.getGuestCookies(true);
          continue;
        }
        throw new Error(`Bilibili ${label} API error: HTTP ${res.status}`);
      }

      const json = (await res.json()) as { code: number; message?: string; data?: T };
      if (attempt === 0 && (json.code === -412 || json.code === -352 || json.code === -403)) {
        this.invalidateGuestCookies();
        cookie = await this.getGuestCookies(true);
        continue;
      }

      return json;
    }

    throw new Error(`Bilibili ${label} API error: WAF blocked`);
  }

  async getVideoView(bvid: string): Promise<BilibiliViewData> {
    const now = Date.now();
    const cached = this.videoViewCache.get(bvid);
    if (cached && cached.expiresAt > now) {
      return cached.data;
    }

    // Prefer WBI-signed /x/web-interface/wbi/view (matching bili-music), falling back to plain view.
    let data: BilibiliViewData | null = null;
    try {
      const cookie = await this.getGuestCookies();
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const signed = await BilibiliWbiSigner.sign({ bvid }, cookie, attempt > 0);
        const wbiUrl = `https://api.bilibili.com/x/web-interface/wbi/view?${signed}`;
        const res = await fetchUpstream(wbiUrl, {
          headers: {
            "User-Agent": BILIBILI_UA,
            Referer: BILIBILI_REFERER,
            "Accept-Encoding": "identity",
            Cookie: cookie
          }
        });
        if (!res.ok) {
          await res.body?.cancel().catch(() => {});
          break;
        }
        const json = (await res.json()) as { code: number; message?: string; data?: BilibiliViewData };
        const hasVVoucher = Boolean(json.data?.v_voucher);
        if (attempt === 0 && shouldRefreshWbi(json.code, json.message ?? "", hasVVoucher)) {
          BilibiliWbiSigner.invalidateCache();
          continue;
        }
        if (json.code === 0 && json.data && !hasVVoucher) {
          data = json.data;
        }
        break;
      }
    } catch {
      data = null;
    }

    if (!data) {
      const url = `https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`;
      const json = await this.fetchWebApiJson<BilibiliViewData>(url, "view");
      if (json.code !== 0 || !json.data) {
        throw new Error(`Bilibili video not found: ${json.message || "Unknown error"}`);
      }
      data = json.data;
    }

    // 缓存 5 分钟
    this.videoViewCache.set(bvid, { data, expiresAt: now + 5 * 60 * 1000 });
    if (this.videoViewCache.size > 200) {
      for (const [key, item] of this.videoViewCache.entries()) {
        if (item.expiresAt <= now) this.videoViewCache.delete(key);
      }
    }

    return data;
  }

  private async requestWbiPlayUrl(
    bvid: string,
    cid: number,
    cookie: string,
    forceRefreshWbi = false
  ): Promise<{ data?: BilibiliPlayUrlData; wafBlocked: boolean; wbiNeedsRefresh: boolean }> {
    const signedQuery = await BilibiliWbiSigner.sign(
      {
        bvid,
        cid,
        qn: 0,
        fnval: 4048,
        fnver: 0
      },
      cookie,
      forceRefreshWbi
    );
    const url = `https://api.bilibili.com/x/player/wbi/playurl?${signedQuery}`;
    const res = await fetchUpstream(url, {
      headers: {
        "User-Agent": BILIBILI_UA,
        Referer: `https://www.bilibili.com/video/${bvid}`,
        Origin: "https://www.bilibili.com",
        "Accept-Encoding": "identity",
        Cookie: cookie
      }
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      this.logger.warn(`Bilibili WBI playurl HTTP ${res.status}, trying fallback.`);
      return { wafBlocked: res.status === 412 || res.status === 403, wbiNeedsRefresh: false };
    }
    const json = (await res.json()) as { code: number; message?: string; data?: BilibiliPlayUrlData };
    const hasVVoucher = Boolean(json.data?.v_voucher);
    if (shouldRefreshWbi(json.code, json.message ?? "", hasVVoucher)) {
      this.logger.warn(
        `Bilibili WBI playurl requested key refresh (code ${json.code}, v_voucher=${hasVVoucher}).`
      );
      return { wafBlocked: false, wbiNeedsRefresh: true };
    }
    if (json.code === 0 && json.data) {
      return { data: json.data, wafBlocked: false, wbiNeedsRefresh: false };
    }
    this.logger.warn(`Bilibili WBI playurl returned code ${json.code} (${json.message ?? ""}), trying fallback.`);
    return {
      wafBlocked: json.code === -412 || json.code === -352 || json.code === -403,
      wbiNeedsRefresh: false
    };
  }

  /**
   * 获取视频播放流：三级容灾架构（结合 bili-music 的 WBI/v_voucher 刷新策略）
   * 1. Web WBI playurl（遇 v_voucher / WBI 签名失效刷新 WBI 重试；遇 412/-412/-352 刷新访客 Cookie + WBI 重试）；
   * 2. Web 普通 playurl；
   * 3. TV 端 UGC playurl 兜底。
   */
  async getPlayUrl(bvid: string, cid: number, aid?: number): Promise<BilibiliPlayUrlData> {
    let cookie = await this.getGuestCookies();

    // 1. 尝试 Web WBI 接口
    try {
      const firstAttempt = await this.requestWbiPlayUrl(bvid, cid, cookie, false);
      if (firstAttempt.data) {
        return firstAttempt.data;
      }
      if (firstAttempt.wbiNeedsRefresh) {
        BilibiliWbiSigner.invalidateCache();
        const retryAttempt = await this.requestWbiPlayUrl(bvid, cid, cookie, true);
        if (retryAttempt.data) {
          return retryAttempt.data;
        }
      } else if (firstAttempt.wafBlocked) {
        this.invalidateGuestCookies();
        BilibiliWbiSigner.invalidateCache();
        cookie = await this.getGuestCookies(true);
        const retryAttempt = await this.requestWbiPlayUrl(bvid, cid, cookie, true);
        if (retryAttempt.data) {
          return retryAttempt.data;
        }
      }
    } catch (err) {
      this.logger.warn(`Bilibili WBI playurl error: ${err instanceof Error ? err.message : String(err)}, trying fallback.`);
    }

    // 2. 尝试普通 Web playurl 接口
    try {
      const plainUrl = `https://api.bilibili.com/x/player/playurl?bvid=${encodeURIComponent(bvid)}&cid=${cid}&qn=0&fnval=4048&fnver=0`;
      const res = await fetchUpstream(plainUrl, {
        headers: {
          "User-Agent": BILIBILI_UA,
          Referer: `https://www.bilibili.com/video/${bvid}`,
          Origin: "https://www.bilibili.com",
          "Accept-Encoding": "identity",
          Cookie: cookie
        }
      });
      if (res.ok) {
        const json = (await res.json()) as { code: number; message: string; data?: BilibiliPlayUrlData };
        if (json.code === 0 && json.data && !json.data.v_voucher) {
          return json.data;
        }
      } else {
        await res.body?.cancel().catch(() => {});
      }
    } catch (err) {
      this.logger.warn(`Bilibili plain playurl fallback failed: ${err instanceof Error ? err.message : String(err)}`);
    }

    // 3. 终极兜底：TV 端 UGC playurl 接口
    try {
      let targetAid = aid;
      if (!targetAid) {
        const view = await this.getVideoView(bvid);
        targetAid = Number(view.aid);
      }
      if (targetAid) {
        const tvData = await this.getTvPlayUrl(targetAid, cid);
        if (tvData) {
          return tvData;
        }
      }
    } catch (err) {
      this.logger.warn(`Bilibili TV playurl fallback failed: ${err instanceof Error ? err.message : String(err)}`);
    }

    throw new Error(`未能获取 B 站视频播放流: ${bvid} (cid: ${cid})`);
  }

  async getTvPlayUrl(aid: number, cid: number): Promise<BilibiliPlayUrlData | null> {
    const params: Record<string, string | number> = {
      appkey: BILIBILI_TV_APPKEY,
      avid: aid,
      cid,
      fnval: 16,
      fnver: 0,
      fourk: 1,
      otype: "json",
      platform: "android",
      qn: 64,
      ts: Math.floor(Date.now() / 1000)
    };
    const sortedKeys = Object.keys(params).sort();
    const queryStr = sortedKeys.map((k) => `${k}=${encodeURIComponent(params[k]!)}`).join("&");
    const sign = crypto.createHash("md5").update(queryStr + BILIBILI_TV_APPSEC).digest("hex");
    const tvUrl = `https://api.bilibili.com/x/tv/ugc/playurl?${queryStr}&sign=${sign}`;

    const res = await fetchUpstream(tvUrl, {
      headers: {
        "User-Agent": BILIBILI_TV_UA,
        "Accept-Encoding": "identity"
      }
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return null;
    }
    const json = (await res.json()) as {
      code: number;
      message: string;
      durl?: Array<{ url: string; size: number; length: number; backup_url?: string[] }>;
    };
    if (json.code === 0 && json.durl && json.durl.length > 0) {
      return {
        dash: undefined,
        durl: json.durl.map((d, i) => ({
          order: i + 1,
          length: d.length,
          size: d.size,
          url: normalizeBilibiliHttpsUrl(d.url),
          backup_url: d.backup_url?.map(normalizeBilibiliHttpsUrl)
        }))
      };
    }
    return null;
  }

  /**
   * 实测探测候选音频流 URL（Range: bytes=0-4095），参考 bili-music 的 probe 策略：
   * - 验证 HTTP 200/206 且返回非空字节；
   * - 跳过同主机已失败的候选（FailedProbeHosts 去重）；
   * - 当 requireMp4Ftyp=true（durl 兜底）时校验 MP4 `ftyp` 签名，过滤浏览器无法播放的 FLV。
   * 返回按“首个探测通过的 URL 置顶”重排后的候选列表，若全部失败则返回 null。
   */
  async probeAudioCandidates(
    candidateUrls: string[],
    options?: { requireMp4Ftyp?: boolean }
  ): Promise<string[] | null> {
    const failedHosts = new Set<string>();
    for (let i = 0; i < candidateUrls.length; i += 1) {
      const candidate = normalizeBilibiliHttpsUrl(candidateUrls[i]!);
      const host = extractUrlHost(candidate);
      if (failedHosts.has(host)) {
        continue;
      }
      const ok = await this.probeSingleAudioUrl(candidate, options?.requireMp4Ftyp === true);
      if (ok) {
        const remaining = candidateUrls.filter((_, idx) => idx !== i);
        return [candidate, ...remaining];
      }
      failedHosts.add(host);
    }
    return null;
  }

  private async probeSingleAudioUrl(url: string, requireMp4Ftyp: boolean): Promise<boolean> {
    const headers: Record<string, string> = {
      "User-Agent": BILIBILI_UA,
      Referer: BILIBILI_REFERER,
      "Accept-Encoding": "identity",
      Range: AUDIO_PROBE_RANGE
    };

    try {
      const res = await this.fetchAudioCandidate(url, headers, "GET", AUDIO_PROBE_TIMEOUT_MS);
      if (res.status !== 200 && res.status !== 206) {
        await res.body?.cancel().catch(() => {});
        return false;
      }
      const chunk = await this.readProbeHead(res.body);
      if (chunk.byteLength === 0) {
        return false;
      }
      if (requireMp4Ftyp && !looksLikeMp4Container(chunk)) {
        return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  private async readProbeHead(body: ReadableStream<Uint8Array> | null): Promise<Uint8Array> {
    if (!body) return new Uint8Array(0);
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (total < 16) {
        const { done, value } = await reader.read();
        if (done || !value) break;
        chunks.push(value);
        total += value.byteLength;
      }
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
    if (chunks.length === 0) return new Uint8Array(0);
    if (chunks.length === 1) return chunks[0]!;
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const part of chunks) {
      merged.set(part, offset);
      offset += part.byteLength;
    }
    return merged;
  }

  async getVideoSubtitles(bvid: string, cid: number): Promise<BilibiliSubtitleMeta[]> {
    const cookie = await this.getGuestCookies();
    const url = `https://api.bilibili.com/x/player/v2?bvid=${encodeURIComponent(bvid)}&cid=${cid}`;
    try {
      const res = await fetchUpstream(url, {
        headers: {
          "User-Agent": BILIBILI_UA,
          Referer: BILIBILI_REFERER,
          "Accept-Encoding": "identity",
          Cookie: cookie
        }
      });
      if (!res.ok) return [];
      const json = (await res.json()) as {
        code: number;
        data?: {
          subtitle?: {
            subtitles?: BilibiliSubtitleMeta[];
          };
        };
      };
      if (json.code === 0 && json.data?.subtitle?.subtitles) {
        return json.data.subtitle.subtitles;
      }
    } catch (err) {
      this.logger.warn(`Failed to fetch subtitles for ${bvid}:${cid} - ${err instanceof Error ? err.message : String(err)}`);
    }
    return [];
  }

  async fetchSubtitleContent(subtitleUrl: string): Promise<BilibiliSubtitleItem[]> {
    const targetUrl = normalizeBilibiliHttpsUrl(subtitleUrl);
    try {
      const res = await upstreamGate.run(() =>
        fetchProviderUrl(
          new URL(targetUrl),
          {
            headers: {
              "User-Agent": BILIBILI_UA,
              Referer: BILIBILI_REFERER
            }
          },
          UPSTREAM_HEADER_TIMEOUT_MS,
          isAllowedBilibiliSubtitleHost,
          { maxRedirects: 2, allowSyntheticDns: true }
        )
      );
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        return [];
      }
      const json = (await res.json()) as { body?: BilibiliSubtitleItem[] };
      return json.body ?? [];
    } catch (err) {
      this.logger.warn(`Failed to download subtitle content from ${targetUrl}: ${err instanceof Error ? err.message : String(err)}`);
      return [];
    }
  }

  async searchVideo(
    keyword: string,
    page = 1,
    pageSize = 20,
    tid?: number
  ): Promise<{ items: BilibiliSearchItem[]; total: number }> {
    const cleanKeyword = keyword.trim();
    let url = `https://api.bilibili.com/x/web-interface/search/type?search_type=video&keyword=${encodeURIComponent(cleanKeyword)}&page=${page}&page_size=${pageSize}`;
    if (typeof tid === "number" && tid > 0) {
      url += `&tids=${tid}`;
    }
    const json = await this.fetchWebApiJson<{
      result?: BilibiliSearchItem[];
      numResults?: number;
    }>(url, "search");
    if (json.code !== 0) {
      throw new Error(`Bilibili search API error: ${json.message || json.code}`);
    }
    return {
      items: json.data?.result ?? [],
      total: json.data?.numResults ?? 0
    };
  }

  async getFavoriteResources(
    mediaId: string,
    page = 1,
    pageSize = 20
  ): Promise<{ items: BilibiliFavoriteItem[]; hasMore: boolean; total: number; title?: string }> {
    const cleanId = mediaId.replace(/^ml/i, "").trim();
    const url = `https://api.bilibili.com/x/v3/fav/resource/list?media_id=${encodeURIComponent(cleanId)}&pn=${page}&ps=${pageSize}&platform=web&order=mtime&type=0`;

    const json = await this.fetchWebApiJson<{
      info?: { title?: string; media_count?: number };
      medias?: BilibiliFavoriteItem[];
      has_more?: boolean;
    }>(url, "favorite");

    if (json.code !== 0 || !json.data) {
      throw new Error(`获取 B 站收藏夹失败: ${json.message || "未知错误"}`);
    }

    return {
      items: json.data.medias ?? [],
      hasMore: Boolean(json.data.has_more),
      total: json.data.info?.media_count ?? (json.data.medias ?? []).length,
      title: json.data.info?.title
    };
  }

  async getMusicRanking(subType = "3"): Promise<BilibiliRankingItem[]> {
    const url = `https://api.bilibili.com/x/web-interface/ranking/v2?rid=${encodeURIComponent(subType)}&type=all`;
    const json = await this.fetchWebApiJson<{
      list?: BilibiliRankingItem[];
    }>(url, "ranking");

    if (json.code !== 0) {
      throw new Error(`Bilibili ranking API error: ${json.message || json.code}`);
    }

    return json.data?.list ?? [];
  }

  /**
   * 支持多 CDN URL 顺序尝试容灾、失败主机去重、GET/HEAD + Range/If-Range 透传，
   * 并在 403/节点受限时自动适配 TV 端请求头。
   */
  async fetchAudioStream(
    audioUrls: string | string[],
    range?: string,
    options?: { method?: "GET" | "HEAD"; ifRange?: string }
  ): Promise<{
    status: number;
    headers: Record<string, string>;
    body: ReadableStream<Uint8Array> | null;
  }> {
    const urls = Array.isArray(audioUrls) ? audioUrls : [audioUrls];
    if (urls.length === 0) {
      throw new Error("No audio URLs provided to fetchAudioStream");
    }

    const method = options?.method === "HEAD" ? "HEAD" : "GET";
    const defaultHeaders: Record<string, string> = {
      "User-Agent": BILIBILI_UA,
      Referer: BILIBILI_REFERER,
      "Accept-Encoding": "identity"
    };
    if (range) {
      defaultHeaders.Range = range;
    }
    if (options?.ifRange) {
      defaultHeaders["If-Range"] = options.ifRange;
    }

    const tvHeaders: Record<string, string> = {
      "User-Agent": BILIBILI_TV_UA,
      "Accept-Encoding": "identity"
    };
    if (range) {
      tvHeaders.Range = range;
    }
    if (options?.ifRange) {
      tvHeaders["If-Range"] = options.ifRange;
    }

    let lastError: unknown = null;
    let lastStatus: number | null = null;
    const failedHosts = new Set<string>();

    for (let i = 0; i < urls.length; i++) {
      const url = normalizeBilibiliHttpsUrl(urls[i]!);
      const host = extractUrlHost(url);
      if (failedHosts.has(host)) {
        continue;
      }

      try {
        const res = await this.fetchAudioCandidate(url, defaultHeaders, method);
        if (res.status === 200 || res.status === 206) {
          return {
            status: res.status,
            headers: extractResponseHeaders(res),
            body: method === "HEAD" ? null : res.body
          };
        }

        const firstStatus = res.status;
        await res.body?.cancel().catch(() => {});
        lastStatus = firstStatus;

        // 若返回 403，尝试 TV 端请求头（TV 流针对空 Referer + TV UA 开放）
        if (firstStatus === 403) {
          const tvRes = await this.fetchAudioCandidate(url, tvHeaders, method);
          if (tvRes.status === 200 || tvRes.status === 206) {
            return {
              status: tvRes.status,
              headers: extractResponseHeaders(tvRes),
              body: method === "HEAD" ? null : tvRes.body
            };
          }
          lastStatus = tvRes.status;
          await tvRes.body?.cancel().catch(() => {});
        }

        failedHosts.add(host);
        this.logger.warn(`Bilibili audio stream URL [${i + 1}/${urls.length}] returned HTTP ${firstStatus}, trying next fallback CDN.`);
      } catch (err) {
        try {
          const tvRes = await this.fetchAudioCandidate(url, tvHeaders, method);
          if (tvRes.status === 200 || tvRes.status === 206) {
            return {
              status: tvRes.status,
              headers: extractResponseHeaders(tvRes),
              body: method === "HEAD" ? null : tvRes.body
            };
          }
          lastStatus = tvRes.status;
          await tvRes.body?.cancel().catch(() => {});
        } catch {
          // ignore
        }
        failedHosts.add(host);
        this.logger.warn(`Bilibili audio stream URL [${i + 1}/${urls.length}] failed: ${err instanceof Error ? err.message : String(err)}, trying next CDN.`);
        lastError = err;
      }
    }

    if (lastStatus !== null) {
      throw new Error(`All Bilibili audio stream CDNs returned non-200/206 status (last HTTP ${lastStatus})`);
    }

    throw lastError || new Error("Failed to connect to all Bilibili audio stream CDNs");
  }

  private async fetchAudioCandidate(
    url: string,
    headers: Record<string, string>,
    method: "GET" | "HEAD" = "GET",
    timeoutMs = UPSTREAM_HEADER_TIMEOUT_MS
  ): Promise<Response> {
    return upstreamGate.run(() =>
      fetchProviderUrl(
        new URL(url),
        { method, headers },
        timeoutMs,
        isAllowedBilibiliAudioHost,
        { maxRedirects: 3, allowNonStandardPorts: true, allowSyntheticDns: true }
      )
    );
  }
}
