import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import {
  parsePublishedRatings,
  type PublishedList,
  type PublishedRatings,
} from '../ratings/published.ts';

/**
 * Optional static published rating lists (`public/ratings.json` served beside `engines.json`),
 * plus support for previewing a local `ratings.json` file offline.
 */
export const usePublishedRatings = defineStore('published-ratings', () => {
  const served = ref<PublishedRatings | null>(null);
  const local = ref<{ name: string; data: PublishedRatings } | null>(null);
  const loaded = ref(false);
  const error = ref('');

  const active = computed<PublishedRatings | null>(() => local.value?.data ?? served.value);
  const lists = computed<PublishedList[]>(() => active.value?.lists ?? []);
  const localName = computed(() => local.value?.name ?? null);

  async function load(): Promise<void> {
    if (loaded.value) return;
    loaded.value = true;
    try {
      const res = await fetch(`${import.meta.env.BASE_URL}ratings.json`, { cache: 'no-cache' });
      if (!res.ok) return;
      const type = res.headers.get('content-type') ?? '';
      if (type && !type.includes('json') && !type.includes('text/plain')) return;
      const parsed: unknown = await res.json();
      served.value = parsePublishedRatings(parsed);
    } catch {
      // Optional static asset: absence or non-JSON fallback (e.g. SPA index.html) stays silent
    }
  }

  async function openFile(file: File): Promise<boolean> {
    error.value = '';
    try {
      const parsed = parsePublishedRatings(JSON.parse(await file.text()));
      local.value = { name: file.name, data: parsed };
      return true;
    } catch (e) {
      error.value = `Could not read ${file.name}: ${e instanceof Error ? e.message : String(e)}`;
      return false;
    }
  }

  function clearLocal(): void {
    local.value = null;
    error.value = '';
  }

  return {
    active,
    lists,
    localName,
    error,
    load,
    openFile,
    clearLocal,
  };
});
