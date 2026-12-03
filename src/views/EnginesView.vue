<script setup lang="ts">
import { Download, RotateCw, Square, Trash2, Upload } from '@lucide/vue';
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import EngineFilterBar from '../components/EngineFilterBar.vue';
import PageHeader from '../components/PageHeader.vue';
import Panel from '../components/Panel.vue';
import {
  cloneWasiReport,
  executeWasiCheck,
  loadEngineCache,
  persistEngineProbe,
  persistEngineWasi,
  type EngineProbe,
  type WasiCheckReport,
} from '../engine/cache.ts';
import {
  emptyEngineFilter,
  filterEngines,
  formatEngineElo,
  hasActiveStructuredFilters,
  ratingsByEngine,
  sortEngines,
  type EngineFilter,
  type EngineSort,
  type EngineSortKey,
} from '../engine/filter.ts';
import { IN_BROWSER_SOURCE, type ServedEngine } from '../engine/manifest.ts';
import { evalTypeLabel, evalTypeOf, isHistoricalMeta, type EngineMeta } from '../engine/meta.ts';
import { PROBE_SUITES, type ProbeSuite } from '../engine/options.ts';
import { parseOptionsList } from '../engine/probe.ts';
import { UciEngine } from '../engine/uci.ts';
import { useEngines } from '../stores/engines.ts';
import { useRatings } from '../stores/ratings.ts';
import { useTournaments } from '../stores/tournaments.ts';
import { bytes, sentence, thousands } from '../ui/format.ts';
import EngineDetail from './engines/EngineDetail.vue';
import WasiChecker from './engines/WasiChecker.vue';

const UPLOAD_KEY = '__uploaded__';

const SORT_OPTIONS: readonly { key: EngineSortKey; label: string }[] = [
  { key: 'name', label: 'Name' },
  { key: 'elo', label: 'Elo' },
  { key: 'size', label: 'Size' },
  { key: 'year', label: 'Year' },
];

// ── state and the cache ─────────────────────────────────────────────────────

const engines = useEngines();
const ratings = useRatings();
const tournaments = useTournaments();

const filter = ref<EngineFilter>(emptyEngineFilter());
const sort = ref<EngineSort>({ key: 'name', dir: 'asc' });
const selectedId = ref('');
const picker = ref<HTMLInputElement | null>(null);
const dragDepth = ref(0);
const dragOver = computed(() => dragDepth.value > 0);

const inspections = engines.inspections;
const probes = reactive(new Map<string, EngineProbe>());
const wasiReports = reactive(new Map<string, WasiCheckReport>());
const wasiLoading = reactive(new Set<string>());
const downloadErrors = reactive(new Map<string, string>());

/** temporary uploaded/dropped file checked in this session until added */
const uploadedBytes = ref<Uint8Array | null>(null);
const uploadedReport = ref<WasiCheckReport | undefined>(undefined);
const savingUpload = ref(false);
const saveUploadError = ref('');

const servedIds = computed(() => new Set(engines.served.map((e) => e.id)));
const userIds = computed(() => new Set(engines.user.map((e) => e.id)));
const downloadedIds = computed(() => new Set(engines.downloadedSizes.keys()));

const liveProbe = new Map<string, UciEngine>();
const liveWasi = new Map<string, AbortController>();
let uploadToken = 0;

function hydrateCache(list: readonly ServedEngine[]): void {
  const saved = loadEngineCache();
  for (const e of list) {
    const entry = saved[e.id];
    if (!entry || entry.sha256 !== e.sha256) continue;
    if (entry.probe && !probes.has(e.id)) {
      probes.set(e.id, reactive(structuredClone(entry.probe)));
    }
    if (entry.wasi && !wasiReports.has(e.id)) {
      wasiReports.set(e.id, reactive(structuredClone(entry.wasi)));
    }
  }
}

// ── filter, sort, and selection ─────────────────────────────────────────────

// the Engines page rates standard chess; Chess960 ratings are read in Ratings
const ratingsMap = computed(() => ratingsByEngine(ratings.defaultList('standard')));

