<script setup lang="ts">
/**
 * Settings' Manager panel: the read API's URL, the control port's URL, and the holder this browser enrolls as.
 * Connect makes a token and asks the manager; the code it answers waits under the grid until the owner approves
 * it. The token's value is never shown.
 */
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import HelpTip from '../../components/HelpTip.vue';
import Panel from '../../components/Panel.vue';
import { managerBase } from '../../manager/api.ts';
import { useBackup } from '../../stores/backup.ts';
import { useControlLink } from '../../stores/controlLink.ts';
import { RELOAD_MS, useManager } from '../../stores/manager.ts';
import { useSettings } from '../../stores/settings.ts';
import { bytes } from '../../ui/format.ts';

const settings = useSettings();
const backup = useBackup();
const manager = useManager();
const link = useControlLink();

const clock = (ms: number, seconds: boolean) =>
  new Date(ms).toLocaleTimeString('en-US', {
    hourCycle: 'h23',
    hour: '2-digit',
    minute: '2-digit',
    ...(seconds ? { second: '2-digit' } : {}),
  });
const readClock = computed(() => (manager.readAt === null ? '' : clock(manager.readAt, true)));

const draft = ref(settings.managerUrl);
const controlDraft = ref(settings.controlUrl);
watch(
  () => [settings.managerUrl, settings.controlUrl] as const,
  ([url, control]) => {
    draft.value = url;
    controlDraft.value = control;
  },
);
const invalidManagerUrl = computed(() => settings.managerUrl !== '' && manager.url === '');
const invalidControlUrl = computed(
  () => settings.controlUrl !== '' && managerBase(settings.controlUrl) === '',
);
const connected = computed(
  () => settings.managerUrl !== '' || settings.controlUrl !== '' || link.token !== '',
);

function save(): void {
  settings.managerUrl = draft.value.trim();
  settings.controlUrl = controlDraft.value.trim();
}

function disconnect(): void {
  settings.managerUrl = '';
  settings.controlUrl = '';
  link.forget();
}

// ── the holder ──────────────────────────────────────────────────────────────

const nameDraft = ref(link.name);
watch(
  () => link.name,
  (n) => {
    nameDraft.value = n;
  },
);
/** a held token's row is open to enroll again */
const reenrolling = ref(false);
const invalidName = ref(false);
const folded = computed(() => link.phase === 'held' && !reenrolling.value);
// the row stays open through a refusal or an expiry, until a new token is approved
watch(
  () => link.token,
  () => {
    reenrolling.value = false;
  },
);

function connect(): void {
  // Connect saves the control URL it enrolls with
  settings.controlUrl = controlDraft.value.trim();
  invalidName.value = !link.connect(nameDraft.value);
}

function cancel(): void {
  link.cancel();
  reenrolling.value = false;
  invalidName.value = false;
  // back to the held name; a first enrollment keeps what was typed
  if (link.name) nameDraft.value = link.name;
}

const HOLDER_HELP =
  "The name the manager keeps this browser's token and backups under. Enrolling again under the same name keeps its backups. The token stays in this browser and is in no backup.";

const approve = computed(() => `bun tools/queue.ts approve ${link.code}`);
const copyNote = ref('');
async function copyApprove(): Promise<void> {
  try {
    await navigator.clipboard.writeText(approve.value);
    copyNote.value = 'Copied';
  } catch {
    // a browser may deny the clipboard; the command is on the page to type
    copyNote.value = 'Not copied';
  }
}
watch(
  () => link.code,
  () => {
    copyNote.value = '';
  },
);

let detach = () => {};
onMounted(() => {
  detach = link.attach();
});
onUnmounted(() => detach());
</script>

