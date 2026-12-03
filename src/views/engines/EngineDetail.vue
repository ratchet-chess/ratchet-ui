<script setup lang="ts">
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  Play,
  RotateCw,
  Search,
  Square,
  Trash2,
} from '@lucide/vue';
import { computed, ref, useId, watch } from 'vue';
import Panel from '../../components/Panel.vue';
import Segmented from '../../components/Segmented.vue';
import {
  engineCapabilities,
  hasFullInspection,
  type EngineInspection,
  type EngineProbe,
  type WasiCheckReport,
} from '../../engine/cache.ts';
import type { Info } from '../../engine/info.ts';
import { IN_BROWSER_SOURCE, type ServedEngine } from '../../engine/manifest.ts';
import {
  buildBasisLabel,
  cpwUrl,
  evalTypeLabel,
  evalTypeOf,
  kindLabel,
} from '../../engine/meta.ts';
import { engineResults, type ProbeSuite } from '../../engine/options.ts';
import { inputMode } from '../../engine/uci.ts';
import { useTournaments } from '../../stores/tournaments.ts';
import { bytes, count, sentence, thousands } from '../../ui/format.ts';
import { formatShort } from '../tourneys/show.ts';
import { canSpawnBrowserThreads } from '../../../vendor/uci-over-wasi/check-browser.ts';
import EngineHistory from './EngineHistory.vue';
import WasiChecker from './WasiChecker.vue';

// ── props and emits ─────────────────────────────────────────────────────────

const props = defineProps<{
  engine: ServedEngine;
  inspection: EngineInspection | undefined;
  probe: EngineProbe | undefined;
  wasi: WasiCheckReport | undefined;
  wasiLoading: boolean;
  downloaded: boolean;
  hasUpdate: boolean;
  downloading: boolean;
  downloadError: string;
}>();

const emit = defineEmits<{
  download: [engine: ServedEngine];
  removeDownload: [engine: ServedEngine];
  inspect: [engine: ServedEngine];
  probe: [engine: ServedEngine, suite: ProbeSuite, depth: number];
  stopProbe: [engine: ServedEngine];
  runWasi: [engine: ServedEngine];
  cancelWasi: [engine: ServedEngine];
  remove: [engine: ServedEngine];
}>();

// ── metadata ────────────────────────────────────────────────────────────────

const mode = inputMode();
const threadsOk = canSpawnBrowserThreads();
const copied = ref(false);
let copyTimer: ReturnType<typeof setTimeout> | undefined;

const evalType = computed(() => evalTypeOf(props.engine));
const hasDualLicense = computed(
  () =>
    Boolean(props.engine.meta?.originalLicense) &&
    props.engine.meta?.originalLicense !== props.engine.license,
);

const authorsLine = computed(() => {
  const m = props.engine.meta;
  if (!m) return '';
  const names = m.originalAuthors.join(', ');
  return m.affiliation ? `${names} · ${m.affiliation}` : names;
});

async function copySha(): Promise<void> {
  try {
    await navigator.clipboard.writeText(props.engine.sha256);
    copied.value = true;
    clearTimeout(copyTimer);
    copyTimer = setTimeout(() => {
      copied.value = false;
    }, 1500);
  } catch {
    // clipboard unavailable in insecure context
  }
}

// ── UCI options ─────────────────────────────────────────────────────────────

/** UCI options table opens rolled up on page load and on engine switch, matching EngineHistory.vue. */
const uciExpanded = ref(false);
const uciOptionsId = useId();

const caps = computed(() => engineCapabilities(props.inspection));
const fullInspection = computed(() => hasFullInspection(props.inspection));
const hasUciOptions = computed(() => (props.inspection?.options.length ?? 0) > 0);
const uciOptionsLabel = computed(() => {
  const n = props.inspection?.options.length ?? 0;
  return n === 1 ? '1 option' : `${count(n)} options`;
});
/** Vue's HTMLAttributes['hidden'] types boolean/string, with until-found keeping options findable via Ctrl+F. */
const uciOptionsHidden = computed<boolean | 'until-found'>(() =>
  uciExpanded.value ? false : 'until-found',
);
const uciPanelNote = computed(() => {
  if (props.inspection?.state === 'done') {
    return props.inspection.source === 'manifest' ? 'from manifest' : 'in browser';
  }
  return 'on demand';
});

