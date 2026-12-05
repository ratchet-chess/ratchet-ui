<script setup lang="ts">
/**
 * Ratings: rates engines from local browser Games (tournaments and PGN files) and optionally
 * displays published static `ratings.json` lists (WCRL WASI or native cluster lists) side by side.
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import HelpTip from '../components/HelpTip.vue';
import PageHeader from '../components/PageHeader.vue';
import Panel from '../components/Panel.vue';
import Segmented from '../components/Segmented.vue';
import Tabs from '../components/Tabs.vue';
import { RULES_OPTIONS } from '../chess/game.ts';
import {
  ANCHOR_NAME,
  DEFAULT_ANCHOR,
  bookLabel,
  booksOf,
  controlLabel,
  controlsOf,
  rate,
} from '../ratings/list.ts';
import { opponentsOf, progressPlan, type ProgressPoint } from '../ratings/progress.ts';
import { publishedListToRatingList, type PublishedList } from '../ratings/published.ts';
import { ratingMarkdown, ratingText } from '../ratings/report.ts';
import { useEngines } from '../stores/engines.ts';
import { usePublishedRatings } from '../stores/published.ts';
import { useRatings } from '../stores/ratings.ts';
import { useSettings } from '../stores/settings.ts';
import { count, signed } from '../ui/format.ts';
import { useSplit } from '../ui/split.ts';
import { anchorFooterText, anchorSetSummary } from './ratings/anchor.ts';
import AnchorPicker from './ratings/AnchorPicker.vue';
import CollectionPicker from './ratings/CollectionPicker.vue';
import EnginePane from './ratings/EnginePane.vue';
import HeadToHeadTable from './ratings/HeadToHeadTable.vue';
import LeftOutPicker from './ratings/LeftOutPicker.vue';
import NamesPicker from './ratings/NamesPicker.vue';
import RatingTable from './ratings/RatingTable.vue';

const engines = useEngines();
const ratings = useRatings();
const published = usePublishedRatings();
const settings = useSettings();
const route = useRoute();
const router = useRouter();
onMounted(() => {
  void ratings.load();
  void engines.load();
  void published.load();
});

// ── source: local browser games vs published list ────────────────────────────
const source = ref<string>('local');
const divisionFilter = ref<number | null>(null);
const fileInput = ref<HTMLInputElement | null>(null);

const activePublished = computed<PublishedList | null>(() =>
  source.value === 'local' ? null : (published.lists.find((l) => l.id === source.value) ?? null),
);
watch(
  () => published.lists,
  (lists) => {
    if (source.value !== 'local' && !lists.some((l) => l.id === source.value)) {
      source.value = lists[0]?.id ?? 'local';
    }
  },
);
watch(activePublished, () => {
  divisionFilter.value = null;
});

async function onOpenRatingsFile(e: Event): Promise<void> {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  const ok = await published.openFile(file);
  if (ok && published.lists[0]) source.value = published.lists[0].id;
}

type Tab = 'list' | 'h2h';
const tab = computed<Tab>({
  get: () => (route.query['show'] === 'h2h' ? 'h2h' : 'list'),
  set: (t) => void router.replace({ query: t === 'list' ? {} : { show: t } }),
});

// ── local browser games ──────────────────────────────────────────────────────
const c960 = computed(() => ratings.rules === 'chess960');
/** the collections with games under the chosen rules, each holding only those games */
const ruled = computed(() => ratings.byRules[ratings.rules]);
/** how the chosen rules' scale is fixed */
const anchor = computed(() => settings.anchors[ratings.rules]);
const anchors = computed(() => ratings.anchorsOf(ratings.rules));
const counted = computed(() => ruled.value.filter((c) => ratings.counted(c)));
const picked = computed(() => new Set(counted.value.map((c) => c.id)));
const controls = computed(() => [...controlsOf(counted.value)].toSorted((a, b) => b[1] - a[1]));
const books = computed(() =>
  [...booksOf(counted.value, ratings.control)].toSorted((a, b) => b[1] - a[1]),
);
const mixedBooks = computed(() => ratings.book === null && books.value.length > 1);
watch(controls, (cs) => {
  if (ratings.control !== null && !cs.some(([key]) => key === ratings.control))
    ratings.control = null;
});
watch(books, (bs) => {
  if (ratings.book !== null && !bs.some(([key]) => key === ratings.book)) ratings.book = null;
});
const localList = computed(() =>
  rate(
    counted.value,
    {
      collections: picked.value,
      control: ratings.control,
      book: ratings.book,
      forfeits: ratings.forfeits,
      leftOut: ratings.leftOutOf(ratings.rules),
      names: ratings.names,
    },
    anchors.value,
  ),
);
const setSummary = computed(() => anchorSetSummary(anchor.value.set, localList.value));
/** the engines the local list shows, and those left out of it */
const engineNames = computed(() => [
  ...localList.value.rows.map((r) => r.name),
  ...settings.ratingsLeftOut,
]);
const anchorNames = computed(() => new Set(anchors.value.map((a) => a.name)));