const isFiltered = computed(
  () => filter.value.query.trim() !== '' || hasActiveStructuredFilters(filter.value),
);

const filtered = computed(() =>
  filterEngines(engines.list, ratingsMap.value, filter.value, inspections, downloadedIds.value),
);

const shown = computed(() => sortEngines(filtered.value, ratingsMap.value, sort.value));

const shownUser = computed(() => shown.value.filter((e) => e.source === IN_BROWSER_SOURCE));
const shownUserBytes = computed(() => shownUser.value.reduce((n, e) => n + (e.bytes ?? 0), 0));
const shownServed = computed(() => shown.value.filter((e) => e.source !== IN_BROWSER_SOURCE));

const pendingDownload = computed(() =>
  shownServed.value.filter((e) => !engines.isDownloaded(e.id)),
);
const pendingDownloadBytes = computed(() =>
  pendingDownload.value.reduce((n, e) => n + (e.bytes ?? 0), 0),
);
const outdatedInShown = computed(() => shownServed.value.filter((e) => engines.hasUpdate(e.id)));
const outdatedBytes = computed(() => outdatedInShown.value.reduce((n, e) => n + (e.bytes ?? 0), 0));
const downloadedInShown = computed(() => shownServed.value.length - pendingDownload.value.length);

const updateNote = ref('');
const updateError = ref('');
let updateNoteTimer: ReturnType<typeof setTimeout> | undefined;

const showingUpload = computed(
  () => selectedId.value === UPLOAD_KEY && uploadedReport.value !== undefined,
);

const selected = computed<ServedEngine | undefined>(() => {
  if (showingUpload.value) return undefined;
  return engines.list.find((e) => e.id === selectedId.value) ?? shown.value[0];
});

watch(
  () => engines.list,
  (list) => {
    if (list.length > 0) hydrateCache(list);
    if (!selectedId.value && list[0]) selectedId.value = list[0].id;
  },
  { immediate: true },
);

// ── library downloads, inspection, speed and WASI checks ────────────────────

async function downloadOne(e: ServedEngine): Promise<void> {
  downloadErrors.delete(e.id);
  try {
    await engines.downloadEngine(e);
  } catch (err) {
    downloadErrors.set(e.id, err instanceof Error ? err.message : String(err));
  }
}

async function removeOneDownload(e: ServedEngine): Promise<void> {
  downloadErrors.delete(e.id);
  await engines.removeDownload(e.id);
}

function downloadFiltered(): void {
  void engines.downloadMany(pendingDownload.value);
}

function updateOutdated(): void {
  void engines.downloadMany(outdatedInShown.value);
}

async function checkForUpdates(): Promise<void> {
  updateNote.value = '';
  updateError.value = '';
  clearTimeout(updateNoteTimer);
  try {
    const diff = await engines.refresh();
    const parts: string[] = [];
    if (diff.added > 0) parts.push(`+${diff.added} new`);
    if (diff.updated > 0) parts.push(`${diff.updated} updated`);
    if (diff.removed > 0) parts.push(`${diff.removed} removed`);
    if (parts.length > 0) {
      updateNote.value = parts.join(' · ');
    } else if (engines.outdatedCount > 0) {
      updateNote.value = `${engines.outdatedCount} ${engines.outdatedCount === 1 ? 'update' : 'updates'} pending`;
    } else {
      updateNote.value = 'Up to date';
    }
    updateNoteTimer = setTimeout(() => {
      updateNote.value = '';
    }, 5000);
  } catch (err) {
    updateError.value = err instanceof Error ? err.message : String(err);
  }
}

async function inspectEngine(e: ServedEngine): Promise<void> {
  await engines.inspect(e, true);
}

