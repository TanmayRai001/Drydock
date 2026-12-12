import { scrub } from "./errors";

/**
 * A minimal GitHub REST client built on the global fetch.
 *
 * Safety properties:
 * - The base URL is hard-coded. Every request goes to https://api.github.com and nowhere else:
 *   paths are checked, the final URL's origin is checked, and redirects are never followed
 *   automatically (`redirect: "manual"`). A GET redirect is followed only when its Location is
 *   on the same origin (GitHub answers renamed repositories with such a redirect).
 * - The token only ever appears in the Authorization header. Error messages taken from GitHub
 *   are scrubbed of it before they are stored on an error object.
 * - Each call has its own timeout, and every call also honours the caller's overall signal.
 */

export const GITHUB_API = "https://api.github.com";
export const GITHUB_API_VERSION = "2022-11-28";

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export interface GitHubClientOptions {
  /** Defaults to the global fetch, looked up at call time. */
  fetch?: FetchLike;
  /** Overall deadline / cancellation for every call made by this client. */
  signal?: AbortSignal;
  callTimeoutMs?: number;
}

export interface GitHubResult<T> {
  status: number;
  data: T;
  headers: Headers;
}

/** A non-2xx answer from GitHub, a redirect we refused, a timeout or a network failure. */
export class GitHubHttpError extends Error {
  /** HTTP status, or 0 for network failures and timeouts. */
  readonly status: number;
  /** GitHub's own message, scrubbed of the token. May be empty. */
  readonly githubMessage: string;
  readonly rateLimited: boolean;
  readonly retryAfter?: number;
  readonly timedOut: boolean;

  constructor(init: { status: number; githubMessage?: string; rateLimited?: boolean; retryAfter?: number; timedOut?: boolean; detail: string }) {
    super(init.detail);
    this.name = "GitHubHttpError";
    this.status = init.status;
    this.githubMessage = init.githubMessage ?? "";
    this.rateLimited = init.rateLimited ?? false;
    this.timedOut = init.timedOut ?? false;
    if (init.retryAfter) this.retryAfter = init.retryAfter;
  }
}

// Only plain REST paths: no scheme, no host, no "..", no "//", no fragments.
const PATH_RE = /^\/[A-Za-z0-9._~%\-\/]*(\?[A-Za-z0-9._~%\-=&]*)?$/;
const MAX_REDIRECTS = 3;

export class GitHubClient {
  readonly #token: string;
  readonly #fetch?: FetchLike;
  readonly #signal?: AbortSignal;
  readonly #callTimeoutMs: number;

  constructor(token: string, options: GitHubClientOptions = {}) {
    this.#token = token;
    this.#fetch = options.fetch;
    this.#signal = options.signal;
    this.#callTimeoutMs = options.callTimeoutMs ?? 15_000;
  }

  /** Never reveal the token through util.inspect / console.log of the client. */
  toJSON() {
    return { baseUrl: GITHUB_API };
  }
  [Symbol.for("nodejs.util.inspect.custom")]() {
    return "GitHubClient { baseUrl: 'https://api.github.com' }";
  }

  get<T>(path: string, opts?: { signal?: AbortSignal }) {
    return this.request<T>("GET", path, undefined, opts);
  }
  post<T>(path: string, body: unknown) {
    return this.request<T>("POST", path, body);
  }
  patch<T>(path: string, body: unknown) {
    return this.request<T>("PATCH", path, body);
  }
  delete<T>(path: string, opts?: { signal?: AbortSignal }) {
    return this.request<T>("DELETE", path, undefined, opts);
  }

