<script setup lang="ts">
/**
 * Accessible modal dialog shell: manages Escape and backdrop dismissal (blocked while `busy`),
 * moves focus to the dialog on open and restores the previous element on close, and constrains
 * tall bodies inside `90dvh`.
 */
import { computed, onMounted, onUnmounted, ref } from 'vue';

const props = withDefaults(
  defineProps<{
    label: string;
    busy?: boolean;
    maxWidth?: 'md' | 'lg' | 'xl';
  }>(),
  { busy: false, maxWidth: 'lg' },
);

const emit = defineEmits<{ close: [] }>();

const dialogRef = ref<HTMLElement | null>(null);
let previousFocus: HTMLElement | null = null;

const widthClass = computed(() =>
  props.maxWidth === 'xl' ? 'max-w-xl' : props.maxWidth === 'md' ? 'max-w-md' : 'max-w-lg',
);

function requestClose(): void {
  if (!props.busy) emit('close');
}

function onKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape' && !props.busy) {
    e.preventDefault();
    emit('close');
  }
}

onMounted(() => {
  previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  dialogRef.value?.focus();
  window.addEventListener('keydown', onKeydown);
});

onUnmounted(() => {
  window.removeEventListener('keydown', onKeydown);
  if (previousFocus?.isConnected) previousFocus.focus();
});
</script>

<template>
  <div
    class="fixed inset-0 z-50 flex items-center justify-center bg-bg/75 p-4"
    @click.self="requestClose"
  >
    <div
      ref="dialogRef"
      role="dialog"
      aria-modal="true"
      :aria-label="label"
      tabindex="-1"
      class="flex max-h-[90dvh] w-full flex-col overflow-hidden rounded-md border border-line bg-panel shadow-xl outline-none"
      :class="widthClass"
    >
      <div
        v-if="$slots['header']"
        class="flex shrink-0 items-center justify-between gap-2 rounded-t-md border-b border-line bg-panel2 px-3.5 py-2.5"
      >
        <slot name="header" />
      </div>

      <div class="min-h-0 flex-1 overflow-y-auto p-3.5 text-dense">
        <slot />
      </div>

      <div
        v-if="$slots['footer']"
        class="flex shrink-0 items-center justify-end gap-2 rounded-b-md border-t border-row px-3.5 py-2.5"
      >
        <slot name="footer" />
      </div>
    </div>
  </div>
</template>