async function runProbe(e: ServedEngine, suite: ProbeSuite, depth: number): Promise<void> {
  liveProbe.get(e.id)?.terminate();
  const positions = PROBE_SUITES[suite];
  const state: EngineProbe = reactive({
    state: 'starting',
    suite,
    depth,
    startMs: null,
    rows: positions.map((p) => ({
      label: p.label,
      state: 'pending',
      last: null,
      nodes: null,
      elapsedMs: null,
      best: '',
    })),
    error: '',
  });
  probes.set(e.id, state);
  let engine: UciEngine | null = null;
  const isCurrent = () =>
    (engine === null ? probes.get(e.id) === state : liveProbe.get(e.id) === engine) &&
    state.state !== 'stopped';

  try {
    // Speed probe auto-downloads the served build into OPFS
    const url = await engines.ensureWorkerUrl(e);
    if (!isCurrent()) return;
    const t0 = performance.now();
    engine = new UciEngine(url, e.meta?.goForms);
    liveProbe.set(e.id, engine);
    const id = await engine.identify();
    await engine.ready();
    if (!isCurrent()) return;
    const startMs = performance.now() - t0;
    state.startMs = startMs;
    if (!inspections.has(e.id) || inspections.get(e.id)?.state === 'failed') {
      engines.recordInspection(e, {
        state: 'done',
        source: 'browser',
        idName: id.name,
        idAuthor: id.author,
        startMs,
        options: parseOptionsList(id.options),
        error: '',
      });
    }
    state.state = 'running';

    for (const [i, pos] of positions.entries()) {
      if (!isCurrent()) return;
      const row = state.rows[i];
      if (!row) continue;
      row.state = 'running';
      engine.send('ucinewgame');
      await engine.ready();
      if (!isCurrent()) return;
      const pt0 = performance.now();
      const best = await engine.go(pos.position, `depth ${depth}`, (info) => {
        if (isCurrent() && info.depth !== undefined) row.last = info;
      });
      if (!isCurrent()) return;
      row.elapsedMs = performance.now() - pt0;
      row.nodes = row.last?.nodes ?? null;
      row.best = best.move;
      row.state = 'done';
    }
    if (!isCurrent()) return;
    state.state = 'done';
    persistEngineProbe(e.id, e.sha256, state);
  } catch (err) {
    if (isCurrent()) {
      state.error = err instanceof Error ? err.message : String(err);
      state.state = 'failed';
    }
  } finally {
    engine?.terminate();
    if (engine && liveProbe.get(e.id) === engine) liveProbe.delete(e.id);
  }
}

function stopProbe(e: ServedEngine): void {
  const p = probes.get(e.id);
  if (p) p.state = 'stopped';
  liveProbe.get(e.id)?.terminate();
  liveProbe.delete(e.id);
}

async function runServedWasi(e: ServedEngine): Promise<void> {
  liveWasi.get(e.id)?.abort();
  const ac = new AbortController();
  liveWasi.set(e.id, ac);
  wasiLoading.add(e.id);
  try {
    // WASI check uses the downloaded OPFS copy when present and otherwise streams without saving
    const url = engines.wasmUrl(e);
    const res = await fetch(url, { signal: ac.signal });
    if (!res.ok) throw new Error(`${e.wasm}: ${res.status} ${res.statusText}`);
    const wasm = new Uint8Array(await res.arrayBuffer());
    if (ac.signal.aborted || liveWasi.get(e.id) !== ac) return;
    wasiLoading.delete(e.id);
    const report: WasiCheckReport = reactive({
      fileName: e.wasm,
      size: wasm.length,
      state: 'running',
      info: null,
      identity: null,
      results: [],
      fatalError: '',
      staticNote: '',
    });
    wasiReports.set(e.id, report);
    await executeWasiCheck(wasm, report, ac.signal);
    if (!ac.signal.aborted && liveWasi.get(e.id) === ac) {
      persistEngineWasi(e.id, e.sha256, report);
    }
  } catch (err) {
    if (ac.signal.aborted || liveWasi.get(e.id) !== ac) return;
    wasiReports.set(
      e.id,
      reactive({
        fileName: e.wasm,
        size: e.bytes ?? 0,
        state: 'invalid',
        info: null,
        identity: null,
        results: [],
        fatalError: err instanceof Error ? err.message : String(err),
        staticNote: '',
      }),
    );
  } finally {
    if (liveWasi.get(e.id) === ac) {
      wasiLoading.delete(e.id);
      liveWasi.delete(e.id);
    }
  }
}