// ── one engine's pane ───────────────────────────────────────────────────────
/** the engine open beside the list; null for none */
const selected = ref<string | null>(null);
watch(activePublished, (p) => {
  if (p) selected.value = null;
});
const split = useSplit();
const pane = ref<InstanceType<typeof EnginePane> | null>(null);
/** opens an engine, or closes it again; under the list, the pane scrolls into view */
async function select(name: string): Promise<void> {
  selected.value = selected.value === name ? null : name;
  if (selected.value === null || split.value) return;
  await nextTick();
  pane.value?.root?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
const selectedRow = computed(() =>
  selected.value === null ? undefined : localList.value.rows.find((r) => r.name === selected.value),
);
/** the counted collections, oldest change first, as Progress adds them */
const byDate = computed(() =>
  counted.value.toSorted((a, b) => a.collection.updated.localeCompare(b.collection.updated)),
);
/** what Progress fits: the engine's plan under the page's filters; null with no engine open */
const plan = computed(() =>
  selected.value === null
    ? null
    : progressPlan(
        byDate.value,
        {
          collections: picked.value,
          control: ratings.control,
          book: ratings.book,
          forfeits: ratings.forfeits,
          leftOut: ratings.leftOutOf(ratings.rules),
          names: ratings.names,
        },
        anchors.value,
        selected.value,
      ),
);
/** the points fitted so far; one fit a task, so the page stays responsive as the chart fills */
const progress = shallowRef<ProgressPoint[]>([]);
let progressToken = 0;
watch(
  plan,
  async (p) => {
    const mine = ++progressToken;
    progress.value = [];
    if (!p) return;
    for (let k = 0; k < p.ids.length; k++) {
      await new Promise((r) => {
        setTimeout(r, 0);
      });
      if (mine !== progressToken) return;
      progress.value = [...progress.value, p.at(k)];
    }
  },
  { immediate: true },
);
const opponents = computed(() =>
  selected.value === null ? [] : opponentsOf(localList.value.records, selected.value),
);
const collectionName = (id: string) =>
  counted.value.find((c) => c.id === id)?.collection.name ?? id;
const selectedRating = computed(() => {
  const r = selectedRow.value;
  if (!r) return '';
  const elo =
    localList.value.anchored && r.pool === 0 ? count(Math.round(r.elo)) : signed(r.elo, 0);
  return r.anchor && r.error === 0 ? elo : `${elo} ± ${count(Math.round(r.error))}`;
});
const anchorPresent = computed(() =>
  anchor.value.set.length > 0
    ? setSummary.value.active.length > 0
    : anchor.value.name !== null && localList.value.rows.some((r) => r.name === anchor.value.name),
);
const localAnchorFooter = computed(() =>
  anchorFooterText(
    anchors.value,
    localList.value,
    anchor.value.set.length === 0 && !anchorPresent.value ? anchor.value.name : null,
  ),
);

// ── unified active list (local or published) ─────────────────────────────────
const list = computed(() =>
  activePublished.value ? publishedListToRatingList(activePublished.value) : localList.value,
);
const hasRecords = computed(() =>
  activePublished.value ? (activePublished.value.records?.length ?? 0) > 0 : true,
);
watch(hasRecords, (has) => {
  if (!has && tab.value === 'h2h') tab.value = 'list';
});

const query = computed(() => ratings.search.trim().toLowerCase());
const rows = computed(() => {
  if (activePublished.value) {
    return activePublished.value.rows.filter(
      (r) =>
        r.games >= ratings.minGames &&
        (divisionFilter.value === null || r.division === divisionFilter.value) &&
        (!query.value || r.name.toLowerCase().includes(query.value)),
    );
  }
  return localList.value.rows.filter(
    (r) =>
      r.games >= ratings.minGames && (!query.value || r.name.toLowerCase().includes(query.value)),
  );
});
const unlisted = computed(() => list.value.rows.filter((r) => r.games < ratings.minGames).length);
const records = computed(() =>
  query.value
    ? list.value.records.filter(
        (m) => m.a.toLowerCase().includes(query.value) || m.b.toLowerCase().includes(query.value),
      )
    : list.value.records,
);
const sub = computed(() => {
  if (activePublished.value) {
    const p = activePublished.value;
    return `${p.name} · ${count(p.rows.length)} engines · ${count(p.games)} games · ${count(p.bundles)} ${p.bundles === 1 ? 'bundle' : 'bundles'}`;
  }
  return localList.value.rows.length
    ? `${count(localList.value.rows.length)} engines · ${count(localList.value.games)} games · ${count(picked.value.size)} collections`
    : '';
});

const publishedAnchorFooter = computed(() => {
  const p = activePublished.value;
  return p ? anchorFooterText(p.anchors, list.value) : '';
});

const viewTabs = computed(() => {
  const base: Array<{ key: 'list' | 'h2h'; name: string; count: number }> = [
    { key: 'list', name: 'Rating list', count: list.value.rows.length },
  ];
  if (hasRecords.value) {
    base.push({ key: 'h2h', name: 'Head to head', count: list.value.records.length });
  }
  return base;
});

function setMinGames(e: Event): void {
  const n = Number((e.target as HTMLInputElement).value);
  ratings.minGames = Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

// ── copy as text ─────────────────────────────────────────────────────────────
const notice = ref('');
let noticeTimer: ReturnType<typeof setTimeout> | undefined;
function tell(text: string): void {
  notice.value = text;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => (notice.value = ''), 4000);
}
onBeforeUnmount(() => clearTimeout(noticeTimer));
function heading(): string[] {
  const p = activePublished.value;
  if (p) {
    return [
      `${p.name} (${p.pool.toUpperCase()}): ${p.rows.length} engines, ${p.games} games, ${p.bundles} bundles`,
      `Protocol: ${p.protocol}`,
      `Anchor: ${publishedAnchorFooter.value}`,
      `Updated ${p.updated.slice(0, 10)}`,
    ];
  }
  const l = localList.value;
  const bookNote =
    ratings.book !== null
      ? ` · Book: ${bookLabel(ratings.book, ratings.rules)}`
      : mixedBooks.value
        ? ` · Books: mixed (${books.value.length})`
        : '';
  const anchorLine = !l.anchored
    ? 'Anchor: none; ratings average 0'
    : anchor.value.set.length > 0
      ? `Anchor set: ${setSummary.value.active.length} engines, mean ${Math.round(setSummary.value.mean ?? 0)} (${setSummary.value.active.map((a) => `${a.name}=${a.rating}`).join(', ')})`
      : `Anchor: ${anchor.value.name} at ${anchor.value.rating}`;
  return [
    `Ratings${c960.value ? ' (Chess960)' : ''}: ${l.rows.length} engines, ${l.games} games, ${picked.value.size} collections`,
    `Control: ${ratings.control === null ? 'every' : controlLabel(ratings.control)}${bookNote} · Forfeits: ${ratings.forfeits ? 'counted' : 'left out'}`,
    anchorLine,
    `ratchet-ui, ${new Date().toISOString().slice(0, 10)}`,
  ];
}
async function copy(markdown: boolean): Promise<void> {
  const text = markdown ? ratingMarkdown(list.value, heading()) : ratingText(list.value, heading());
  try {
    await navigator.clipboard.writeText(text);
    tell(markdown ? 'Markdown copied' : 'Copied');
  } catch (e) {
    tell(`Not copied: ${e instanceof Error ? e.message : String(e)}`);
  }
}
</script>

<template>
  <PageHeader title="Ratings" :sub="sub">
    <span v-if="notice" class="text-dense text-dim">{{ notice }}</span>
    <input
      v-model="ratings.search"
      type="search"
      placeholder="Search engines"
      class="field-sm w-44"
    />
    <input
      ref="fileInput"
      type="file"
      accept=".json,application/json"
      class="hidden"
      @change="onOpenRatingsFile"
    />
    <button
      type="button"
      class="btn"
      title="Open a published ratings.json file to preview it offline"
      @click="fileInput?.click()"
    >
      Open JSON…
    </button>
    <button class="btn" :disabled="!list.rows.length" @click="copy(false)">Copy</button>
    <button class="btn" :disabled="!list.rows.length" @click="copy(true)">Markdown</button>
  </PageHeader>

  <!-- ── source switcher when published ratings.json is available ────────── -->
  <div
    v-if="published.lists.length > 0"
    class="mb-2.5 flex flex-wrap items-center gap-1.5 rounded-md border border-line bg-panel px-2.5 py-1.5 text-dense"
  >
    <button
      type="button"
      class="cursor-pointer rounded px-2.5 py-1"
      :class="
        source === 'local'
          ? 'bg-selected font-medium text-text'
          : 'text-dim hover:bg-hover hover:text-text'
      "
      @click="source = 'local'"
    >
      Browser games
    </button>
    <button
      v-for="pl in published.lists"
      :key="pl.id"
      type="button"
      class="inline-flex cursor-pointer items-center gap-1.5 rounded px-2.5 py-1"
      :class="
        source === pl.id
          ? 'bg-selected font-medium text-text'
          : 'text-dim hover:bg-hover hover:text-text'
      "
      @click="source = pl.id"
    >
      <span>{{ pl.name }}</span>
      <span class="tag" :class="pl.pool === 'wasi' ? 'tone-accent' : 'tone-dim'">{{
        pl.pool === 'wasi' ? 'WASI' : 'Native'
      }}</span>
    </button>
    <span class="flex-1" />
    <span v-if="published.localName" class="inline-flex items-center gap-1 text-small text-dim">
      <span class="mono">{{ published.localName }}</span>
      <button
        type="button"
        class="btn-sm px-1"
        title="Close local ratings.json"
        @click="published.clearLocal()"
      >
        ✕
      </button>
    </span>
  </div>

  <!-- ── local browser filter bar ────────────────────────────────────────── -->
  <div
    v-if="!activePublished"
    class="mb-2.5 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md border border-line bg-panel px-2.5 py-2"
  >
    <Segmented
      v-if="ratings.hasChess960"
      v-model="ratings.rules"
      :options="RULES_OPTIONS"
      aria-label="rules"
    />
    <CollectionPicker
      :collections="ruled"
      :picked="picked"
      @set="(ids, on) => ratings.choose(ids, on)"
    />
    <span class="flex items-center gap-1.5">
      <LeftOutPicker
        v-model="settings.ratingsLeftOut"
        :names="engineNames"
        :anchors="anchorNames"
      />
      <NamesPicker v-model="settings.ratingsNames" :names="engineNames" />
      <HelpTip
        >Left out: engines whose games the fit leaves out, as a broken build's. Names: a PGN name
        read as another engine's, so two names of one engine rate as one. Both hold for every
        collection and for the ratings Tourneys reads; the anchor always counts.</HelpTip
      >
    </span>
    <select v-model="ratings.control" class="field-sm" aria-label="time control">
      <option :value="null">Every control</option>
      <option v-for="[key, n] in controls" :key="key" :value="key">
        {{ key ? controlLabel(key) : 'Unknown control' }} · {{ count(n) }}
      </option>
    </select>
    <select
      v-if="books.length > 1 || ratings.book !== null"
      v-model="ratings.book"
      class="field-sm max-w-48"
      aria-label="opening book"
    >
      <option :value="null">Every book</option>
      <option v-for="[key, n] in books" :key="key" :value="key">
        {{ bookLabel(key, ratings.rules) }} · {{ count(n) }}
      </option>
    </select>
    <label class="flex items-center gap-1.5 text-dense text-dim">
      Min games
      <input
        :value="ratings.minGames || ''"
        type="number"
        min="0"
        placeholder="0"
        class="field-sm no-spin num w-16 text-right"
        @input="setMinGames"
      />
    </label>
    <span class="flex items-center gap-1.5">
      <label class="flex items-center gap-1.5 text-dense">
        <input v-model="ratings.forfeits" type="checkbox" class="accent-accent" />
        Forfeits
      </label>
      <HelpTip
        >A game lost by a forfeit (on time, by an illegal move, a crash, or an engine that went
        silent) counts as a loss. Clear it to leave those games out.</HelpTip
      >
    </span>
    <span
      class="flex flex-1 items-center justify-end gap-1.5 text-dense whitespace-nowrap text-dim"
    >
      Anchor
      <AnchorPicker
        v-model:anchor-name="anchor.name"
        v-model:anchor-rating="anchor.rating"
        v-model:anchor-set="anchor.set"
        :list="localList"
        :engines="engines.list"
        :present="anchorPresent"
        :rules="ratings.rules"
      />
      <HelpTip side="left"
        >The anchor fixes the scale of the engines linked to it through games. Single mode holds one
        engine fixed (default {{ ANCHOR_NAME }} at
        {{ count(DEFAULT_ANCHOR[ratings.rules].rating) }},
        {{ c960 ? 'CCRL 40/2 FRC' : 'CCRL Blitz' }}). Set mode applies a rigid shift so the selected
        anchors preserve their mean reference rating without distorting fitted gaps.
        <template v-if="ratings.hasChess960"
          >Chess and Chess960 are rated apart, each with its own anchor.</template
        ></HelpTip
      >
    </span>
  </div>

  <!-- ── published list protocol & filter bar ────────────────────────────── -->
  <div
    v-else
    class="mb-2.5 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md border border-line bg-panel px-2.5 py-2 text-dense"
  >
    <span class="tag" :class="activePublished.pool === 'wasi' ? 'tone-accent' : 'tone-dim'">
      {{ activePublished.pool === 'wasi' ? 'WASI pool' : 'Native pool' }}
    </span>
    <span class="text-dim">{{ activePublished.protocol }}</span>
    <span v-if="activePublished.books.length > 0" class="text-small text-dim">
      Books: {{ activePublished.books.join(', ') }}
    </span>
    <span class="flex-1" />
    <select
      v-if="activePublished.divisions && activePublished.divisions.length > 0"
      v-model="divisionFilter"
      class="field-sm"
      aria-label="division filter"
    >
      <option :value="null">All divisions</option>
      <option v-for="d in activePublished.divisions" :key="d.index" :value="d.index">
        {{ d.name }} · {{ count(d.engines) }}
      </option>
    </select>
    <label class="flex items-center gap-1.5 text-dense text-dim">
      Min games
      <input
        :value="ratings.minGames || ''"
        type="number"
        min="0"
        placeholder="0"
        class="field-sm no-spin num w-16 text-right"
        @input="setMinGames"
      />
    </label>
    <span class="num text-small text-dim">Updated {{ activePublished.updated.slice(0, 10) }}</span>
  </div>

  <div v-if="published.error" class="mb-2.5 text-dense text-bad">{{ published.error }}</div>
  <div v-if="!activePublished && ratings.error" class="mb-2.5 text-dense text-bad">
    {{ ratings.error }}
  </div>

  <Panel v-if="!activePublished && ratings.loading && !ratings.collections.length">
    <div class="px-3 py-4 text-dense text-dim">Loading…</div>
  </Panel>
  <Panel v-else-if="!list.rows.length">
    <div class="px-3 py-6 text-center text-dense text-dim">
      <p v-if="!activePublished && !ratings.collections.length">
        No games to rate. Ratings reads the games in
        <RouterLink to="/games" class="text-accent">Games</RouterLink>: a tournament's, or a PGN
        file opened there.
      </p>
      <p v-else>No games match the filters.</p>
    </div>
  </Panel>
  <template v-else>
    <Tabs v-model="tab" :tabs="viewTabs" />
    <div
      class="grid items-start gap-3"
      :class="
        selected !== null && tab === 'list' && !activePublished
          ? '@split/main:grid-cols-[minmax(0,1fr)_minmax(320px,420px)]'
          : ''
      "
    >
      <Panel class="min-w-0">
        <template v-if="tab === 'list'">
          <RatingTable
            :list="list"
            :rows="rows"
            :selected="selected"
            :opens="!activePublished"
            @select="(n) => void select(n)"
          />
          <div
            class="flex flex-wrap gap-x-3 border-t border-line px-2.5 py-1.5 text-small text-dim"
          >
            <span v-if="query">{{ count(rows.length) }} match “{{ ratings.search.trim() }}”</span>
            <span v-if="unlisted"
              >{{ count(unlisted) }} with fewer than {{ count(ratings.minGames) }} games not listed;
              their games still count</span
            >
            <span v-if="!activePublished && mixedBooks" class="inline-flex items-center gap-1">
              <span>Mixed books ({{ count(books.length) }})</span>
              <HelpTip>
                Selected collections use {{ count(books.length) }} different opening books. Filter
                by book above to isolate one book's draw rate and sharpness.
              </HelpTip>
            </span>
            <span v-if="activePublished && activePublished.contributors" class="num">
              {{ count(activePublished.contributors) }}
              {{ activePublished.contributors === 1 ? 'contributor' : 'contributors' }}
            </span>
            <span class="flex-1" />
            <span>{{ activePublished ? publishedAnchorFooter : localAnchorFooter }}</span>
          </div>
        </template>
        <HeadToHeadTable v-else :records="records" />
      </Panel>
      <EnginePane
        v-if="selected !== null && tab === 'list' && !activePublished"
        ref="pane"
        :name="selected"
        :row="selectedRow"
        :rating="selectedRating"
        :points="progress"
        :slots="plan?.ids.length ?? 0"
        :collection-name="collectionName"
        :opponents="opponents"
        @close="selected = null"
      />
    </div>
  </template>
</template>
