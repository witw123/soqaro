import { apiBaseUrl } from "./api-client";
import {
  errorCodes,
  type ApiErrorResponse,
  type PlaybackSnapshot,
  type QueueItem,
  type RoomType
} from "@soqaro/shared";

export class SoqaroApiError extends Error {
  constructor(
    message: string,
    public readonly code: ApiErrorResponse["code"] | null,
    public readonly details?: unknown
  ) {
    super(message);
  }
}

export type QueueMutationResponse = {
  queue: QueueItem[];
  playback: PlaybackSnapshot;
};

export type RadioAutopilotNextTrackMutationResponse = QueueMutationResponse & {
  insertedQueueItemId: string;
};

export type RoomActivitySummary = {
  roomId: string;
  roomName: string;
  joinCode: string;
  durationMs: number;
  lastJoinedAt: string;
  isActive: boolean;
  roomType: RoomType;
};

export type RoomInteractionStats = {
  sentLikes: number;
  sentApplause: number;
  receivedReactions: number;
};

export type AuthConfig = {
  enabled: boolean;
  siteKey: string;
};

export const playlistsChangedEventName = "soqaro-playlists-changed";
export const playlistsChangedStorageKey = "soqaro-playlists-version";

let playlistsChangeSequence = 0;

export function notifyPlaylistsChanged() {
  if (typeof window === "undefined") {
    return;
  }

  window.dispatchEvent(new Event(playlistsChangedEventName));
  try {
    window.localStorage.setItem(
      playlistsChangedStorageKey,
      `${Date.now()}-${++playlistsChangeSequence}`
    );
  } catch {
    // The same-tab event still keeps the current page in sync when storage is unavailable.
  }
}

export function extractApiErrorMessage(rawBody: string) {
  const trimmed = rawBody.trim();
  if (!trimmed) {
    return "";
  }

  try {
    const parsed = JSON.parse(trimmed) as { message?: unknown } | string;
    if (typeof parsed === "string") {
      return parsed;
    }

    if (Array.isArray(parsed.message)) {
      return parsed.message.join(", ");
    }

    if (typeof parsed.message === "string") {
      return parsed.message;
    }
  } catch {
    // Fall back to the raw response body when the backend returns plain text.
  }

  return trimmed;
}

export function extractApiError(rawBody: string): ApiErrorResponse | null {
  const trimmed = rawBody.trim();
  if (!trimmed) {
    return null;
  }

  try {
    const parsed = JSON.parse(trimmed) as Partial<ApiErrorResponse>;
    if (typeof parsed.code === "string" && typeof parsed.message === "string") {
      return {
        code: parsed.code as ApiErrorResponse["code"],
        message: parsed.message,
        details: parsed.details
      };
    }
  } catch {
    return null;
  }

  return null;
}

const DEFAULT_API_TIMEOUT_MS = 30_000;

export async function request<T>(
  path: string,
  init?: RequestInit,
  options?: { notifyAuthExpired?: boolean }
): Promise<T> {
  const timeoutCtrl = new AbortController();
  const timer = setTimeout(
    () => timeoutCtrl.abort(new Error(`API request timed out: ${path}`)),
    DEFAULT_API_TIMEOUT_MS
  );
  const abortHandler = () => timeoutCtrl.abort();
  init?.signal?.addEventListener("abort", abortHandler, { once: true });

  let response: Response;
  try {
    response = await fetch(`${apiBaseUrl}${path}`, {
      ...init,
      signal: timeoutCtrl.signal,
      headers: {
        "Content-Type": "application/json",
        ...(init?.headers ?? {})
      },
      credentials: "include",
      cache: "no-store"
    });
  } finally {
    clearTimeout(timer);
    init?.signal?.removeEventListener("abort", abortHandler);
  }

  if (!response.ok) {
    const rawErrorBody = await response.text();
    const apiError = extractApiError(rawErrorBody);
    const message = apiError?.message ?? extractApiErrorMessage(rawErrorBody);
    const shouldExpireSession =
      response.status === 401 &&
      apiError?.code === errorCodes.unauthorized &&
      options?.notifyAuthExpired !== false &&
      typeof window !== "undefined";
    if (shouldExpireSession) {
      window.dispatchEvent(
        new CustomEvent("soqaro-auth-expired", {
          detail: { message }
        })
      );
    }
    throw new SoqaroApiError(
      message || `Request failed: ${response.status}`,
      apiError?.code ?? null,
      apiError?.details
    );
  }

  if (response.status === 204) {
    return null as T;
  }

  const rawBody = await response.text();
  if (!rawBody.trim()) {
    return null as T;
  }

  const contentType = response.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    return JSON.parse(rawBody) as T;
  }

  return rawBody as T;
}

export async function requestBlob(path: string, init?: RequestInit) {
  const timeoutCtrl = new AbortController();
  const timer = setTimeout(
    () => timeoutCtrl.abort(new Error(`API request timed out: ${path}`)),
    60_000
  );
  const abortHandler = () => timeoutCtrl.abort();
  init?.signal?.addEventListener("abort", abortHandler, { once: true });

  let response: Response;
  try {
    response = await fetch(`${apiBaseUrl}${path}`, {
      ...init,
      signal: timeoutCtrl.signal,
      headers: {
        ...(init?.headers ?? {})
      },
      credentials: "include",
      cache: "no-store"
    });
  } finally {
    clearTimeout(timer);
    init?.signal?.removeEventListener("abort", abortHandler);
  }

  if (!response.ok) {
    const rawErrorBody = await response.text();
    const apiError = extractApiError(rawErrorBody);
    const message = apiError?.message ?? extractApiErrorMessage(rawErrorBody);
    if (
      response.status === 401 &&
      apiError?.code === errorCodes.unauthorized &&
      typeof window !== "undefined"
    ) {
      window.dispatchEvent(
        new CustomEvent("soqaro-auth-expired", {
          detail: { message }
        })
      );
    }
    throw new SoqaroApiError(
      message || `Request failed: ${response.status}`,
      apiError?.code ?? null,
      apiError?.details
    );
  }

  const contentType = response.headers.get("content-type") ?? "application/octet-stream";
  return {
    blob: await response.blob(),
    contentType
  };
}