function cancelServedWasi(e: ServedEngine): void {
  liveWasi.get(e.id)?.abort();
  liveWasi.delete(e.id);
  wasiLoading.delete(e.id);
  const r = wasiReports.get(e.id);
  if (r?.state === 'running') r.state = 'cancelled';
}

// ── uploaded builds ─────────────────────────────────────────────────────────

async function runUploadWasi(
  wasm: Uint8Array | null = uploadedBytes.value,
  fileName: string | undefined = uploadedReport.value?.fileName,
): Promise<void> {
  if (!wasm || !fileName) return;
  liveWasi.get(UPLOAD_KEY)?.abort();
  const ac = new AbortController();
  liveWasi.set(UPLOAD_KEY, ac);
  const report: WasiCheckReport = reactive({
    fileName,
    size: wasm.length,
    state: 'running',
    info: null,
    identity: null,
    results: [],
    fatalError: '',
    staticNote: '',
  });
  uploadedReport.value = report;
  try {
    await executeWasiCheck(wasm, report, ac.signal);
  } finally {
    if (liveWasi.get(UPLOAD_KEY) === ac) liveWasi.delete(UPLOAD_KEY);
  }
}

function cancelUploadWasi(): void {
  liveWasi.get(UPLOAD_KEY)?.abort();
  liveWasi.delete(UPLOAD_KEY);
  if (uploadedReport.value?.state === 'running') uploadedReport.value.state = 'cancelled';
}

async function checkUploadedFile(file: File): Promise<void> {
  const mine = ++uploadToken;
  saveUploadError.value = '';
  let wasm: Uint8Array;
  try {
    wasm = new Uint8Array(await file.arrayBuffer());
  } catch (err) {
    if (mine !== uploadToken) return;
    uploadedBytes.value = null;
    uploadedReport.value = reactive<WasiCheckReport>({
      fileName: file.name,
      size: file.size,
      state: 'invalid',
      info: null,
      identity: null,
      results: [],
      fatalError: err instanceof Error ? err.message : String(err),
      staticNote: '',
    });
    selectedId.value = UPLOAD_KEY;
    return;
  }
  if (mine !== uploadToken) return;
  uploadedBytes.value = wasm;
  selectedId.value = UPLOAD_KEY;
  await runUploadWasi(wasm, file.name);
}

async function addUploadedEngine(id: string, replace: boolean): Promise<void> {
  const wasm = uploadedBytes.value;
  const report = uploadedReport.value;
  if (!wasm || !report || report.state !== 'pass' || savingUpload.value) return;
  savingUpload.value = true;
  saveUploadError.value = '';
  try {
    const added = await engines.addUser({
      id,
      name: report.identity?.name || id,
      bytes: wasm,
      wasi: report,
      replace,
    });
    if (replace) {
      liveProbe.get(added.id)?.terminate();
      liveProbe.delete(added.id);
      probes.delete(added.id);
    }
    wasiReports.set(
      added.id,
      reactive({
        ...cloneWasiReport(report),
        fileName: added.wasm,
        size: added.bytes ?? wasm.byteLength,
      }),
    );
    uploadedBytes.value = null;
    uploadedReport.value = undefined;
    selectedId.value = added.id;
  } catch (e) {
    saveUploadError.value = e instanceof Error ? e.message : String(e);
  } finally {
    savingUpload.value = false;
  }
}

async function removeUserEngine(e: ServedEngine): Promise<void> {
  liveProbe.get(e.id)?.terminate();
  liveProbe.delete(e.id);
  liveWasi.get(e.id)?.abort();
  liveWasi.delete(e.id);
  probes.delete(e.id);
  wasiReports.delete(e.id);
  await engines.removeUser(e.id);
  if (selectedId.value === e.id) {
    selectedId.value = engines.list[0]?.id ?? '';
  }
}

// ── rows and drag and drop ──────────────────────────────────────────────────

function picked(e: Event): void {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (file) void checkUploadedFile(file);
}