// ── speed probe ─────────────────────────────────────────────────────────────

const DEFAULT_DEPTHS = [8, 10, 12, 14, 16];
const SUITE_OPTIONS = [
  { value: 'startpos' as const, label: 'Startpos' },
  { value: 'three' as const, label: '3 positions' },
];

const probeDepths = computed(() => props.engine.meta?.probe?.depths ?? DEFAULT_DEPTHS);
const defaultProbeDepth = computed(() => props.engine.meta?.probe?.defaultDepth ?? 12);

const suite = ref<ProbeSuite>(props.probe?.suite ?? 'startpos');
const depth = ref(props.probe?.depth ?? defaultProbeDepth.value);

watch(
  () => props.engine.id,
  () => {
    uciExpanded.value = false;
    if (props.probe) {
      suite.value = props.probe.suite;
      depth.value = props.probe.depth;
    } else {
      depth.value = defaultProbeDepth.value;
    }
  },
);

const probeBusy = computed(
  () => props.probe?.state === 'starting' || props.probe?.state === 'running',
);

const probeTotals = computed(() => {
  const p = props.probe;
  if (!p) return null;
  let nodes = 0;
  let ms = 0;
  let done = 0;
  for (const r of p.rows) {
    if (r.state === 'done' && r.nodes !== null && r.elapsedMs !== null) {
      nodes += r.nodes;
      ms += r.elapsedMs;
      done++;
    }
  }
  if (done === 0) return null;
  const nps = ms > 0 ? Math.round((nodes * 1000) / ms) : 0;
  return { nodes, ms, nps, done, total: p.rows.length };
});

const scoreText = (i: Info | null) =>
  i === null ? '—' : i.mate !== undefined ? `mate ${i.mate}` : `${((i.cp ?? 0) / 100).toFixed(2)}`;
const kn = (n: number | null | undefined) => (n === null || n === undefined ? '—' : thousands(n));

// ── local tournaments ───────────────────────────────────────────────────────

const tournaments = useTournaments();
const results = computed(() => engineResults(props.engine.id, tournaments.items));
const pctText = (v: number | null) => (v === null ? '—' : `${v.toFixed(1)}%`);
</script>

