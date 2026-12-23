import type { Transport } from '../../spec/client.ts';
import { VERSION } from '../../spec/version.ts';
import type { Connection } from './io.ts';
import { NodeBuffer } from './node-buffer.ts';

export const isLoopback = (h: string): boolean => h === 'localhost' || h === '127.0.0.1' || h === '[::1]';
export const isHttpsOrLocal = (url: URL): boolean => url.protocol === 'https:' || (url.protocol === 'http:' && isLoopback(url.hostname));

/** The server could not be reached, or sent the request on to another origin. */
export class ConnectionError extends Error {
  constructor(message: string);
  constructor(url: string, cause: unknown);
  constructor(urlOrMessage: string, ...rest: unknown[]) {
    if (rest.length > 0) {
      const cause = rest[0];
      const error = cause instanceof Error && cause.cause instanceof Error ? cause.cause : cause;
      const reason = error instanceof Error ? error.message : String(error);
      super(`Cannot connect to server: ${urlOrMessage} (${reason})`);
    } else {
      super(urlOrMessage);
    }
    this.name = 'ConnectionError';
  }
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 20;

function headersFor(connection: Connection): Record<string, string> {
  const headers: Record<string, string> = { 'User-Agent': `tasklog-cli/${VERSION}` };
  if (connection.apiKey) headers['X-API-Key'] = connection.apiKey;
  return headers;
}

function retryAfterOf(response: Response): number | undefined {
  const raw = response.headers.get('Retry-After');
  if (!raw) return undefined;
  const delay = Number(raw);
  const seconds = Number.isNaN(delay) ? (Date.parse(raw) - Date.now()) / 1000 : delay;
  return Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : undefined;
}

function toAnotherOrigin(from: URL, to: URL): ConnectionError {
  const where = to.protocol === 'http:' || to.protocol === 'https:' ? to.origin : to.protocol;
  return new ConnectionError(
    `Redirected from ${from.origin} to another origin (${where}). Refusing to follow cross-origin redirects to avoid leaking API keys or auth codes. If the target is the right Tasklog server, update TASKLOG_URL or --url to the target URL (e.g. from http to https).`
  );
}

/** Sends a request to the server, refusing credentials in URLs and redirects to other origins. */
export async function fetchFrom(
  connection: Connection,
  path: string,
  init: RequestInit = {},
  options?: { sameOriginOnly?: boolean }
): Promise<Response> {
  const base = new URL(connection.url);
  const start = new URL(path, connection.url);
  // A path such as `//other.example/x` names another host, and the API key goes only to the configured one.
  if (start.origin !== base.origin) throw new ConnectionError(start.origin, new Error('Refusing to send to a different server'));
  if (base.username || base.password || start.username || start.password) {
    throw new ConnectionError(start.origin, new Error('URL must not contain credentials'));
  }
  const maxRedirects = options?.sameOriginOnly ? 3 : MAX_REDIRECTS;
  let target = start;
  let headers: Headers;
  try {
    headers = new Headers(headersFor(connection));
    new Headers(init.headers).forEach((value, name) => headers.set(name, value));
  } catch (err) {
    throw new ConnectionError(start.origin, err);
  }
  let request: RequestInit = { ...init, redirect: 'manual', headers };

  for (let redirects = 0; ; redirects++) {
    let response: Response;
    try {
      response = await fetch(target, request);
    } catch (err) {
      throw new ConnectionError(start.origin, err);
    }
    const method = (request.method ?? 'GET').toUpperCase();
    const readChoice = options?.sameOriginOnly && response.status === 300 && (method === 'GET' || method === 'HEAD');
    const raw = REDIRECT_STATUSES.has(response.status) || readChoice ? response.headers.get('Location') : null;
    // Fetch exposes header bytes as Latin-1. Preserve a leading BOM so it cannot become a redirect to the same upload.
    const location =
      raw && options?.sameOriginOnly && /[^\x20-\x7e]/.test(raw)
        ? new TextDecoder('utf-8', { fatal: false, ignoreBOM: true }).decode(NodeBuffer.from(raw, 'latin1'))
        : raw;
    if (location === null || (options?.sameOriginOnly && location === '')) return response;
    let next: URL;
    try {
      next = new URL(location, target);
    } catch (err) {
      await response.body?.cancel();
      throw new ConnectionError(start.origin, err);
    }
    // A fragment is never sent over HTTP. Replaying an upload at the same URL can create a second copy.
    if (
      options?.sameOriginOnly &&
      method === 'POST' &&
      (response.status === 307 || response.status === 308) &&
      next.href.split('#', 1)[0] === target.href.split('#', 1)[0]
    )
      return response;
    await response.body?.cancel();
    if (next.origin !== start.origin) throw toAnotherOrigin(start, next);
    if (next.username || next.password) {
      throw new ConnectionError(start.origin, new Error('Redirect target URL must not contain credentials'));
    }
    if (redirects === maxRedirects) throw new ConnectionError(start.origin, new Error('redirect count exceeded'));
    const toGet =
      response.status === 303
        ? method !== 'GET' && method !== 'HEAD'
        : (response.status === 301 || response.status === 302) && method === 'POST';
    if (toGet) {
      for (const key of Array.from(headers.keys())) if (key.startsWith('content-')) headers.delete(key);
      request = { ...request, method: 'GET', body: undefined, headers };
    }
    target = next;
  }
}

/** Calls the API of a Tasklog server over HTTP with an API key. */
export function httpTransport(connection: Connection, options?: { sameOriginOnly?: boolean }): Transport {
  return async (request) => {
    const query = new URLSearchParams(request.query).toString();
    const init: RequestInit = {
      method: request.method,
      headers: {
        Accept: 'application/json',
        ...(request.body ? { 'Content-Type': 'application/json' } : {}),
        ...(request.idempotencyKey ? { 'Idempotency-Key': request.idempotencyKey } : {}),
      },
      signal: request.signal,
    };
    if (request.body) init.body = JSON.stringify(request.body);
    const response = await fetchFrom(connection, query ? `${request.path}?${query}` : request.path, init, options);
    const text = await response.text().catch((err: unknown) => {
      throw new ConnectionError(new URL(connection.url).origin, err);
    });
    const meta = { status: response.status, retryAfter: retryAfterOf(response) };
    if (!(response.headers.get('Content-Type') ?? '').includes('application/json')) return { ...meta, data: text };
    try {
      return { ...meta, data: JSON.parse(text) };
    } catch {
      return { ...meta, data: text };
    }
  };
}
