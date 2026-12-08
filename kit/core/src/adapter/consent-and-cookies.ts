export const VISITOR_COOKIE_MAX_AGE_SECONDS = 400 * 24 * 60 * 60;
export const SESSION_COOKIE_MAX_AGE_SECONDS = 30 * 60;
export const VISITOR_REFRESH_MS = 30 * 24 * 60 * 60 * 1_000;

const VISITOR_COOKIE = 'aisles_vid';
const SESSION_COOKIE = 'aisles_sid';

export type ConsentState = 'granted' | 'denied' | 'not_required';

export interface ConsentAndCookieOptions {
  now(): number;
  randomBytes(length: number): Uint8Array;
  consent(request: Request): ConsentState;
  isPrefetch?(request: Request): boolean;
}

export interface ConsentAndCookieDecision {
  consent: ConsentState;
  visitorId: string | null;
  sessionId: string | null;
  setCookies: string[];
  isPrefetch: boolean;
}

function base64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

function readCookies(header: string | null): ReadonlyMap<string, string> {
  const cookies = new Map<string, string>();
  if (!header) return cookies;
  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 1) continue;
    const name = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (name && !cookies.has(name)) cookies.set(name, value);
  }
  return cookies;
}

function readVisitor(value: string | undefined, nowSeconds: number): { id: string; minted: number } | null {
  if (!value) return null;
  const matched = /^v1\.([A-Za-z0-9_-]{22})\.(\d{1,16})$/.exec(value);
  if (!matched) return null;
  const minted = Number(matched[2]);
  if (!Number.isSafeInteger(minted) || minted < 0 || minted > nowSeconds) return null;
  return { id: matched[1]!, minted };
}

export function existingVisitorId(request: Request, now: number): string | null {
  const visitor = readVisitor(readCookies(request.headers.get('cookie')).get(VISITOR_COOKIE), Math.floor(now / 1_000));
  return visitor?.id ?? null;
}

function readSession(value: string | undefined): string | null {
  return value && /^[A-Za-z0-9_-]{22}$/.test(value) ? value : null;
}

function cookie(name: string, value: string, maxAge: number): string {
  return `${name}=${value}; Max-Age=${maxAge}; Path=/; HttpOnly; Secure; SameSite=Lax`;
}

function headerIsPrefetch(request: Request): boolean {
  return (request.headers.get('sec-purpose') ?? '').split(',').some((token) => token.trim().toLowerCase() === 'prefetch');
}

export function prepareConsentAndCookies(request: Request, options: ConsentAndCookieOptions): ConsentAndCookieDecision {
  const consent = options.consent(request);
  const isPrefetch = options.isPrefetch?.(request) ?? headerIsPrefetch(request);
  if (consent === 'denied') return { consent, visitorId: null, sessionId: null, setCookies: [], isPrefetch };

  const nowSeconds = Math.floor(options.now() / 1_000);
  const cookies = readCookies(request.headers.get('cookie'));
  const visitor = readVisitor(cookies.get(VISITOR_COOKIE), nowSeconds);
  const session = readSession(cookies.get(SESSION_COOKIE));
  const setCookies: string[] = [];

  const visitorId = visitor?.id ?? base64Url(options.randomBytes(16));
  const visitorMinted = visitor?.minted ?? nowSeconds;
  if (visitor === null || nowSeconds - visitorMinted > Math.floor(VISITOR_REFRESH_MS / 1_000)) {
    setCookies.push(cookie(VISITOR_COOKIE, `v1.${visitorId}.${nowSeconds}`, VISITOR_COOKIE_MAX_AGE_SECONDS));
  }

  const sessionId = session ?? base64Url(options.randomBytes(16));
  setCookies.push(cookie(SESSION_COOKIE, sessionId, SESSION_COOKIE_MAX_AGE_SECONDS));
  return { consent, visitorId, sessionId, setCookies, isPrefetch };
}