function uploadVerdict(state: WasiCheckReport['state']): { text: string; tone: string } {
  switch (state) {
    case 'running':
      return { text: 'Checking', tone: 'tone-accent' };
    case 'pass':
      return { text: 'Passes', tone: 'tone-good' };
    case 'fail':
      return { text: 'Fails', tone: 'tone-bad' };
    case 'invalid':
      return { text: 'Invalid', tone: 'tone-bad' };
    default:
      return { text: sentence(state), tone: 'tone-warn' };
  }
}

function listKindTag(meta: EngineMeta): string {
  if (isHistoricalMeta(meta)) return 'Historical';
  if (meta.kind === 'own') return 'Ratchet';
  return 'Adapted';
}

function rowMetaLine(e: ServedEngine): string {
  if (e.source === IN_BROWSER_SOURCE) return e.name !== e.id ? e.name : 'Uploaded';
  const parts: string[] = [];
  if (e.meta) {
    parts.push(String(e.meta.year));
    const ev = evalTypeOf(e);
    if (ev) parts.push(evalTypeLabel(ev));
    parts.push(listKindTag(e.meta));
  } else {
    const ev = evalTypeOf(e);
    if (ev) parts.push(evalTypeLabel(ev));
    if (e.source === 'local') parts.push('Local');
    else parts.push(e.name !== e.id ? e.name : 'Served');
  }
  return parts.join(' · ');
}

function computeRowElo(id: string): { text: string; title: string } | null {
  const r = ratingsMap.value.get(id);
  if (!r) return null;
  const fmt = formatEngineElo(r);
  return fmt.unrated ? null : { text: fmt.text, title: fmt.title };
}

/** Shows only notable status on a row (live work, measured speed, or capability failures). */
function computeListHint(id: string): { text: string; tone: string } | null {
  const insp = inspections.get(id);
  if (insp?.state === 'loading') return { text: 'inspecting…', tone: 'text-accent' };
  if (engines.hasUpdate(id)) return { text: 'update', tone: 'text-warn' };
  const p = probes.get(id);
  if (p?.state === 'done') {
    let nodes = 0;
    let ms = 0;
    for (const r of p.rows) {
      if (r.nodes !== null && r.elapsedMs !== null) {
        nodes += r.nodes;
        ms += r.elapsedMs;
      }
    }
    if (ms > 0)
      return { text: `${thousands(Math.round((nodes * 1000) / ms))} nps`, tone: 'text-good' };
  }
  if (insp?.state === 'failed') return { text: 'failed', tone: 'text-bad' };
  if (insp?.state === 'done') {
    if (insp.clockProbe?.status === 'fail') return { text: 'clock fail', tone: 'text-bad' };
    if (insp.nodesProbe?.status === 'fail') return { text: 'no go nodes', tone: 'text-warn' };
  }
  return null;
}

const rowElos = computed(() => {
  const map = new Map<string, { text: string; title: string }>();
  for (const e of shown.value) {
    const elo = computeRowElo(e.id);
    if (elo) map.set(e.id, elo);
  }
  return map;
});

const rowHints = computed(() => {
  const map = new Map<string, { text: string; tone: string }>();
  for (const e of shown.value) {
    const hint = computeListHint(e.id);
    if (hint) map.set(e.id, hint);
  }
  return map;
});

const rowMeta = computed(() => {
  const map = new Map<string, string>();
  for (const e of shown.value) map.set(e.id, rowMetaLine(e));
  return map;
});

interface ListRow {
  engine: ServedEngine;
  metaLine: string;
  elo: { text: string; title: string } | null;
  hint: { text: string; tone: string } | null;
}

const listSections = computed<{ kind: 'user' | 'served'; rows: ListRow[] }[]>(() => {
  const toRow = (engine: ServedEngine): ListRow => ({
    engine,
    metaLine: rowMeta.value.get(engine.id) ?? '',
    elo: rowElos.value.get(engine.id) ?? null,
    hint: rowHints.value.get(engine.id) ?? null,
  });
  const out: { kind: 'user' | 'served'; rows: ListRow[] }[] = [];
  if (shownUser.value.length > 0) out.push({ kind: 'user', rows: shownUser.value.map(toRow) });
  if (shownServed.value.length > 0)
    out.push({ kind: 'served', rows: shownServed.value.map(toRow) });
  return out;
});

