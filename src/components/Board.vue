<script setup lang="ts">
import { Chessground } from 'chessground';
import type { Api } from 'chessground/api';
import type { Config } from 'chessground/config';
import type { DrawShape } from 'chessground/draw';
import type { Color, Key } from 'chessground/types';
import 'chessground/assets/chessground.base.css';
import 'chessground/assets/chessground.brown.css';
import 'chessground/assets/chessground.cburnett.css';
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';

/** A chessground board. The parent owns the game; the board shows it and reports a person's moves. */
const props = withDefaults(
  defineProps<{
    fen: string;
    orientation: Color;
    turn: Color;
    /** the legal moves for the side a person may move; empty when no person is to move */
    dests?: Map<Key, Key[]>;
    /** which side a person may move, or none */
    movable?: Color | 'both' | undefined;
    lastMove?: [Key, Key] | undefined;
    check: boolean;
    /** disables pointer interaction for lightweight live mosaic and focused read-only boards */
    viewOnly?: boolean;
    /** show rank and file labels */
    coordinates?: boolean;
    /** animate piece transitions; disable for rapid blitz mosaic boards */
    animated?: boolean;
    /** overlay arrows/circles (such as live PV arrows) */
    shapes?: readonly DrawShape[];
    /**
     * edits the pieces instead of playing: `drag` moves any piece anywhere and drops one off the
     * board to remove it; `click` reports the pressed square for the parent to place or remove a
     * piece there
     */
    edit?: 'drag' | 'click' | undefined;
  }>(),
  {
    dests: () => new Map<Key, Key[]>(),
    movable: undefined,
    lastMove: undefined,
    viewOnly: false,
    coordinates: true,
    animated: true,
    shapes: undefined,
    edit: undefined,
  },
);
const emit = defineEmits<{
  move: [orig: Key, dest: Key];
  /** in edit mode: the board part of the FEN after a piece was dragged or dropped off */
  edited: [board: string];
  /** in edit mode: a square pressed, with `remove` for a right click */
  square: [key: Key, remove: boolean];
}>();

const el = ref<HTMLElement | null>(null);
let api: Api | undefined;

const editConfig = (): Config => ({
  fen: props.fen,
  orientation: props.orientation,
  check: false,
  lastMove: undefined,
  viewOnly: false,
  coordinates: props.coordinates,
  animation: { enabled: false },
  disableContextMenu: true,
  // a king dragged two squares is a king on a new square, not a castle
  autoCastle: false,
  movable:
    props.edit === 'drag'
      ? { free: true, color: 'both', showDests: false }
      : { free: false, color: undefined, showDests: false },
  draggable: { enabled: true, deleteOnDropOff: props.edit === 'drag' },
  drawable: { visible: false, enabled: false, autoShapes: [] },
  events: {
    change: () => {
      if (api) emit('edited', api.getFen());
    },
    select: (key) => {
      if (props.edit === 'click') emit('square', key, false);
    },
  },
});

const playConfig = (): Config => ({
  fen: props.fen,
  orientation: props.orientation,
  turnColor: props.turn,
  check: props.check,
  lastMove: props.lastMove,
  viewOnly: props.viewOnly,
  coordinates: props.coordinates,
  animation: { enabled: props.animated },
  movable: props.viewOnly
    ? { free: false, color: undefined, showDests: false }
    : { free: false, color: props.movable, dests: props.dests, showDests: true },
  drawable: props.shapes
    ? { visible: true, enabled: !props.viewOnly, autoShapes: [...props.shapes] }
    : props.viewOnly
      ? { visible: false, enabled: false }
      : { visible: true, enabled: true, autoShapes: [] },
  disableContextMenu: false,
  autoCastle: true,
  draggable: { enabled: true, deleteOnDropOff: false },
  events: { change: () => undefined, select: () => undefined },
});

const config = (): Config => (props.edit ? editConfig() : playConfig());

/** a right click removes a piece in edit mode, as on Lichess's editor */
function onContextMenu(e: MouseEvent): void {
  if (!props.edit || !api) return;
  e.preventDefault();
  const key = api.getKeyAtDomPos([e.clientX, e.clientY]);
  if (key) emit('square', key, true);
}

onMounted(() => {
  if (!el.value) return;
  api = Chessground(el.value, {
    ...config(),
    premovable: { enabled: false },
    movable: props.viewOnly
      ? { free: false, color: undefined, showDests: false }
      : {
          ...config().movable,
          events: {
            after: (orig, dest) => {
              // an edit's drag is a move to chessground, but not to the game
              if (!props.edit) emit('move', orig, dest);
            },
          },
        },
  });
});

watch(
  () => [
    props.fen,
    props.orientation,
    props.turn,
    props.dests,
    props.movable,
    props.lastMove ? `${props.lastMove[0]}${props.lastMove[1]}` : '',
    props.check,
    props.viewOnly,
    props.coordinates,
    props.animated,
    props.shapes
      ? props.shapes.map((s) => `${s.orig}:${s.dest ?? ''}:${s.brush ?? ''}`).join('|')
      : '',
    props.edit,
  ],
  () => api?.set(config()),
);

onBeforeUnmount(() => api?.destroy());
</script>

<template>
  <div class="aspect-square w-full" @contextmenu="onContextMenu">
    <div ref="el" class="size-full" />
  </div>
</template>
