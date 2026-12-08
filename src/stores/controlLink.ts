import { defineStore } from 'pinia';
import { computed, ref, watch } from 'vue';
import { managerBase } from '../manager/api.ts';
import { enroll, HOLDER_NAME, newToken, Refused } from '../manager/control.ts';
import { readStorage, removeStorage, useSettings, writeStorage } from './settings.ts';

/**
 * This browser's link to a manager's control port: the token it holds, the holder name the manager keeps it under,
 * and an enrollment that waits for the owner's approval. Each has its own localStorage key, which settings.file()
 * never reads, so no backup holds them, and no page shows the token's value.
 */
const TOKEN_KEY = 'ratchet-ui.control-token';
const NAME_KEY = 'ratchet-ui.control-name';
const WAITING_KEY = 'ratchet-ui.control-enroll';

/** how often a waiting enrollment is sent again, while a page that shows it is open */
export const POLL_MS = 3000;

/**
 * The link's phase:
 * - none: no control URL is set;
 * - unenrolled: a URL, and no token or enrollment;
 * - asking: a request is in flight with no answer yet, or Settings learns a held token's name;
 * - waiting: the manager answered with a code, which the owner has not approved;
 * - expired: the last enrollment passed its ten minutes unapproved; a token held before it still works;
 * - held: the browser holds a token. `refused` says whether the manager still takes it.
 */
export type LinkPhase = 'none' | 'unenrolled' | 'asking' | 'waiting' | 'expired' | 'held';

/** an enrollment the owner has not approved: kept, so a reload asks again with the same token */
interface Waiting {
  url: string;
  name: string;
  token: string;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function waitingOf(raw: string | null): Waiting | null {
  try {
    const w: unknown = JSON.parse(raw ?? 'null');
    if (!isObject(w)) return null;
    const { url, name, token } = w;
    return typeof url === 'string' && typeof name === 'string' && typeof token === 'string'
      ? { url, name, token }
      : null;
  } catch {
    return null;
  }
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export const useControlLink = defineStore('control-link', () => {
  const settings = useSettings();
  /** the control port's base URL; empty when none is set or it does not parse */
  const url = computed(() => managerBase(settings.controlUrl));

  /** the token this browser holds; empty until an enrollment is approved */
  const token = ref(readStorage(TOKEN_KEY) ?? '');
  watch(token, (t) => (t ? writeStorage(TOKEN_KEY, t) : removeStorage(TOKEN_KEY)));
  /** the holder name the manager keeps the token and its backups under */
  const name = ref(readStorage(NAME_KEY) ?? '');
  watch(name, (n) => (n ? writeStorage(NAME_KEY, n) : removeStorage(NAME_KEY)));
  const waiting = ref<Waiting | null>(waitingOf(readStorage(WAITING_KEY)));
  watch(waiting, (w) =>
    w ? writeStorage(WAITING_KEY, JSON.stringify(w)) : removeStorage(WAITING_KEY),
  );

  /** the waiting enrollment's code and when the manager lets it expire, by the manager's clock */
  const code = ref('');
  const expires = ref<number | null>(null);
  const looking = ref(false);
  const expired = ref(false);
  /** why the last request failed, or the manager's reason for refusing it */
  const error = ref('');
  /** the manager refused the held token: revoked, or replaced by another browser's under its name */
  const refused = ref(false);

  const phase = computed<LinkPhase>(() => {
    if (!url.value) return 'none';
    if (waiting.value) return code.value ? 'waiting' : 'asking';
    if (looking.value) return 'asking';
    if (expired.value) return 'expired';
    return token.value ? 'held' : 'unenrolled';
  });

  /** the request that counts; a call or answer of an older one changes nothing */
  let gen = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** the pages that show the link; it polls only while one is open */
  let attached = 0;

  function stopPoll(): void {
    clearTimeout(timer);
    timer = undefined;
  }

  function settle(): void {
    gen++;
    stopPoll();
    waiting.value = null;
    code.value = '';
    expires.value = null;
  }

  /** sends the waiting enrollment again, and takes the manager's answer */
  async function ask(): Promise<void> {
    stopPoll();
    const w = waiting.value;
    if (!w) return;
    if (w.url !== url.value) {
      // the control URL changed: that manager's request expires by itself
      settle();
      return;
    }
    const mine = ++gen;
    try {
      const answer = await enroll(w.url, { name: w.name, token: w.token });
      if (mine !== gen) return;
      error.value = '';
      if (answer.state === 'pending') {
        code.value = answer.code;
        expires.value = answer.expires;
      } else if (answer.state === 'approved') {
        settle();
        token.value = w.token;
        name.value = answer.name;
        refused.value = false;
      } else {
        settle();
        expired.value = true;
      }
    } catch (e) {
      if (mine !== gen) return;
      error.value = message(e);
      // a refused request made no pending row; a lost answer is asked again
      if (e instanceof Refused) settle();
    }
    if (mine === gen && waiting.value && attached > 0)
      timer = setTimeout(() => void ask(), POLL_MS);
  }

  /** learns a held token's name: the manager answers approved for a token it holds; whether it still takes the token is the 401 of a call that uses it */
  async function lookUp(): Promise<void> {
    if (!url.value || !token.value || name.value || looking.value) return;
    looking.value = true;
    const held = token.value;
    try {
      // no name: a token the manager does not hold is refused, and makes no pending row
      const answer = await enroll(url.value, { name: '', token: held });
      if (held === token.value && answer.state === 'approved') name.value = answer.name;
    } catch {
      // the name stays unknown; the row shows the token's state from the calls that use it
    } finally {
      looking.value = false;
    }
  }

  /**
   * Starts an enrollment under `holder`, with a new token; false when the name does not pass. A held token keeps
   * working until the new one is approved.
   */
  function connect(holder: string): boolean {
    const n = holder.trim();
    if (!url.value || !HOLDER_NAME.test(n)) return false;
    settle();
    expired.value = false;
    error.value = '';
    waiting.value = { url: url.value, name: n, token: newToken() };
    void ask();
    return true;
  }

  /** drops the waiting enrollment; the manager's request expires by itself */
  function cancel(): void {
    settle();
    expired.value = false;
    error.value = '';
  }

  /** a call with the held token got 401 */
  function markRefused(): void {
    if (token.value) refused.value = true;
  }

  /** a call with the held token was answered */
  function markTaken(): void {
    refused.value = false;
  }

  /** forgets the token, the name and any waiting enrollment */
  function forget(): void {
    settle();
    token.value = '';
    name.value = '';
    expired.value = false;
    error.value = '';
    refused.value = false;
  }

  /**
   * A page that shows the link calls this while it is open: a waiting enrollment is asked again every POLL_MS, and a
   * held token with no name learns it. Returns the call that ends it.
   */
  function attach(): () => void {
    if (attached++ === 0) {
      if (waiting.value) void ask();
      else void lookUp();
    }
    let open = true;
    return () => {
      if (!open) return;
      open = false;
      if (--attached === 0) stopPoll();
    };
  }

  watch(url, () => {
    if (waiting.value && waiting.value.url !== url.value) settle();
    refused.value = false;
    error.value = '';
  });

  return {
    url,
    token,
    name,
    code,
    expires,
    error,
    refused,
    phase,
    connect,
    cancel,
    markRefused,
    markTaken,
    forget,
    attach,
  };
});