/** a .wasm dropped anywhere on the page triggers Upload and check instead of browser navigation */
const onWindowDragEnter = (e: DragEvent) => {
  if (e.dataTransfer?.types.includes('Files')) {
    e.preventDefault();
    dragDepth.value++;
  }
};
const onWindowDragOver = (e: DragEvent) => {
  if (e.dataTransfer?.types.includes('Files')) e.preventDefault();
};
const onWindowDragLeave = () => {
  dragDepth.value = Math.max(0, dragDepth.value - 1);
};
const onWindowDrop = (e: DragEvent) => {
  if (!e.dataTransfer?.types.includes('Files')) return;
  e.preventDefault();
  dragDepth.value = 0;
  const file = e.dataTransfer.files?.[0];
  if (file) void checkUploadedFile(file);
};

onMounted(() => {
  void Promise.all([engines.load(), tournaments.load(), ratings.load()]);
  window.addEventListener('dragenter', onWindowDragEnter);
  window.addEventListener('dragover', onWindowDragOver);
  window.addEventListener('dragleave', onWindowDragLeave);
  window.addEventListener('drop', onWindowDrop);
});

onUnmounted(() => {
  clearTimeout(updateNoteTimer);
  for (const e of liveProbe.values()) e.terminate();
  for (const ac of liveWasi.values()) ac.abort();
  window.removeEventListener('dragenter', onWindowDragEnter);
  window.removeEventListener('dragover', onWindowDragOver);
  window.removeEventListener('dragleave', onWindowDragLeave);
  window.removeEventListener('drop', onWindowDrop);
});
</script>

