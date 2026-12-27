<script setup lang="ts">
import { computed } from 'vue';
import { MODEL_JOBS, customServers, llamaServer, lmStudio, type ModelJob } from '../director/inference';
import JobMedallion from './JobMedallion.vue';
import { JOB_NAMES, type ModelPicks } from './model-picks';

/**
 * The model picker's tabs, across its top: a job each, saying the model that does it, its medallion how that stands;
 * then the servers, as their lights. The open tab stands on the rule under
 * them like a folder's.
 */
const props = defineProps<{
	picks:ModelPicks;
}>();

const tab = defineModel<'servers' | ModelJob>({ required: true });

/** Whether each server answers: LM Studio, the Llama app, and each the player added. */
const lights = computed(() => [lmStudio, llamaServer, ...customServers()].map((server) => ({ name: server.name, on: server.answering })));

/** The tab's second line: the model, or Off. */
function modelLine(job:ModelJob):string {
	const state = props.picks.states[job];
	return state.status === 'off' ? 'Off' : state.label;
}
</script>

<template>
	<nav class="job-strip" role="tablist" aria-label="Model jobs">
		<button
			v-for="job in MODEL_JOBS"
			:key="job"
			type="button"
			role="tab"
			class="job"
			:class="[{ on: tab === job }, picks.states[job].status]"
			:aria-selected="tab === job"
			@click="tab = job"
		>
			<JobMedallion :job="job" :status="picks.states[job].status" :progress="picks.states[job].progress" :note="picks.states[job].note" />
			<span class="words">
				<b>{{ JOB_NAMES[job] }}</b>
				<span class="model">{{ modelLine(job) }}</span>
			</span>
		</button>
		<button
			type="button"
			role="tab"
			class="servers"
			:class="{ on: tab === 'servers' }"
			:aria-selected="tab === 'servers'"
			:title="lights.map((l) => `${l.name}: ${l.on ? 'answering' : 'not answering'}`).join('\n')"
			@click="tab = 'servers'"
		>
			<span class="head">
				<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h10" /></svg>
				<b>Servers</b>
			</span>
			<span class="lights">
				<i v-for="light in lights" :key="light.name" :class="{ lit: light.on }" />
				<span class="count">{{ lights.filter((l) => l.on).length }} of {{ lights.length }}</span>
			</span>
		</button>
	</nav>
</template>

<style scoped>
.job-strip {
	position: relative;
	display: flex;
	align-items: stretch;
	gap: 8px;
	padding: 0 4px;
	font-family: var(--font);
	color: var(--ink);
}

/* The rule the tabs stand on. */
.job-strip::after {
	content: "";
	position: absolute;
	left: 0;
	right: 0;
	bottom: 0;
	height: var(--line-thin);
	background: var(--ink-soft);
}

button {
	font: inherit;
	color: inherit;
	cursor: pointer;
	background: none;
	border: 0;
}

button:focus-visible {
	outline: var(--line-thin) solid var(--gold-deep);
	outline-offset: -2px;
}

.job {
	position: relative;
	z-index: 1;
	flex: 1 1 0;
	min-width: 0;
	display: flex;
	align-items: center;
	gap: 10px;
	padding: 6px 10px 10px 8px;
	text-align: left;
	border-radius: 12px 12px 0 0;
	transition: background var(--quick) var(--ease-out);
	--medallion: 52px;
}

.job:hover {
	background: color-mix(in srgb, var(--gold) 22%, transparent);
}

/* The open tab: gold, down onto the rule. */
.job.on {
	background: var(--gold);
}

.words {
	min-width: 0;
	display: flex;
	flex-direction: column;
	line-height: 1.2;
}

.words b {
	font-size: 17px;
}

.model {
	font-size: 13px;
	opacity: 0.9;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

.off .model {
	opacity: 0.6;
}

/* The servers: a small outlined tab of lights at the strip's end. */
.servers {
	flex: 0 0 auto;
	align-self: center;
	display: flex;
	flex-direction: column;
	gap: 4px;
	margin-bottom: 8px;
	padding: 6px 12px;
	border: var(--line-thin) solid var(--ink-soft);
	border-radius: 12px;
	transition: background var(--quick) var(--ease-out);
}

.servers:hover {
	background: color-mix(in srgb, var(--gold) 22%, transparent);
}

.servers.on {
	background: var(--gold);
	border-color: var(--ink);
}

.head {
	display: flex;
	align-items: center;
	gap: 8px;
	font-size: 15px;
}

.head svg {
	width: 18px;
	height: 18px;
	fill: none;
	stroke: currentColor;
	stroke-width: 2;
	stroke-linecap: round;
}

.lights {
	display: flex;
	align-items: center;
	gap: 5px;
}

.lights i {
	width: 8px;
	height: 8px;
	border: 1.5px solid var(--ink);
	border-radius: 50%;
	opacity: 0.6;
}

.lights i.lit {
	background: #5fd35a;
	border-color: #5fd35a;
	opacity: 1;
}

.count {
	margin-left: 4px;
	font-size: 11.5px;
	opacity: 0.75;
	font-variant-numeric: tabular-nums;
}

/* A small window: each tab its job and model, and the servers their lights alone. */
@container card (max-width: 880px) {
	.job {
		gap: 8px;
		padding: 6px 8px 8px 6px;
		--medallion: 42px;
	}

	.words b {
		font-size: 15px;
	}

	.model {
		font-size: 12px;
	}

	.head b,
	.count {
		display: none;
	}

	.servers {
		align-items: center;
		padding: 8px 10px;
	}

	.head svg {
		width: 20px;
		height: 20px;
	}
}

@container card (max-width: 560px) {
	.job-strip {
		flex-wrap: wrap;
	}

	.job {
		flex: 1 1 40%;
	}
}
</style>
