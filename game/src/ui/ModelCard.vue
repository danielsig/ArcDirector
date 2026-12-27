<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { MODEL_SERVERS, askServer, asksLlamaServer, type ModelJob, type ServerKind } from '../director/inference';
import { LM_STUDIO_ROOT } from '../director/server-roots';
import JobStrip from './JobStrip.vue';
import ModelInspector from './ModelInspector.vue';
import ModelList from './ModelList.vue';
import { useModelPicks, type PickerAction } from './model-picks';
import ReadyBar from './ReadyBar.vue';
import ServerList from './ServerList.vue';
import ServerSetup from './ServerSetup.vue';

/**
 * Which model does each job for the minds, one tab each across the top, saying the model and how it stands, then the
 * servers. A job's page is its list on the left, the one part that scrolls, and the model picked on the right with the
 * job's settings. A model picked here is the menu's at once and gets ready while what it does waits; the settings wait
 * for the one button under the card, which applies them to the scene running, or starts the game from the init
 * screen. The steps to set up a server open in the card itself, as it is a popover.
 */
const props = withDefaults(defineProps<{
	/** What the button does once every model is ready. */
	action?:PickerAction;
	/** The model NPCs think with, as the director resolved it; empty until it has, or with no scene running. */
	active?:string;
	/** The tab it opens on. */
	startTab?:'servers' | ModelJob;
}>(), { action: 'apply', active: '', startTab: 'thinks' });

const emit = defineEmits<{
	/** Every pick is ready and applied. */
	chosen: [];
}>();

const picks = useModelPicks(props.action, () => props.active);
const tab = ref<'servers' | ModelJob>(props.startTab);
/** The server whose steps show in place of the page, if any. */
const setup = ref<ServerKind | undefined>();

onMounted(() => {
	// Through the page's own server a server is asked at once; asked straight, the browser asks the player's leave first.
	if (picks.draft.inference === 'lmstudio' || LM_STUDIO_ROOT.startsWith('/')) {
		void askServer('lmstudio');
	}
	if (asksLlamaServer(picks.draft)) {
		void askServer('llama');
	}
});

async function go():Promise<void> {
	const applied = await picks.apply();
	if (applied.setup) {
		setup.value = applied.setup;
	}
	else if (applied.isDone) {
		emit('chosen');
	}
}

/** From the steps: that server is set up, so NPCs think on it. */
function useServer(kind:ServerKind):void {
	setup.value = undefined;
	tab.value = 'thinks';
	picks.setThinkSource(kind);
}

function open(to:'servers' | ModelJob):void {
	tab.value = to;
	setup.value = undefined;
}
</script>

<template>
	<div class="model-card">
		<div class="frame">
			<JobStrip :model-value="tab" :picks="picks" @update:model-value="open" />
			<div class="stage" :class="{ split: !setup && tab !== 'servers' && picks.states[tab].status !== 'off', scrolls: !!setup }">
				<template v-if="setup">
					<div class="back-row">
						<button type="button" class="back" @click="setup = undefined">‹ Back</button>
						<h3>Set up {{ MODEL_SERVERS[setup].inSentence }}</h3>
					</div>
					<ServerSetup :route="setup" />
					<div class="actions">
						<button type="button" class="use" :class="setup" @click="useServer(setup)">Use {{ MODEL_SERVERS[setup].inSentence }}</button>
					</div>
				</template>
				<ServerList v-else-if="tab === 'servers'" @setup="setup = $event" />
				<template v-else>
					<ModelList :picks="picks" :job="tab" @setup="setup = $event" />
					<ModelInspector v-if="picks.states[tab].status !== 'off'" :picks="picks" :job="tab" />
				</template>
			</div>
		</div>
		<ReadyBar class="footer" :picks="picks" @go="go" />
	</div>
</template>

<style scoped>
.model-card {
	container: card / inline-size;
	flex: 1 1 auto;
	min-height: 0;
	display: flex;
	flex-direction: column;
	gap: 14px;
	font-family: var(--font);
	color: var(--ink);
	text-align: left;
}

/* The card's body, edge to edge: the strip of jobs on top, the open one's page under it. */
.frame {
	flex: 1 1 auto;
	min-height: 0;
	display: flex;
	flex-direction: column;
	gap: 14px;
	padding: 4px 4px 0;
}

/* The footer, under one rule across the whole panel (out over the popover's 14px padding). */
.footer {
	margin: 0 -14px;
	padding: 12px 14px 0;
	border-top: var(--line-thin) solid var(--ink);
}

.stage {
	flex: 1 1 auto;
	min-height: 0;
	display: flex;
	flex-direction: column;
	gap: 10px;
}

/* A job's page: its list, a rule, and the model picked. */
.stage.split {
	display: grid;
	grid-template-columns: minmax(0, 1fr) var(--inspector, 380px);
	column-gap: 28px;
	background: linear-gradient(var(--ink-soft), var(--ink-soft)) no-repeat calc(100% - var(--inspector, 380px) - 15px) 0 / 2px 100%;
}

/* The steps to set up a server, which alone may need more room than the card has. */
.stage.scrolls {
	overflow-y: auto;
	overscroll-behavior: contain;
	padding-right: 6px;
}

.back-row {
	display: flex;
	align-items: center;
	gap: 14px;
}

.back-row h3 {
	margin: 0;
	font-size: 20px;
}

.back {
	padding: 4px 12px;
	font: inherit;
	font-size: 14px;
	font-weight: 700;
	color: inherit;
	background: var(--parchment);
	border: var(--line-thin) solid var(--ink);
	border-radius: var(--radius-small);
	cursor: pointer;
}

.back:hover {
	background: var(--parchment-deep);
}

.actions {
	display: flex;
	justify-content: flex-end;
}

.use {
	padding: 10px 20px;
	font: inherit;
	font-size: 17px;
	font-weight: 700;
	color: inherit;
	background: var(--gold);
	border: var(--line) solid var(--ink);
	border-radius: var(--radius);
	box-shadow: var(--shadow);
	white-space: nowrap;
	cursor: pointer;
}

/* LM Studio's own blue, from its logo. */
.use.lmstudio {
	color: #fff;
	background: linear-gradient(135deg, #6b74ed, #5018c0);
}

@container card (max-width: 880px) {
	.frame {
		padding: 2px 2px 0;
	}

	.stage.split {
		--inspector: 316px;
		column-gap: 24px;
		background-position: calc(100% - 316px - 13px) 0;
	}
}

@container card (max-width: 620px) {
	.stage.split {
		grid-template-columns: minmax(0, 1fr);
		background: none;
	}

	.stage.split > :last-child {
		display: none;
	}
}
</style>