<template>
  <PageHeader title="Engines" sub="WASI builds running in browser Workers" />
  <input ref="picker" type="file" accept=".wasm" class="hidden" @change="picked" />

  <Panel v-if="engines.error" title="Engines">
    <div class="px-3 py-2.5 text-bad">{{ engines.error }}</div>
  </Panel>

  <div v-else class="@container">
    <div
      class="grid items-start gap-3.5 @min-[960px]:grid-cols-[minmax(320px,380px)_minmax(0,1fr)]"
    >
      <!-- ── the list ────────────────────────────────────────────────────── -->
      <div class="min-w-0">
        <Panel title="Engines" :note="`${shown.length} of ${engines.list.length}`">
          <!-- search, filters, and sort -->
          <div class="flex flex-col gap-2 border-b border-row px-2.5 py-2">
            <input
              v-model="filter.query"
              type="search"
              class="field-sm w-full"
              placeholder="Filter engines…"
              aria-label="Filter engines"
            />
            <EngineFilterBar
              v-model="filter"
              v-model:sort="sort"
              :engines="engines.list"
              :inspections="inspections"
              :downloaded-ids="downloadedIds"
              :sort-options="SORT_OPTIONS"
              :show-rating-filter="ratingsMap.size > 0"
            />
          </div>

          <!-- library download strip -->
          <div
            v-if="shownServed.length > 0 || engines.batchDownload.running"
            class="flex flex-wrap items-center justify-between gap-2 border-b border-row bg-panel2 px-2.5 py-1.5 text-small"
          >
            <template v-if="engines.batchDownload.running">
              <span class="num truncate text-dim">
                Downloading {{ engines.batchDownload.done }}/{{ engines.batchDownload.total }} ({{
                  bytes(engines.batchDownload.bytesDone)
                }}
                / {{ bytes(engines.batchDownload.bytesTotal) }})…<span
                  v-if="engines.batchDownload.failed > 0"
                  class="text-warn"
                >
                  · {{ engines.batchDownload.failed }} failed</span
                >
              </span>
              <button type="button" class="btn-sm shrink-0" @click="engines.stopBatchDownload()">
                <Square :size="11" /> Stop
              </button>
            </template>
            <template v-else>
              <span class="num min-w-0 truncate text-dim">
                <span :class="pendingDownload.length === 0 ? 'text-good' : ''">
                  {{
                    pendingDownload.length === 0
                      ? `All ${shownServed.length}${isFiltered ? ' matching' : ''} downloaded`
                      : `${downloadedInShown}/${shownServed.length} downloaded`
                  }}
                </span>
                <template v-if="engines.downloadedCount > 0 && !isFiltered">
                  ({{ bytes(engines.downloadedBytes) }})
                </template>
                <span v-if="outdatedInShown.length > 0" class="text-warn">
                  · {{ outdatedInShown.length }}
                  {{ outdatedInShown.length === 1 ? 'update' : 'updates' }}
                </span>
                <span v-if="engines.batchDownload.failed > 0" class="text-warn">
                  · {{ engines.batchDownload.failed }} failed
                </span>
                <span v-if="updateError" class="text-bad"> · {{ updateError }}</span>
                <span v-else-if="updateNote" class="text-text"> · {{ updateNote }}</span>
              </span>
              <div class="ml-auto flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  class="btn-sm"
                  :disabled="engines.checkingUpdates"
                  title="Check manifest for new or updated engine builds"
                  @click="checkForUpdates"
                >
                  <RotateCw :size="12" :class="engines.checkingUpdates ? 'animate-spin' : ''" />
                  {{ engines.checkingUpdates ? 'Checking…' : 'Check updates' }}
                </button>
                <button
                  v-if="outdatedInShown.length > 0"
                  type="button"
                  class="btn-sm tone-warn"
                  title="Re-download builds whose manifest sha256 changed"
                  @click="updateOutdated"
                >
                  <Download :size="12" />
                  Update {{ outdatedInShown.length }} ({{ bytes(outdatedBytes) }})
                </button>
                <button
                  v-else-if="pendingDownload.length > 0"
                  type="button"
                  class="btn-sm"
                  title="Download remaining served builds in the current list to browser storage"
                  @click="downloadFiltered"
                >
                  <Download :size="12" />
                  {{ isFiltered ? 'Download filtered' : 'Download all' }} ({{
                    pendingDownload.length
                  }}
                  · {{ bytes(pendingDownloadBytes) }})
                </button>
              </div>
            </template>
          </div>

          <div
            class="max-h-[360px] min-h-[240px] overflow-y-auto @min-[960px]:max-h-[calc(100vh-280px)]"
          >
            <template v-for="section in listSections" :key="section.kind">
              <div
                v-if="section.kind === 'user'"
                class="subhead flex items-center justify-between border-b border-line bg-panel2 px-3 py-1"
              >
                <span>Uploaded</span>
                <span class="num font-normal text-faint">
                  {{ shownUser.length }} · {{ bytes(shownUserBytes) }}
                </span>
              </div>
              <div
                v-else-if="shownUser.length > 0"
                class="subhead border-y border-line bg-panel2 px-3 py-1"
              >
                Served
              </div>
              <div
                v-for="{ engine: e, metaLine, elo, hint } in section.rows"
                :key="e.id"
                tabindex="0"
                class="row px-3 py-2"
                :class="selected?.id === e.id ? 'bg-selected' : ''"
                @click="selectedId = e.id"
                @keydown.enter.prevent="selectedId = e.id"
                @keydown.space.prevent="selectedId = e.id"
              >
                <div class="flex items-baseline gap-2">
                  <span class="min-w-0 flex-1 truncate text-dense font-medium text-text">{{
                    e.id
                  }}</span>
                  <span v-if="hint" class="num shrink-0 text-label" :class="hint.tone">
                    {{ hint.text }}
                  </span>
                </div>
                <div class="mt-0.5 flex items-center gap-2 text-label text-dim">
                  <span class="truncate">{{ metaLine }}</span>
                  <span class="num ml-auto inline-flex shrink-0 items-center gap-2">
                    <span v-if="elo" :title="elo.title">
                      {{ elo.text }}
                    </span>
                    <span
                      v-if="e.bytes !== null"
                      :class="section.kind === 'served' ? 'min-w-12 text-right' : ''"
                    >
                      {{ bytes(e.bytes) }}
                    </span>
                  </span>
                  <button
                    v-if="section.kind === 'user'"
                    type="button"
                    class="shrink-0 rounded p-0.5 text-faint hover:bg-hover hover:text-text"
                    title="Remove from browser"
                    :aria-label="`Remove ${e.id}`"
                    @click.stop="removeUserEngine(e)"
                  >
                    <Trash2 :size="12" />
                  </button>
                </div>
              </div>
            </template>

            <div
              v-if="engines.loaded && engines.list.length === 0"
              class="px-3 py-3 text-dense text-dim"
            >
              No engines available yet. Upload a <span class="mono">.wasm</span> build to check and
              play.
            </div>
            <div
              v-else-if="engines.loaded && shown.length === 0"
              class="px-3 py-3 text-dense text-dim"
            >
              No matching engines.
            </div>
          </div>

          <template v-if="uploadedReport">
            <div class="subhead border-y border-line bg-panel2 px-3 py-1">Checked file</div>
            <div
              tabindex="0"
              class="row px-3 py-2"
              :class="showingUpload ? 'bg-selected' : ''"
              @click="selectedId = UPLOAD_KEY"
              @keydown.enter.prevent="selectedId = UPLOAD_KEY"
              @keydown.space.prevent="selectedId = UPLOAD_KEY"
            >
              <div class="flex items-center gap-2">
                <span class="mono min-w-0 flex-1 truncate text-dense text-text">
                  {{ uploadedReport.fileName }}
                </span>
                <span class="tag shrink-0" :class="uploadVerdict(uploadedReport.state).tone">
                  {{ uploadVerdict(uploadedReport.state).text }}
                </span>
              </div>
              <div class="mt-0.5 flex items-center gap-2 text-label text-dim">
                <span class="truncate">{{
                  uploadedReport.identity?.name ||
                  (uploadedReport.state === 'pass' ? 'ready to add' : 'not saved')
                }}</span>
                <span class="num ml-auto shrink-0">{{ bytes(uploadedReport.size) }}</span>
              </div>
            </div>
          </template>

          <div
            class="flex items-center justify-between gap-2 border-t border-line px-3 py-2"
            :class="
              dragOver
                ? 'bg-selected outline-2 outline-offset-[-2px] outline-line outline-dashed'
                : ''
            "
          >
            <button
              class="btn-sm"
              title="Check a local .wasm file against UCI over WASI (or drag and drop anywhere)"
              @click="picker?.click()"
            >
              <Upload :size="12" /> Upload and check
            </button>
            <span class="text-label text-faint">.wasm · check to add</span>
          </div>
        </Panel>

        <p v-if="engines.storage" class="num text-small text-faint">
          Storage: {{ bytes(engines.storage.usage) }} of {{ bytes(engines.storage.quota) }}.
        </p>
      </div>

      <!-- ── the detail or the check ─────────────────────────────────────── -->
      <WasiChecker
        v-if="showingUpload && uploadedReport"
        mode="upload"
        title="Check a WASI build"
        note=".wasm · passes check to add"
        :report="uploadedReport"
        :served-ids="servedIds"
        :user-ids="userIds"
        :saving="savingUpload"
        :save-error="saveUploadError"
        @run="runUploadWasi()"
        @cancel="cancelUploadWasi"
        @upload="picker?.click()"
        @add="addUploadedEngine"
      />

      <EngineDetail
        v-else-if="selected"
        :engine="selected"
        :inspection="inspections.get(selected.id)"
        :probe="probes.get(selected.id)"
        :wasi="wasiReports.get(selected.id)"
        :wasi-loading="wasiLoading.has(selected.id)"
        :downloaded="engines.isDownloaded(selected.id)"
        :has-update="engines.hasUpdate(selected.id)"
        :downloading="engines.downloadingIds.has(selected.id)"
        :download-error="downloadErrors.get(selected.id) ?? ''"
        @download="downloadOne"
        @remove-download="removeOneDownload"
        @inspect="inspectEngine"
        @probe="runProbe"
        @stop-probe="stopProbe"
        @run-wasi="runServedWasi"
        @cancel-wasi="cancelServedWasi"
        @remove="removeUserEngine"
      />

      <Panel v-else>
        <div class="px-3 py-4 text-dense text-dim">Select an engine to view its details.</div>
      </Panel>
    </div>
  </div>
</template>
