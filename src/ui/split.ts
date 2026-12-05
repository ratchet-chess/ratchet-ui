/**
 * A page's list|detail split, by main's own width as the `@split/main` container queries read it,
 * so a script and the classes switch at one point.
 */
import { onBeforeUnmount, onMounted, ref, type Ref } from 'vue';

/** main's content width, as a container query measures it: no padding, no scrollbar */
function contentWidth(main: HTMLElement): number {
  const s = getComputedStyle(main);
  return main.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight);
}

/** whether `width` holds the split; style.css's `--container-split` is the one place its size is set */
function holds(width: number): boolean {
  const split = parseFloat(
    getComputedStyle(document.documentElement).getPropertyValue('--container-split'),
  );
  return Number.isNaN(split) || width >= split;
}

/** whether main is wide enough for a page's list beside its detail; true before main exists */
export function useSplit(): Ref<boolean> {
  const main = (): HTMLElement | null =>
    typeof document === 'undefined' ? null : document.querySelector('main');
  const at = main();
  const wide = ref(at ? holds(contentWidth(at)) : true);
  let observer: ResizeObserver | undefined;
  onMounted(() => {
    const el = main();
    if (!el) return;
    wide.value = holds(contentWidth(el));
    if (typeof ResizeObserver === 'undefined') return;
    observer = new ResizeObserver(([e]) => {
      if (e) wide.value = holds(e.contentBoxSize[0]?.inlineSize ?? e.contentRect.width);
    });
    observer.observe(el);
  });
  onBeforeUnmount(() => observer?.disconnect());
  return wide;
}
