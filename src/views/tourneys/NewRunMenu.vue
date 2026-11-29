<script setup lang="ts">
/**
 * Split `[ New… | ▾ ]` header button for Tourneys: clicking `New…` opens the default setup,
 * while the caret menu jumps directly to any single-run format, League, or saved template.
 */
import { ChevronDown } from '@lucide/vue';
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { useSettings } from '../../stores/settings.ts';
import { RUN_TYPES, type RunTypeId } from './runTypes.ts';
import { formatShort } from './show.ts';

const emit = defineEmits<{ newDefault: [] }>();

const router = useRouter();
const settings = useSettings();

const open = ref(false);
const wrap = ref<HTMLElement | null>(null);

const standardTypes = RUN_TYPES.filter((t) => t.category !== 'rating');
const ratingTypes = RUN_TYPES.filter((t) => t.category === 'rating');
const templates = computed(() => settings.templates);

function close(): void {
  open.value = false;
}

function goDefault(): void {
  close();
  emit('newDefault');
  void router.push('/tournaments/new');
}

function pickType(id: RunTypeId): void {
  close();
  emit('newDefault');
  if (id === 'league') {
    void router.push('/tournaments/leagues/new');
  } else {
    void router.push({ path: '/tournaments/new', query: { kind: id } });
  }
}

function pickTemplate(name: string): void {
  close();
  emit('newDefault');
  void router.push({ path: '/tournaments/new', query: { template: name } });
}

function onDocClick(e: MouseEvent): void {
  if (open.value && wrap.value && !wrap.value.contains(e.target as Node)) close();
}

function onKey(e: KeyboardEvent): void {
  if (e.key === 'Escape' && open.value) close();
}

onMounted(() => {
  document.addEventListener('click', onDocClick);
  document.addEventListener('keydown', onKey);
});

onBeforeUnmount(() => {
  document.removeEventListener('click', onDocClick);
  document.removeEventListener('keydown', onKey);
});
</script>

<template>
  <div ref="wrap" class="relative inline-flex">
    <div
      class="inline-flex overflow-hidden rounded-md border border-line bg-panel2 hover:border-line-strong"
    >
      <button
        type="button"
        class="cursor-pointer border-r border-line px-2.5 py-1 text-dense font-medium text-text hover:bg-active"
        title="Start a new setup"
        @click="goDefault"
      >
        New…
      </button>
      <button
        type="button"
        class="inline-flex cursor-pointer items-center px-1.5 py-1 text-dim hover:bg-active hover:text-text"
        :class="open ? 'bg-selected text-accent' : ''"
        aria-label="Choose tournament type or template"
        :aria-expanded="open"
        @click.stop="open = !open"
      >
        <ChevronDown :size="14" />
      </button>
    </div>

    <div
      v-if="open"
      role="menu"
      class="absolute top-full right-0 z-30 mt-1.5 max-h-[70dvh] w-64 max-w-[90vw] overflow-y-auto rounded-md border border-line bg-popover py-1 shadow-xl"
    >
      <div class="subhead px-3 pt-1 pb-0.5">Match &amp; tournament</div>
      <button
        v-for="t in standardTypes"
        :key="t.id"
        type="button"
        role="menuitem"
        class="flex w-full cursor-pointer items-baseline justify-between gap-2 px-3 py-1.5 text-left text-dense text-text hover:bg-hover"
        @click="pickType(t.id)"
      >
        <span>{{ t.label }}</span>
        <span class="text-label text-dim">{{ t.short }}</span>
      </button>

      <div class="my-1 border-t border-row" />
      <div class="subhead px-3 pt-1 pb-0.5">Rating &amp; leagues</div>
      <button
        v-for="t in ratingTypes"
        :key="t.id"
        type="button"
        role="menuitem"
        class="flex w-full cursor-pointer items-baseline justify-between gap-2 px-3 py-1.5 text-left text-dense text-text hover:bg-hover"
        @click="pickType(t.id)"
      >
        <span>{{ t.label }}</span>
        <span class="text-label text-dim">{{ t.short }}</span>
      </button>

      <template v-if="templates.length > 0">
        <div class="my-1 border-t border-row" />
        <div class="subhead px-3 pt-1 pb-0.5">Templates</div>
        <button
          v-for="tpl in templates"
          :key="tpl.name"
          type="button"
          role="menuitem"
          class="flex w-full cursor-pointer items-baseline justify-between gap-2 px-3 py-1.5 text-left text-dense text-text hover:bg-hover"
          @click="pickTemplate(tpl.name)"
        >
          <span class="min-w-0 truncate">
            {{ tpl.name }}{{ tpl.name === settings.startTemplate ? ' ★' : '' }}
          </span>
          <span class="num shrink-0 text-label text-dim">
            {{ formatShort(tpl.setup.format) }} · {{ tpl.setup.control }}
          </span>
        </button>
      </template>
    </div>
  </div>
</template>
