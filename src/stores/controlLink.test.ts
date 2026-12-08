import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { POLL_MS, useControlLink } from './controlLink.ts';
import { useSettings } from './settings.ts';

const URL_ = 'http://manager.test:7480';

/** a Map behind the localStorage calls the stores make */
function memoryStorage(): Map<string, string> {
  const m = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  });
  return m;
}

interface Sent {
  path: string;
  body: unknown;
  auth: string | undefined;
}

/** the token an enrollment request sent */
function tokenOf(s: Sent | undefined): string {
  const b = s?.body;
  return typeof b === 'object' && b !== null && 'token' in b && typeof b.token === 'string'
    ? b.token
    : '';
}

/** a manager that answers each /enroll with the next of `answers`: a JSON body, or a status and its error */
function manager(answers: (object | { status: number; error: string } | 'down')[]): Sent[] {
  const sent: Sent[] = [];
  vi.stubGlobal('fetch', async (input: string, init: RequestInit) => {
    const body: unknown = JSON.parse(typeof init.body === 'string' ? init.body : 'null');
    sent.push({
      path: input.slice(URL_.length),
      body,
      auth: new Headers(init.headers).get('authorization') ?? undefined,
    });
    const a = answers.shift();
    if (a === undefined || a === 'down') throw new TypeError('Failed to fetch');
    if ('status' in a)
      return new Response(JSON.stringify({ error: a.error }), { status: a.status });
    return new Response(JSON.stringify(a), { status: 200 });
  });
  return sent;
}

/** lets the requests in flight answer */
const settled = () =>
  new Promise<void>((r) => {
    setTimeout(r, 0);
  });

