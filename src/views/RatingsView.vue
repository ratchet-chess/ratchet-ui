<script setup lang="ts">
/**
 * Ratings: every engine rated from the games in Games, a tournament's or a PGN file's, with no
 * manager. Filters in one bar; the rating list, or head-to-head records, below.
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import HelpTip from '../components/HelpTip.vue';
import PageHeader from '../components/PageHeader.vue';
import Panel from '../components/Panel.vue';
import Tabs from '../components/Tabs.vue';
import {
  ANCHOR_NAME,
  ANCHOR_RATING,
  bookLabel,
  booksOf,
  controlLabel,
  controlsOf,
  rate,
} from '../ratings/list.ts';
import { ratingMarkdown, ratingText } from '../ratings/report.ts';
import { useEngines } from '../stores/engines.ts';
import { useRatings } from '../stores/ratings.ts';
import { useSettings } from '../stores/settings.ts';
import { count } from '../ui/format.ts';
import { anchorSetSummary } from './ratings/anchor.ts';
import AnchorPicker from './ratings/AnchorPicker.vue';
import CollectionPicker from './ratings/CollectionPicker.vue';
import HeadToHeadTable from './ratings/HeadToHeadTable.vue';
import RatingTable from './ratings/RatingTable.vue';

const engines = useEngines();
const ratings = useRatings();
const settings = useSettings();
const route = useRoute();
const router = useRouter();
onMounted(() => {
  void ratings.load();
  void engines.load();
});

type Tab = 'list' | 'h2h';
const tab = computed<Tab>({
  get: () => (route.query['show'] === 'h2h' ? 'h2h' : 'list'),
  set: (t) => void router.replace({ query: t === 'list' ? {} : { show: t } }),
});

// ── what counts ──────────────────────────────────────────────────────────────
const counted = computed(() => ratings.collections.filter((c) => ratings.counted(c)));
const picked = computed(() => new Set(counted.value.map((c) => c.id)));
const controls = computed(() => [...controlsOf(counted.value)].toSorted((a, b) => b[1] - a[1]));
const books = computed(() => [...booksOf(counted.value)].toSorted((a, b) => b[1] - a[1]));
const mixedBooks = computed(() => ratings.book === null && books.value.length > 1);
// a control or book no counted collection has any more stops filtering
watch(controls, (cs) => {
  if (ratings.control !== null && !cs.some(([key]) => key === ratings.control))
    ratings.control = null;
});
watch(books, (bs) => {
  if (ratings.book !== null && !bs.some(([key]) => key === ratings.book)) ratings.book = null;
});
const list = computed(() =>
  rate(
    counted.value,
    {
      collections: picked.value,
      control: ratings.control,
      book: ratings.book,
      forfeits: ratings.forfeits,
    },
    ratings.activeAnchors,
  ),
);
const setSummary = computed(() => anchorSetSummary(settings.anchorSet, list.value));
const anchorPresent = computed(() =>
  settings.anchorSet.length > 0
    ? setSummary.value.active.length > 0
    : settings.anchorName !== null && list.value.rows.some((r) => r.name === settings.anchorName),
);
const anchorFooter = computed(() => {
  if (settings.anchorSet.length > 0) {
    const active = setSummary.value.active;
    if (active.length === 0) return 'No selected anchors in these games · ratings average 0';
    if (active.length === 1 && active[0]) {
      const a = active[0];
      return settings.anchorSet.length > 1
        ? `${a.name} held at ${count(a.rating)} (1/${count(settings.anchorSet.length)} anchors active)`
        : `${a.name} held at ${count(a.rating)}`;
    }
    const mean = Math.round(setSummary.value.mean ?? 0);
    const ratio =
      active.length < settings.anchorSet.length
        ? `${count(active.length)}/${count(settings.anchorSet.length)} anchors`
        : `${count(active.length)} anchors`;
    return `${ratio} · mean held at ${count(mean)}`;
  }
  if (list.value.anchored) {
    return `${settings.anchorName} held at ${count(settings.anchorRating ?? 0)}`;
  }
  if (settings.anchorName !== null && !anchorPresent.value) {
    return `${settings.anchorName} not in these games · ratings average 0`;
  }
  return 'Ratings average 0';
});

// ── what shows ───────────────────────────────────────────────────────────────
const query = computed(() => ratings.search.trim().toLowerCase());
const rows = computed(() =>
  list.value.rows.filter(
    (r) =>
      r.games >= ratings.minGames && (!query.value || r.name.toLowerCase().includes(query.value)),
  ),
);
const unlisted = computed(() => list.value.rows.filter((r) => r.games < ratings.minGames).length);
const records = computed(() =>
  query.value
    ? list.value.records.filter(
        (m) => m.a.toLowerCase().includes(query.value) || m.b.toLowerCase().includes(query.value),
      )
    : list.value.records,
);
const sub = computed(() =>
  list.value.rows.length
    ? `${count(list.value.rows.length)} engines · ${count(list.value.games)} games · ${count(picked.value.size)} collections`
    : '',
);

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
  const l = list.value;
  const bookNote =
    ratings.book !== null
      ? ` · Book: ${bookLabel(ratings.book)}`
      : mixedBooks.value
        ? ` · Books: mixed (${books.value.length})`
        : '';
  const anchorLine = !l.anchored
    ? 'Anchor: none; ratings average 0'
    : settings.anchorSet.length > 0
      ? `Anchor set: ${setSummary.value.active.length} engines, mean ${Math.round(setSummary.value.mean ?? 0)} (${setSummary.value.active.map((a) => `${a.name}=${a.rating}`).join(', ')})`
      : `Anchor: ${settings.anchorName} at ${settings.anchorRating}`;
  return [
    `Ratings: ${l.rows.length} engines, ${l.games} games, ${picked.value.size} collections`,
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
    <button class="btn" :disabled="!list.rows.length" @click="copy(false)">Copy</button>
    <button class="btn" :disabled="!list.rows.length" @click="copy(true)">Markdown</button>
  </PageHeader>

  <div
    class="mb-2.5 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md border border-line bg-panel px-2.5 py-2"
  >
    <CollectionPicker
      :collections="ratings.collections"
      :picked="picked"
      @set="(ids, on) => ratings.choose(ids, on)"
    />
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
        {{ bookLabel(key) }} · {{ count(n) }}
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
        v-model:anchor-name="settings.anchorName"
        v-model:anchor-rating="settings.anchorRating"
        v-model:anchor-set="settings.anchorSet"
        :list="list"
        :engines="engines.list"
        :present="anchorPresent"
      />
      <HelpTip side="left"
        >The anchor fixes the scale of the engines linked to it through games. Single mode holds one
        engine fixed (default {{ ANCHOR_NAME }} at {{ count(ANCHOR_RATING) }}, CCRL Blitz). Set mode
        applies a rigid shift so the selected anchors preserve their mean reference rating without
        distorting fitted gaps.</HelpTip
      >
    </span>
  </div>

  <div v-if="ratings.error" class="mb-2.5 text-dense text-bad">{{ ratings.error }}</div>
  <Panel v-if="ratings.loading && !ratings.collections.length">
    <div class="px-3 py-4 text-dense text-dim">Loading…</div>
  </Panel>
  <Panel v-else-if="!list.rows.length">
    <div class="px-3 py-6 text-center text-dense text-dim">
      <p v-if="!ratings.collections.length">
        No games to rate. Ratings reads the games in
        <RouterLink to="/games" class="text-accent">Games</RouterLink>: a tournament's, or a PGN
        file opened there.
      </p>
      <p v-else>No games match the filters.</p>
    </div>
  </Panel>
  <template v-else>
    <Tabs
      v-model="tab"
      :tabs="[
        { key: 'list', name: 'Rating list', count: list.rows.length },
        { key: 'h2h', name: 'Head to head', count: list.records.length },
      ]"
    />
    <Panel>
      <template v-if="tab === 'list'">
        <RatingTable :list="list" :rows="rows" />
        <div class="flex flex-wrap gap-x-3 border-t border-line px-2.5 py-1.5 text-small text-dim">
          <span v-if="query">{{ count(rows.length) }} match “{{ ratings.search.trim() }}”</span>
          <span v-if="unlisted"
            >{{ count(unlisted) }} with fewer than {{ count(ratings.minGames) }} games not listed;
            their games still count</span
          >
          <span v-if="mixedBooks" class="inline-flex items-center gap-1">
            <span>Mixed books ({{ count(books.length) }})</span>
            <HelpTip>
              Selected collections use {{ count(books.length) }} different opening books. Filter by
              book above to isolate one book's draw rate and sharpness.
            </HelpTip>
          </span>
          <span class="flex-1" />
          <span>{{ anchorFooter }}</span>
        </div>
      </template>
      <HeadToHeadTable v-else :records="records" />
    </Panel>
  </template>
</template>