<template>
  <Panel title="Manager" note="LAN ratchet-bench manager">
    <form
      class="grid grid-cols-[max-content_1fr] items-center gap-x-3.5 gap-y-2 px-3 py-2.5 text-dense"
      @submit.prevent="save"
    >
      <span class="text-dim">Read API</span>
      <input v-model="draft" placeholder="http://host:port" class="field num w-72 max-w-full" />
      <span class="text-dim">Control</span>
      <input
        v-model="controlDraft"
        placeholder="http://host:port"
        class="field num w-72 max-w-full"
      />
      <template v-if="link.phase !== 'none'">
        <span class="text-dim">Holder</span>
        <span v-if="folded" class="num flex flex-wrap items-center gap-2">
          <span v-if="link.refused" class="text-bad">Token refused</span>
          <span v-else-if="backup.remote.state === 'failed'" class="text-bad">Not connected</span>
          <span v-else-if="backup.remote.state === 'on'" class="text-good">
            Connected{{ link.name ? ` as ${link.name}` : '' }}
          </span>
          <span v-else class="text-dim">Connecting…</span>
          <span v-if="link.refused" class="text-dim">· the manager no longer holds it</span>
          <span v-else-if="backup.remote.state === 'failed'" class="text-dim">
            · {{ backup.remote.error }}
          </span>
          <span
            v-else-if="backup.remote.state === 'on' && backup.remote.max !== null"
            class="text-dim"
          >
            · a backup takes up to {{ bytes(backup.remote.max) }}
          </span>
          <button type="button" class="btn-sm" @click="reenrolling = true">Enroll again…</button>
          <HelpTip>{{ HOLDER_HELP }}</HelpTip>
        </span>
        <span v-else class="flex flex-wrap items-center gap-2">
          <input
            v-model="nameDraft"
            placeholder="e.g. desktop"
            autocomplete="off"
            :disabled="link.phase === 'waiting' || link.phase === 'asking'"
            :class="['field num w-64 max-w-full', invalidName && 'border-bad']"
            @input="invalidName = false"
          />
          <button
            v-if="link.phase !== 'waiting' && link.phase !== 'asking'"
            type="button"
            class="btn-sm"
            @click="connect"
          >
            Connect
          </button>
          <!-- a request with no answer yet can be dropped too: a wrong URL never answers -->
          <button
            v-if="link.token || link.phase === 'asking'"
            type="button"
            class="btn-sm"
            @click="cancel"
          >
            Cancel
          </button>
          <HelpTip>{{ HOLDER_HELP }}</HelpTip>
          <span v-if="invalidName" class="num">
            <span class="text-bad">Invalid name</span>
            <span class="text-dim"> · letters, digits, - and _; up to 32</span>
          </span>
          <span v-else-if="link.phase === 'asking'" class="num">
            <template v-if="link.error">
              <span class="text-bad">Not connected</span>
              <span class="text-dim"> · {{ link.error }}</span>
            </template>
            <span v-else class="text-dim">Connecting…</span>
          </span>
          <span v-else-if="link.error" class="num">
            <span class="text-bad">Refused</span>
            <span class="text-dim"> · {{ link.error }}</span>
          </span>
          <span v-else-if="link.phase === 'expired'" class="num">
            <span class="text-warn">Request expired</span>
            <span class="text-dim"> · Connect makes a new one</span>
          </span>
          <span v-else-if="link.phase === 'unenrolled'" class="text-dim">Not enrolled</span>
        </span>
      </template>
      <span />
      <span class="flex flex-wrap gap-2">
        <button class="btn">Save</button>
        <button v-if="connected" type="button" class="btn" @click="disconnect">Disconnect</button>
      </span>
    </form>
    <div
      v-if="link.phase === 'waiting'"
      class="mx-3 mb-2.5 grid grid-cols-[max-content_1fr] items-center gap-x-3.5 gap-y-1 rounded-md border border-line bg-panel2 px-3 py-2 text-dense"
    >
      <span class="text-dim">Code</span>
      <span class="flex flex-wrap items-center gap-2">
        <span class="mono text-stat tracking-[.12em]">{{ link.code }}</span>
        <span class="text-warn">Waiting for approval</span>
        <span v-if="link.expires !== null" class="num text-dim">
          · expires {{ clock(link.expires, false) }}
        </span>
        <button type="button" class="btn-sm ml-auto" @click="cancel">Cancel</button>
      </span>
      <span class="text-dim">Approve</span>
      <span class="flex flex-wrap items-center gap-2">
        <span class="mono text-small">{{ approve }}</span>
        <button type="button" class="btn-sm" @click="copyApprove">Copy</button>
        <span v-if="copyNote" class="text-dim">{{ copyNote }}</span>
      </span>
    </div>
    <div
      v-if="manager.link !== 'none' || invalidManagerUrl"
      class="num border-t border-row px-3 py-1.5 text-dense"
    >
      <template v-if="invalidManagerUrl">
        <span class="text-bad">Invalid URL</span>
        <span class="text-dim"> · use http://host:port or https://host:port</span>
      </template>
      <template v-else-if="manager.link === 'connected'">
        <span class="text-good">Connected</span>
        <span class="text-dim"> · updated {{ readClock }} (every {{ RELOAD_MS / 1000 }} s)</span>
      </template>
      <template v-else-if="manager.link === 'reading'">
        <span class="text-dim">Connecting to {{ manager.url }}…</span>
      </template>
      <template v-else>
        <span class="text-bad">Not connected</span>
        <span class="text-dim"> · {{ manager.problem }}</span>
      </template>
    </div>
    <div v-if="invalidControlUrl" class="num border-t border-row px-3 py-1.5 text-dense">
      <span class="text-dim">Control: </span>
      <span class="text-bad">Invalid URL</span>
      <span class="text-dim"> · use http://host:port or https://host:port</span>
    </div>
  </Panel>
</template>
