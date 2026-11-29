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

  let inflight: Promise<void> | null = null;

  async function load(): Promise<void> {
    if (loaded.value) return;
    if (inflight) return inflight;
    inflight = (async () => {
      let res: Response;
      try {
        res = await fetch(`${import.meta.env.BASE_URL}ratings.json`, { cache: 'no-cache' });
      } catch {
        // Transient network failure: stay silent and allow a later retry
        return;
      }
      if (res.status === 404) {
        loaded.value = true;
        return;
      }
      if (!res.ok) return;
      const type = (res.headers.get('content-type') ?? '').toLowerCase();
      if (type && !type.includes('json') && !type.includes('text/plain')) {
        // Optional static asset absent behind an SPA HTML fallback
        loaded.value = true;
        return;
      }
      let text: string;
      try {
        text = await res.text();
      } catch {
        return;
      }
      loaded.value = true;
      if (!type && text.trimStart().startsWith('<')) return;
      try {
        served.value = parsePublishedRatings(JSON.parse(text));
        if (!local.value) error.value = '';
      } catch (e) {
        if (!local.value) {
          error.value = `Could not read published ratings.json: ${e instanceof Error ? e.message : String(e)}`;
        }
      }
    })().finally(() => {
      inflight = null;
    });
    return inflight;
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