let store: Map<string, string>;
beforeEach(() => {
  store = memoryStorage();
  setActivePinia(createPinia());
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function linked() {
  useSettings().controlUrl = URL_;
  return useControlLink();
}

describe('the control link', () => {
  it('has no phase to enroll in without a control URL', () => {
    const link = useControlLink();
    expect(link.phase).toBe('none');
    expect(link.connect('desk')).toBe(false);
  });

  it('refuses a name the manager would refuse, and sends nothing', () => {
    const sent = manager([]);
    const link = linked();
    expect(link.connect('desk chrome')).toBe(false);
    expect(link.connect('-desk')).toBe(false);
    expect(sent).toEqual([]);
    expect(link.phase).toBe('unenrolled');
  });

  it('shows the code while it waits, and holds the token only once approved', async () => {
    const sent = manager([
      { state: 'pending', code: 'K7M2PX', expires: 1000 },
      { state: 'approved', name: 'desk', scope: 'control' },
    ]);
    vi.useFakeTimers();
    const link = linked();
    const detach = link.attach();
    expect(link.connect(' desk ')).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(link.phase).toBe('waiting');
    expect(link.code).toBe('K7M2PX');
    expect(link.expires).toBe(1000);
    expect(link.token).toBe('');
    expect(store.has('ratchet-ui.control-token')).toBe(false);

    const token = tokenOf(sent[0]);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(sent[0]).toEqual({ path: '/enroll', body: { name: 'desk', token }, auth: undefined });
    expect(JSON.parse(store.get('ratchet-ui.control-enroll') ?? 'null')).toEqual({
      url: URL_,
      name: 'desk',
      token,
    });

    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(tokenOf(sent[1])).toBe(token);
    expect(link.phase).toBe('held');
    expect(link.token).toBe(token);
    expect(link.name).toBe('desk');
    expect(store.get('ratchet-ui.control-token')).toBe(token);
    expect(store.get('ratchet-ui.control-name')).toBe('desk');
    expect(store.has('ratchet-ui.control-enroll')).toBe(false);
    detach();
  });

  it('keeps no token or name in the settings a backup holds', async () => {
    manager([{ state: 'approved', name: 'desk', scope: 'control' }]);
    const link = linked();
    link.connect('desk');
    await settled();
    expect(link.token).not.toBe('');
    expect(JSON.stringify(useSettings().file())).not.toContain(link.token);
    expect(Object.keys(useSettings().file())).not.toContain('controlToken');
  });

  it('polls only while a page that shows it is attached', async () => {
    vi.useFakeTimers();
    const sent = manager([
      { state: 'pending', code: 'K7M2PX', expires: 1000 },
      { state: 'pending', code: 'K7M2PX', expires: 1000 },
      { state: 'pending', code: 'K7M2PX', expires: 1000 },
    ]);
    const link = linked();
    const detach = link.attach();
    link.connect('desk');
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(sent.length).toBe(2);
    detach();
    await vi.advanceTimersByTimeAsync(POLL_MS * 3);
    expect(sent.length).toBe(2);
    expect(link.phase).toBe('waiting');
  });

  it('resumes a waiting enrollment after a reload, with the same token', async () => {
    store.set(
      'ratchet-ui.control-enroll',
      JSON.stringify({ url: URL_, name: 'desk', token: 'a'.repeat(43) }),
    );
    const sent = manager([{ state: 'pending', code: 'K7M2PX', expires: 1000 }]);
    const link = linked();
    expect(link.phase).toBe('asking');
    link.attach()();
    await settled();
    expect(sent[0]?.body).toEqual({ name: 'desk', token: 'a'.repeat(43) });
    expect(link.phase).toBe('waiting');
  });

  it('reads expired from the answer, and drops the waiting token', async () => {
    manager([{ state: 'expired' }]);
    const link = linked();
    link.connect('desk');
    await settled();
    expect(link.phase).toBe('expired');
    expect(store.has('ratchet-ui.control-enroll')).toBe(false);
  });

  it("shows the manager's reason for a refused request, and drops it", async () => {
    manager([{ status: 409, error: 'worker1 is held as agent' }]);
    const link = linked();
    link.connect('worker1');
    await settled();
    expect(link.phase).toBe('unenrolled');
    expect(link.error).toBe('worker1 is held as agent');
    expect(store.has('ratchet-ui.control-enroll')).toBe(false);
  });

  it('keeps waiting through a lost answer', async () => {
    manager(['down']);
    const link = linked();
    link.connect('desk');
    await settled();
    expect(link.phase).toBe('asking');
    expect(link.error).toMatch(/no answer/);
    expect(store.has('ratchet-ui.control-enroll')).toBe(true);
  });

  it('keeps a held token working while it enrolls again, and drops the new one on cancel', async () => {
    store.set('ratchet-ui.control-token', 'b'.repeat(43));
    store.set('ratchet-ui.control-name', 'desk');
    manager([{ state: 'pending', code: 'K7M2PX', expires: 1000 }]);
    const link = linked();
    link.connect('desk');
    await settled();
    expect(link.phase).toBe('waiting');
    expect(link.token).toBe('b'.repeat(43));
    link.cancel();
    await nextTick();
    expect(link.phase).toBe('held');
    expect(store.has('ratchet-ui.control-enroll')).toBe(false);
  });

  it('shows a refused or expired re-enrollment beside the token it keeps', async () => {
    store.set('ratchet-ui.control-token', 'b'.repeat(43));
    store.set('ratchet-ui.control-name', 'desk');
    manager([{ status: 409, error: "local is the desktop's agent's name" }, { state: 'expired' }]);
    const link = linked();
    link.connect('local');
    await settled();
    expect(link.phase).toBe('held');
    expect(link.error).toMatch(/local/);
    link.connect('desk');
    await settled();
    expect(link.phase).toBe('expired');
    expect(link.token).toBe('b'.repeat(43));
    link.cancel();
    expect(link.phase).toBe('held');
  });

  it("learns a held token's name with no name sent, so an unheld token makes no request", async () => {
    store.set('ratchet-ui.control-token', 'b'.repeat(43));
    const sent = manager([{ state: 'approved', name: 'ratchet-ui', scope: 'control' }]);
    const link = linked();
    link.attach()();
    await settled();
    expect(sent[0]).toEqual({
      path: '/enroll',
      body: { name: '', token: 'b'.repeat(43) },
      auth: undefined,
    });
    expect(link.name).toBe('ratchet-ui');
    expect(link.phase).toBe('held');
  });

  it('leaves refused to the calls that use the token, when the name lookup is refused', async () => {
    store.set('ratchet-ui.control-token', 'b'.repeat(43));
    manager([{ status: 400, error: "a holder's name is [A-Za-z0-9][A-Za-z0-9_-]{0,31}" }]);
    const link = linked();
    link.attach()();
    await settled();
    expect(link.refused).toBe(false);
    expect(link.name).toBe('');
    expect(link.phase).toBe('held');
    link.markRefused();
    expect(link.refused).toBe(true);
    link.markTaken();
    expect(link.refused).toBe(false);
  });

  it('drops a request that never got an answer on cancel', async () => {
    manager(['down']);
    const link = linked();
    link.connect('desk');
    await settled();
    expect(link.phase).toBe('asking');
    link.cancel();
    await nextTick();
    expect(link.phase).toBe('unenrolled');
    expect(store.has('ratchet-ui.control-enroll')).toBe(false);
  });

  it('drops a waiting enrollment when the control URL changes', async () => {
    manager([{ state: 'pending', code: 'K7M2PX', expires: 1000 }]);
    const link = linked();
    link.connect('desk');
    await settled();
    useSettings().controlUrl = 'http://other.test:7480';
    await nextTick();
    expect(link.phase).toBe('unenrolled');
    expect(store.has('ratchet-ui.control-enroll')).toBe(false);
  });

  it('forgets the token, the name and the waiting enrollment', async () => {
    store.set('ratchet-ui.control-token', 'b'.repeat(43));
    store.set('ratchet-ui.control-name', 'desk');
    manager([{ state: 'pending', code: 'K7M2PX', expires: 1000 }]);
    const link = linked();
    link.connect('desk');
    await settled();
    link.forget();
    await nextTick();
    expect(link.phase).toBe('unenrolled');
    expect([...store.keys()].filter((k) => k.startsWith('ratchet-ui.control-'))).toEqual([]);
  });
});