  /**
   * Make one REST call. Resolves for 2xx; rejects with GitHubHttpError otherwise.
   * `opts.signal` replaces the client's overall signal (used for best-effort cleanup after the
   * overall deadline has passed).
   */
  async request<T>(method: string, path: string, body?: unknown, opts?: { signal?: AbortSignal }): Promise<GitHubResult<T>> {
    let url = buildUrl(path);
    const outer = opts?.signal ?? this.#signal;

    for (let hop = 0; ; hop++) {
      const timeout = AbortSignal.timeout(this.#callTimeoutMs);
      const signal = outer ? AbortSignal.any([outer, timeout]) : timeout;
      const headers: Record<string, string> = {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${this.#token}`,
        "X-GitHub-Api-Version": GITHUB_API_VERSION,
        "User-Agent": "shipcheck",
      };
      if (body !== undefined) headers["Content-Type"] = "application/json";

      let res: Response;
      try {
        const doFetch: FetchLike = this.#fetch ?? ((input, init) => globalThis.fetch(input, init));
        res = await doFetch(url, {
          method,
          headers,
          body: body === undefined ? undefined : JSON.stringify(body),
          redirect: "manual",
          signal,
          cache: "no-store",
        });
      } catch {
        // Never surface the fetch error text: some runtimes include request details in it.
        const timedOut = timeout.aborted || (outer?.aborted ?? false);
        throw new GitHubHttpError({
          status: 0,
          timedOut,
          detail: timedOut ? `GitHub ${method} timed out` : `GitHub ${method} failed (network)`,
        });
      }

      // Belt and braces: a fetch implementation that followed a redirect anyway must not have
      // left api.github.com.
      if (res.url && safeOrigin(res.url) !== GITHUB_API) {
        throw new GitHubHttpError({ status: 0, detail: "GitHub response came from an unexpected host" });
      }

      if ((res.status >= 300 && res.status < 400) || res.type === "opaqueredirect") {
        const location = res.headers.get("location") ?? "";
        await discard(res);
        if (method === "GET" && hop < MAX_REDIRECTS && location && safeOrigin(location) === GITHUB_API) {
          url = buildUrl(location.slice(GITHUB_API.length) || "/");
          continue;
        }
        throw new GitHubHttpError({ status: res.status || 302, detail: `GitHub ${method} answered with a redirect that was not followed` });
      }

      const text = await res.text().catch(() => "");
      let data: unknown = null;
      if (text) {
        try {
          data = JSON.parse(text);
        } catch {
          data = null;
        }
      }

      if (res.ok) return { status: res.status, data: data as T, headers: res.headers };

      const rawMessage = data && typeof data === "object" && typeof (data as { message?: unknown }).message === "string" ? (data as { message: string }).message : "";
      const githubMessage = scrub(rawMessage, this.#token, 200);
      const { rateLimited, retryAfter } = rateLimitInfo(res.status, res.headers, githubMessage);
      throw new GitHubHttpError({
        status: res.status,
        githubMessage,
        rateLimited,
        retryAfter,
        detail: `GitHub ${method} answered ${res.status}`,
      });
    }
  }
}

function buildUrl(path: string): string {
  if (!PATH_RE.test(path) || path.includes("//") || /(^|\/)\.\.?(\/|$|\?)/.test(path)) {
    throw new GitHubHttpError({ status: 0, detail: "Refused to build a GitHub API URL from an unexpected path" });
  }
  const url = GITHUB_API + path;
  if (safeOrigin(url) !== GITHUB_API) {
    throw new GitHubHttpError({ status: 0, detail: "Refused to call a host other than api.github.com" });
  }
  return url;
}

function safeOrigin(u: string): string | null {
  try {
    return new URL(u).origin;
  } catch {
    return null;
  }
}

async function discard(res: Response) {
  try {
    await res.body?.cancel();
  } catch {
    /* ignore */
  }
}

/**
 * GitHub signals rate limits with 429, or with 403 plus x-ratelimit-remaining: 0 (primary
 * limit) or retry-after / a "secondary rate limit" message (secondary limits, formerly "abuse
 * detection").
 */
export function rateLimitInfo(status: number, headers: Headers, message: string): { rateLimited: boolean; retryAfter?: number } {
  const retryHeader = Number.parseInt(headers.get("retry-after") ?? "", 10);
  const remaining = headers.get("x-ratelimit-remaining");
  const reset = Number.parseInt(headers.get("x-ratelimit-reset") ?? "", 10);
  const limited =
    status === 429 ||
    (status === 403 && (remaining === "0" || Number.isFinite(retryHeader) || /rate limit|abuse/i.test(message)));
  if (!limited) return { rateLimited: false };
  let retryAfter: number | undefined;
  if (Number.isFinite(retryHeader) && retryHeader > 0) retryAfter = retryHeader;
  else if (remaining === "0" && Number.isFinite(reset)) retryAfter = Math.max(1, reset - Math.floor(Date.now() / 1000));
  else retryAfter = 60;
  return { rateLimited: true, retryAfter: Math.min(retryAfter, 3600) };
}

/** Encode each segment of a repository file path for use in a URL path. */
export function encodePath(file: string): string {
  return file.split("/").map(encodeURIComponent).join("/");
}