<template>
  <div class="min-w-0">
    <!-- ── Metadata ──────────────────────────────────────────────────────── -->
    <Panel title="Engine" :note="engine.id">
      <div class="flex flex-wrap items-center gap-2 border-b border-row px-3 py-2">
        <span class="text-title font-semibold text-text">
          {{ engine.version ? `${engine.name} ${engine.version}` : engine.name }}
        </span>
        <span
          v-if="engine.meta"
          class="tag"
          :class="engine.meta.kind === 'release' ? 'tone-accent' : 'tone-dim'"
        >
          {{ kindLabel(engine.meta.kind) }}
        </span>
        <span
          v-if="engine.meta && engine.meta.kind !== 'release' && engine.meta.historical"
          class="tag tone-accent"
        >
          Historical
        </span>
        <span v-if="evalType" class="tag tone-dim">{{ evalTypeLabel(evalType) }}</span>
        <span
          v-if="engine.meta?.protocol === 'xboard'"
          class="tag tone-dim"
          title="The engine speaks XBoard; its module speaks UCI through the XBoard shim"
        >
          XBoard
        </span>
        <span
          v-if="engine.meta?.knownIssues?.length"
          class="tag tone-warn"
          :title="engine.meta.knownIssues.map((issue) => issue.replaceAll('`', '')).join('\n')"
        >
          Known issues
        </span>
        <span v-if="engine.meta" class="tag tone-dim">{{ engine.meta.year }}</span>
        <span v-if="engine.source === IN_BROWSER_SOURCE" class="tag tone-accent">Uploaded</span>
        <span v-else-if="engine.source === 'local'" class="tag tone-dim">Local</span>
        <div class="ml-auto flex items-center gap-1.5">
          <template v-if="engine.source !== IN_BROWSER_SOURCE">
            <button
              v-if="downloaded"
              type="button"
              class="btn-sm"
              title="Remove downloaded .wasm from browser storage"
              @click="emit('removeDownload', engine)"
            >
              Remove download
            </button>
            <template v-else-if="hasUpdate">
              <button
                type="button"
                class="btn-sm tone-warn"
                :disabled="downloading"
                title="Download the newer .wasm build from the manifest and replace the outdated copy"
                @click="emit('download', engine)"
              >
                <Download :size="12" />
                {{
                  downloading
                    ? 'Updating…'
                    : engine.bytes !== null
                      ? `Update (${bytes(engine.bytes)})`
                      : 'Update'
                }}
              </button>
              <button
                type="button"
                class="btn-sm"
                :disabled="downloading"
                title="Remove the outdated .wasm copy from browser storage"
                @click="emit('removeDownload', engine)"
              >
                Remove old
              </button>
            </template>
            <button
              v-else
              type="button"
              class="btn-sm"
              :disabled="downloading"
              title="Download this .wasm build into browser storage for offline use"
              @click="emit('download', engine)"
            >
              <Download :size="12" />
              {{
                downloading
                  ? 'Downloading…'
                  : engine.bytes !== null
                    ? `Download (${bytes(engine.bytes)})`
                    : 'Download'
              }}
            </button>
          </template>
          <RouterLink :to="{ path: '/play', query: { black: engine.id } }" class="btn-sm">
            Play
          </RouterLink>
          <button
            v-if="engine.source === IN_BROWSER_SOURCE"
            class="btn-sm"
            title="Remove from browser"
            @click="emit('remove', engine)"
          >
            <Trash2 :size="12" /> Remove
          </button>
        </div>
      </div>

      <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 px-3 py-2 text-dense">
        <dt class="text-dim">File</dt>
        <dd class="text-text">
          <span class="mono">{{ engine.wasm }}</span>
          <span
            v-if="engine.bytes !== null"
            class="num text-dim"
            :title="`${count(engine.bytes)} bytes`"
          >
            · {{ bytes(engine.bytes) }}
          </span>
        </dd>
        <dt class="text-dim">Library</dt>
        <dd class="text-text">
          <template v-if="engine.source === IN_BROWSER_SOURCE">
            Uploaded <span class="text-dim">· stored in browser (included in backups)</span>
          </template>
          <template v-else-if="downloaded">
            <span class="text-good">Downloaded</span>
            <span class="text-dim"> · ready offline (excluded from backups)</span>
          </template>
          <template v-else-if="hasUpdate">
            <span class="text-warn">Update available</span>
            <span class="text-dim"> · newer build in manifest replaces stored copy</span>
          </template>
          <template v-else>
            <span class="text-dim">
              Not downloaded · downloads automatically on Play or Tourneys
            </span>
          </template>
          <div v-if="downloadError" class="mt-0.5 text-small text-bad">{{ downloadError }}</div>
        </dd>
        <dt class="text-dim">Source</dt>
        <dd class="text-text">
          {{ engine.source === IN_BROWSER_SOURCE ? 'Uploaded' : engine.source }}
        </dd>
        <dt class="text-dim">{{ hasDualLicense ? 'Build license' : 'License' }}</dt>
        <dd class="text-text">
          {{ engine.license ?? '—' }}
          <span
            v-if="engine.meta?.buildBasis === 'written-from-record'"
            class="text-small text-dim"
          >
            · written from record
          </span>
        </dd>
        <dt class="text-dim">SHA-256</dt>
        <dd class="flex min-w-0 items-center gap-2">
          <span class="mono truncate text-small text-dim" :title="engine.sha256">
            {{ engine.sha256 }}
          </span>
          <button class="btn-sm shrink-0" title="Copy SHA-256" @click="copySha">
            <Check v-if="copied" :size="12" />
            <Copy v-else :size="12" />
            {{ copied ? 'Copied' : 'Copy' }}
          </button>
        </dd>
        <dt class="text-dim">Browser</dt>
        <dd class="text-small text-dim">
          input <span class="text-text">{{ mode }}</span> · threads
          <span class="text-text">{{ threadsOk ? 'available' : 'unavailable' }}</span>
        </dd>

        <template v-if="engine.meta">
          <div class="subhead col-span-2 mt-1.5 flex items-center gap-2 border-t border-row pt-1.5">
            <span>{{
              engine.meta.kind === 'release' ? 'Original program' : 'Upstream engine'
            }}</span>
            <span
              class="tag"
              :class="engine.meta.buildBasis === 'written-from-record' ? 'tone-warn' : 'tone-dim'"
            >
              {{ buildBasisLabel(engine.meta.buildBasis) }}
            </span>
          </div>

          <dt class="text-dim">Released</dt>
          <dd class="text-text">
            <span class="num">{{ engine.meta.date }}</span>
            <span v-if="engine.meta.originalLanguage" class="text-dim">
              · {{ engine.meta.originalLanguage }}
            </span>
            <template v-if="engine.meta.cpwPage">
              ·
              <a
                :href="cpwUrl(engine.meta.cpwPage)"
                target="_blank"
                rel="noopener"
                class="text-accent hover:underline"
                >CPW</a
              >
            </template>
          </dd>

          <dt class="text-dim">Original by</dt>
          <dd class="text-text">{{ authorsLine }}</dd>

          <dt v-if="engine.meta.sources.length > 0" class="text-dim">Original source</dt>
          <dd
            v-if="engine.meta.sources.length > 0"
            class="flex flex-wrap items-baseline gap-x-3 gap-y-0.5"
          >
            <span
              v-for="s in engine.meta.sources"
              :key="s.url"
              class="inline-flex items-baseline gap-1 text-small"
            >
              <a :href="s.url" target="_blank" rel="noopener" class="text-accent hover:underline">{{
                s.label
              }}</a>
              <span v-if="s.sha256" class="mono text-label text-dim">
                (sha256 {{ s.sha256.slice(0, 8) }}…)
              </span>
              <span v-else-if="s.commit" class="mono text-label text-dim">
                (commit {{ s.commit.slice(0, 8) }})
              </span>
              <span v-else-if="s.note" class="text-label text-dim">({{ s.note }})</span>
            </span>
          </dd>

          <dt v-if="hasDualLicense" class="text-dim">Original license</dt>
          <dd v-if="hasDualLicense" class="text-text">
            <span>{{ engine.meta.originalLicense }}</span>
            <span v-if="engine.meta.originalLicenseNote" class="text-small text-dim">
              · {{ engine.meta.originalLicenseNote }}
            </span>
          </dd>

          <dt v-if="engine.meta.fidelity" class="text-dim">Fidelity</dt>
          <dd v-if="engine.meta.fidelity" class="flex flex-wrap items-center gap-1.5 text-text">
            <span class="tag tone-good">{{ sentence(engine.meta.fidelity.status) }}</span>
            <span>{{ engine.meta.fidelity.headline }}</span>
          </dd>

          <dt v-if="engine.meta.knownIssues?.length" class="text-dim">Known issues</dt>
          <dd v-if="engine.meta.knownIssues?.length" class="text-text">
            <ul class="space-y-1">
              <li v-for="issue in engine.meta.knownIssues" :key="issue">
                <!-- a backtick span in an issue is a protocol literal -->
                <template v-for="(part, i) in issue.split('`')" :key="i">
                  <code v-if="i % 2" class="mono text-small">{{ part }}</code>
                  <template v-else>{{ part }}</template>
                </template>
              </li>
            </ul>
          </dd>
        </template>
      </dl>
    </Panel>

    <EngineHistory v-if="engine.meta" :engine="engine" :meta="engine.meta" />

    <!-- ── UCI options ───────────────────────────────────────────────────── -->
    <Panel title="UCI" :note="uciPanelNote">
      <div
        v-if="!inspection"
        class="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-dense text-dim"
      >
        <span>Start this engine once to read its identity, UCI options, and search probes.</span>
        <button class="btn-sm" @click="emit('inspect', engine)">
          <Search :size="12" /> Inspect
        </button>
      </div>
      <div v-else-if="inspection.state === 'loading'" class="px-3 py-2.5 text-dense text-dim">
        Loading Worker, reading UCI options, and running capability probes…
      </div>
      <div
        v-else-if="inspection.state === 'failed'"
        class="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-dense text-bad"
      >
        <span>{{ inspection.error }}</span>
        <button class="btn-sm" @click="emit('inspect', engine)">Retry</button>
      </div>
      <template v-else>
        <div
          class="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-row px-3 py-1.5 text-dense"
          :class="hasUciOptions ? 'cursor-pointer hover:bg-hover' : ''"
          @click="hasUciOptions && (uciExpanded = !uciExpanded)"
        >
          <button
            v-if="hasUciOptions"
            type="button"
            class="-ml-1 inline-flex items-center text-dim hover:text-text"
            :title="uciExpanded ? 'Collapse UCI options' : 'Expand UCI options'"
            :aria-expanded="uciExpanded"
            :aria-controls="uciOptionsId"
            @click.stop="uciExpanded = !uciExpanded"
          >
            <ChevronDown v-if="uciExpanded" :size="14" />
            <ChevronRight v-else :size="14" />
          </button>
          <span>
            <span class="text-dim">Name:</span>
            <span class="num ml-1 text-text">{{ inspection.idName || '—' }}</span>
          </span>
          <span>
            <span class="text-dim">Author:</span>
            <span class="num ml-1 text-text">{{ inspection.idAuthor || '—' }}</span>
          </span>
          <span v-if="inspection.startMs !== null" class="num text-small text-dim">
            ready in {{ Math.round(inspection.startMs) }} ms
          </span>
          <button
            type="button"
            class="btn-sm ml-auto"
            title="Run live UCI handshake and capability probes in this browser without saving the .wasm to downloads"
            @click.stop="emit('inspect', engine)"
          >
            <RotateCw :size="12" />
            {{ inspection.source === 'manifest' ? 'Inspect in browser' : 'Re-inspect' }}
          </button>
        </div>

        <div
          class="flex flex-wrap items-center gap-x-3 gap-y-1.5 bg-panel2 px-3 py-1.5 text-small"
          :class="[
            hasUciOptions && uciExpanded ? 'border-b border-row' : 'rounded-b-md',
            hasUciOptions ? 'cursor-pointer hover:bg-hover' : '',
          ]"
          @click="hasUciOptions && (uciExpanded = !uciExpanded)"
        >
          <template v-if="fullInspection">
            <span
              v-if="inspection.nodesProbe"
              class="inline-flex items-center gap-1.5"
              :title="inspection.nodesProbe.detail || undefined"
            >
              <span
                class="tag"
                :class="inspection.nodesProbe.status === 'pass' ? 'tone-good' : 'tone-warn'"
              >
                go nodes · {{ inspection.nodesProbe.status === 'pass' ? 'Pass' : 'Fail' }}
              </span>
              <span v-if="inspection.nodesProbe.detail" class="num text-dim">
                {{ inspection.nodesProbe.detail }}
              </span>
            </span>
            <span
              v-if="inspection.clockProbe"
              class="inline-flex items-center gap-1.5"
              :title="inspection.clockProbe.detail || undefined"
            >
              <span
                class="tag"
                :class="inspection.clockProbe.status === 'pass' ? 'tone-good' : 'tone-bad'"
              >
                Clock · {{ inspection.clockProbe.status === 'pass' ? 'Pass' : 'Fail' }}
              </span>
              <span v-if="inspection.clockProbe.detail" class="num text-dim">
                {{ inspection.clockProbe.detail }}
              </span>
            </span>
            <span
              v-if="caps.reportsNps !== null"
              class="tag"
              :class="caps.reportsNps ? 'tone-good' : 'tone-warn'"
              :title="
                caps.reportsNps
                  ? 'Emits info nps telemetry used by passive speed-drift checks'
                  : 'No info nps reported during timed search; passive drift detection cannot measure this engine'
              "
            >
              {{ caps.reportsNps ? 'Reports NPS' : 'No NPS' }}
            </span>
            <span
              v-if="inspection.chess960Probe"
              class="inline-flex items-center gap-1.5"
              :title="inspection.chess960Probe.detail || undefined"
            >
              <span
                class="tag"
                :class="inspection.chess960Probe.status === 'pass' ? 'tone-good' : 'tone-warn'"
              >
                Chess960 · {{ inspection.chess960Probe.status === 'pass' ? 'Pass' : 'Fail' }}
              </span>
              <span v-if="inspection.chess960Probe.detail" class="num text-dim">
                {{ inspection.chess960Probe.detail }}
              </span>
            </span>
          </template>
          <span v-else class="text-dim">
            Capability probes (<span class="mono">go nodes</span>, timed search, Chess960) not yet
            run — click Re-inspect.
          </span>
          <span
            v-if="hasUciOptions"
            class="num ml-auto"
            :class="uciExpanded ? 'text-dim' : 'text-accent'"
          >
            {{ uciExpanded ? uciOptionsLabel : `Expand ${uciOptionsLabel}` }}
          </span>
          <span v-else class="ml-auto text-dim">No UCI options</span>
        </div>

        <div
          v-if="hasUciOptions"
          :id="uciOptionsId"
          :hidden="uciOptionsHidden"
          @beforematch="uciExpanded = true"
        >
          <div class="overflow-x-auto">
            <table class="w-full border-collapse text-dense">
              <thead>
                <tr class="text-left text-small text-dim">
                  <th class="th">option</th>
                  <th class="th">type</th>
                  <th class="th">default</th>
                  <th class="th">range</th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="opt in inspection.options"
                  :key="opt.name"
                  class="border-b border-row last:border-0"
                >
                  <td class="num px-2 py-1 whitespace-nowrap text-text">{{ opt.name }}</td>
                  <td class="num px-2 py-1 whitespace-nowrap text-dim">{{ opt.type }}</td>
                  <td class="num px-2 py-1 whitespace-nowrap text-text">
                    {{ opt.defaultValue || '—' }}
                  </td>
                  <td class="num px-2 py-1 text-dim">{{ opt.range || '—' }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </template>
    </Panel>

    <!-- ── Speed probe ───────────────────────────────────────────────────── -->
    <Panel
      title="Speed probe"
      :note="engine.source !== IN_BROWSER_SOURCE && !downloaded ? 'downloads build if needed' : ''"
    >
      <div
        class="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-row px-3 py-2 text-dense"
      >
        <Segmented v-model="suite" size="sm" :options="SUITE_OPTIONS" :disabled="probeBusy" />

        <label class="text-dim">
          Depth
          <select v-model.number="depth" class="field-sm num ml-1" :disabled="probeBusy">
            <option v-for="d in probeDepths" :key="d" :value="d">{{ d }}</option>
          </select>
        </label>
        <span
          v-if="engine.meta?.probe && engine.meta.probe.defaultDepth < 12"
          class="text-label text-dim"
        >
          scaled for {{ engine.meta.year }} {{ engine.meta.kind }}
        </span>

        <div class="ml-auto flex items-center gap-1.5">
          <button v-if="probeBusy" class="btn-sm" @click="emit('stopProbe', engine)">
            <Square :size="12" /> Stop
          </button>
          <button v-else class="btn-sm" @click="emit('probe', engine, suite, depth)">
            <Play :size="12" /> Run
          </button>
        </div>
      </div>

      <div v-if="!probe" class="px-3 py-2.5 text-dense text-dim">
        Run a fixed-depth search in browser to measure speed on this device.
      </div>
      <template v-else>
        <div
          v-if="probe.state === 'failed'"
          class="border-b border-row px-3 py-2 text-dense text-bad last:border-0"
        >
          {{ probe.error }}
        </div>
        <div
          v-if="probeTotals || probe.startMs !== null || probe.state === 'stopped'"
          class="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-row px-3 py-1.5 text-small text-dim"
        >
          <span v-if="probe.state === 'starting'">Starting Worker…</span>
          <span v-if="probe.startMs !== null" class="num">
            ready in {{ Math.round(probe.startMs) }} ms
          </span>
          <span v-if="probeTotals" class="num">
            total <span class="text-text">{{ count(probeTotals.nodes) }}</span> nodes ·
            <span class="text-text">{{ kn(probeTotals.nps) }} nps</span> ·
            {{ Math.round(probeTotals.ms) }} ms
          </span>
          <span v-if="probe.state === 'stopped'" class="tag tone-warn ml-auto">Stopped</span>
        </div>

        <div v-if="probe.rows.length > 0" class="overflow-x-auto">
          <table class="w-full border-collapse text-dense">
            <thead>
              <tr class="text-left text-small text-dim">
                <th class="th">position</th>
                <th class="th text-right">depth</th>
                <th class="th text-right">score</th>
                <th class="th text-right">nodes</th>
                <th class="th text-right">nps</th>
                <th class="th text-right">bestmove</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="r in probe.rows" :key="r.label" class="border-b border-row last:border-0">
                <td class="px-2 py-1.5 whitespace-nowrap text-text">{{ r.label }}</td>
                <td class="num px-2 py-1.5 text-right text-dim">
                  {{ r.last?.depth ?? (r.state === 'running' ? '…' : '—') }}
                </td>
                <td class="num px-2 py-1.5 text-right text-dim">{{ scoreText(r.last) }}</td>
                <td class="num px-2 py-1.5 text-right text-dim">
                  {{ kn(r.nodes ?? r.last?.nodes) }}
                </td>
                <td class="num px-2 py-1.5 text-right text-dim">
                  {{
                    r.state === 'done' && r.nodes !== null && r.elapsedMs
                      ? kn(Math.round((r.nodes * 1000) / r.elapsedMs))
                      : kn(r.last?.nps)
                  }}
                </td>
                <td
                  class="num px-2 py-1.5 text-right whitespace-nowrap"
                  :class="r.best ? 'text-good' : 'text-dim'"
                >
                  {{ r.best || (r.state === 'running' ? 'searching…' : '—') }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>
    </Panel>

    <!-- ── WASI check ────────────────────────────────────────────────────── -->
    <WasiChecker
      mode="served"
      :target-key="engine.id"
      title="WASI check"
      note="on demand"
      :report="wasi"
      :loading="wasiLoading"
      @run="emit('runWasi', engine)"
      @cancel="emit('cancelWasi', engine)"
    />

    <!-- ── Local tournaments ─────────────────────────────────────────────── -->
    <Panel title="Local tournaments" note="in browser">
      <div v-if="results.tournaments.length === 0" class="px-3 py-2.5 text-dense text-dim">
        No local tournaments played with this engine yet.
      </div>
      <template v-else>
        <div
          class="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-row px-3 py-1.5 text-small text-dim"
        >
          <span class="num"> <span class="text-text">{{ count(results.games) }}</span> games </span>
          <span class="num">
            <span class="text-good">+{{ results.wins }}</span>
            <span class="mx-1">={{ results.draws }}</span>
            <span class="text-bad">−{{ results.losses }}</span>
          </span>
          <span class="num text-text">{{ pctText(results.scorePct) }}</span>
        </div>
        <div class="overflow-x-auto">
          <table class="w-full border-collapse text-dense">
            <thead>
              <tr class="text-left text-small text-dim">
                <th class="th">tournament</th>
                <th class="th">format</th>
                <th class="th text-right">W-D-L</th>
                <th class="th text-right">score</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="t in results.tournaments"
                :key="t.id"
                class="border-b border-row last:border-0"
              >
                <td class="px-2 py-1.5">
                  <RouterLink :to="`/tournaments/${t.id}`" class="text-accent hover:underline">
                    {{ t.name }}
                  </RouterLink>
                </td>
                <td class="num px-2 py-1.5 whitespace-nowrap text-dim">
                  {{ formatShort(t.format) }}
                </td>
                <td class="num px-2 py-1.5 text-right whitespace-nowrap text-dim">
                  {{ t.wins }}-{{ t.draws }}-{{ t.losses }}
                </td>
                <td class="num px-2 py-1.5 text-right whitespace-nowrap text-text">
                  {{ pctText(t.scorePct) }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>
    </Panel>
  </div>
</template>
