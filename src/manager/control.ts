/**
 * A ratchet-bench manager's control port, as this app calls it: the enrollment that gives this browser its token,
 * and the app's backups, each one zip of its data, which the manager keeps per holder and never opens. Every call
 * is a POST; all but /enroll carry the token as their bearer. The manager answers a page only from the origins its
 * QUEUE_CONTROL_ORIGINS lists.
 */
import type {
  Backup,
  BackupGet,
  Backups,
  EnrollAnswer,
  EnrollRequest,
} from '../../vendor/ratchet-bench/wire.ts';

export type { Backup, Backups, EnrollAnswer };

/** a holder's name, as the manager takes it */
export const HOLDER_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/;

/** the manager refused the token: none, a wrong one, or one it no longer holds */
export class TokenRefused extends Error {
  constructor() {
    super('the manager refused the token');
  }
}

/** the manager answered and refused the request, with its status and its own reason */
export class Refused extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const number = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;

async function call(
  url: string,
  token: string | null,
  path: string,
  init: { body?: BodyInit; type?: string; signal?: AbortSignal } = {},
): Promise<Response> {
  let r: Response;
  try {
    r = await fetch(`${url}${path}`, {
      method: 'POST',
      cache: 'no-store',
      signal: init.signal,
      body: init.body,
      headers: {
        ...(token === null ? {} : { authorization: `Bearer ${token}` }),
        ...(init.type ? { 'content-type': init.type } : {}),
      },
    });
  } catch (e) {
    if (init.signal?.aborted) throw e;
    // a page sees a manager that is off and one that refuses its origin alike
    throw new Error(
      'no answer: the manager is off, or this page is not in its QUEUE_CONTROL_ORIGINS',
      {
        cause: e,
      },
    );
  }
  if (r.status === 401) throw new TokenRefused();
  if (!r.ok) {
    const body: unknown = await r.json().catch(() => null);
    const said = isObject(body) && typeof body.error === 'string' ? body.error : '';
    throw new Refused(r.status, said || `the manager answered ${r.status} for ${path}`);
  }
  return r;
}

/** this token's backups on the manager, newest first, and the most bytes one may take */
export async function listBackups(
  url: string,
  token: string,
  signal?: AbortSignal,
): Promise<Backups> {
  const body: unknown = await (await call(url, token, '/backups', { signal })).json();
  if (!isObject(body) || !Array.isArray(body.backups) || number(body.max) === null)
    throw new Error("the manager's answer has no backups");
  return {
    at: number(body.at) ?? Date.now(),
    max: number(body.max) ?? 0,
    backups: body.backups.flatMap((b: unknown): Backup[] => {
      if (!isObject(b) || typeof b.name !== 'string') return [];
      const [bytes, at] = [number(b.bytes), number(b.at)];
      return bytes === null || at === null ? [] : [{ name: b.name, bytes, at }];
    }),
  };
}

/** sends one zip to the manager, which keeps it as this token's newest backup */
export async function sendBackup(url: string, token: string, zip: Blob): Promise<Backup> {
  const body: unknown = await (
    await call(url, token, '/backup', { body: zip, type: 'application/zip' })
  ).json();
  if (!isObject(body) || typeof body.name !== 'string')
    throw new Error("the manager's answer names no backup");
  return {
    name: body.name,
    bytes: number(body.bytes) ?? zip.size,
    at: number(body.at) ?? Date.now(),
  };
}

/** one of this token's backups, as the zip it was sent as */
export async function fetchBackup(url: string, token: string, name: string): Promise<Blob> {
  const ask: BackupGet = { name };
  return (
    await call(url, token, '/backup-get', { body: JSON.stringify(ask), type: 'application/json' })
  ).blob();
}

/**
 * Sends an enrollment request, or sends it again: the manager answers by the token, pending with its code until
 * the owner approves it, then approved, or expired after its ten minutes. A token it already holds answers
 * approved with its holder's name, whatever name the request gives.
 */
export async function enroll(
  url: string,
  ask: EnrollRequest,
  signal?: AbortSignal,
): Promise<EnrollAnswer> {
  const body: unknown = await (
    await call(url, null, '/enroll', {
      body: JSON.stringify(ask),
      type: 'application/json',
      signal,
    })
  ).json();
  if (isObject(body)) {
    const expires = number(body.expires);
    if (body.state === 'pending' && typeof body.code === 'string' && expires !== null)
      return { state: 'pending', code: body.code, expires };
    if (
      body.state === 'approved' &&
      typeof body.name === 'string' &&
      typeof body.scope === 'string'
    )
      if (body.scope === 'admin' || body.scope === 'control' || body.scope === 'agent')
        return { state: 'approved', name: body.name, scope: body.scope };
    if (body.state === 'expired') return { state: 'expired' };
  }
  throw new Error("the manager's answer is no enrollment state");
}

/** a new token for an enrollment: 32 random bytes as base64url, 43 characters the manager takes */
export function newToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
}
