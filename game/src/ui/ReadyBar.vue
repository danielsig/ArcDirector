<script setup lang="ts">
import { MODEL_JOBS, isJobReady, type JobState } from '../director/inference';
import { JOB_NAMES, statusText, type ModelPicks } from './model-picks';

/**
 * Under the model picker: a dot for each job in its medallion's hue, how many are ready, a short bar while they get
 * ready, a Cancel while something downloads, and the one button that readies and applies the picks.
 */
defineProps<{
	picks:ModelPicks;
}>();

/** A job's dot: ready, off, getting ready, failed, or still to download. */
function dotOf(state:JobState):string {
	if (state.status === 'off' || state.status === 'failed' || state.status === 'loading') {
		return state.status;
	}
	if (isJobReady(state)) {
		return 'ready';
	}
	return state.status === 'missing' ? 'missing' : 'fetch';
}

const emit = defineEmits<{
	/** The button was pressed. */
	go: [];
}>();
</script>

<template>
	<div class="ready-bar">
		<div class="progress" :title="MODEL_JOBS.map((job) => `${JOB_NAMES[job]}: ${picks.states[job].label} · ${statusText(picks.states[job])}`).join('\n')">
			<span class="line">
				<span class="dots" aria-hidden="true"><i v-for="job in MODEL_JOBS" :key="job" :class="dotOf(picks.states[job])" /></span>
				<span class="count">
					{{ picks.readyCount === MODEL_JOBS.length ? `All ${MODEL_JOBS.length} ready` : `${picks.readyCount} of ${MODEL_JOBS.length} ready` }}<template v-if="picks.toDownloadGB && !picks.isBusy"> · {{ Math.round(picks.toDownloadGB * 10) / 10 }} GB to download</template>
				</span>
				<span v-if="picks.isBusy" class="bar" role="progressbar" :aria-valuenow="Math.round(picks.overall * 100)" aria-valuemin="0" aria-valuemax="100">
					<i :style="{ width: `${picks.overall * 100}%` }" />
				</span>
			</span>
			<span v-if="picks.blocker && !picks.isBusy" class="blocker">{{ picks.blocker }}</span>
		</div>
		<button v-if="picks.downloading.length" type="button" class="cancel" @click="picks.cancelAll()">Cancel</button>
		<button type="button" class="primary" :disabled="picks.isBusy || picks.isBlocked" @click="emit('go')">{{ picks.buttonLabel }}</button>
	</div>
</template>

<style scoped>
.ready-bar {
	display: flex;
	align-items: center;
	gap: 12px;
	font-family: var(--font);
	color: var(--ink);
}

button {
	font: inherit;
	color: inherit;
	cursor: pointer;
}

button:disabled {
	opacity: 0.5;
	cursor: default;
}

button:focus-visible {
	outline: var(--line-thin) solid var(--gold-deep);
	outline-offset: 2px;
}

.progress {
	flex: 1 1 auto;
	min-width: 0;
	display: flex;
	flex-direction: column;
	gap: 4px;
}

.line {
	display: flex;
	align-items: center;
	flex-wrap: wrap;
	gap: 4px 10px;
}

/* A job each, in its medallion's hue. */
.dots {
	display: flex;
	gap: 5px;
}

.dots i {
	width: 10px;
	height: 10px;
	border: 1.5px dashed var(--model-idle-line);
	border-radius: 50%;
}

.dots .ready {
	background: var(--ready-line);
	border: 1.5px solid var(--ready-ink);
}

.dots .loading {
	background: var(--model-face);
	border: 1.5px solid var(--ready-line);
}

.dots .fetch {
	background: var(--fetch-line);
	border: 1.5px solid var(--fetch-line);
}

.dots .failed {
	background: var(--health);
	border: 1.5px solid var(--health);
}

.dots .off {
	opacity: 0.4;
}

/* A short bar while the models get ready, as thin wherever it sits. */
.bar {
	flex: 0 1 140px;
	align-self: center;
	display: block;
	height: 6px;
	max-height: 6px;
	overflow: hidden;
	background: var(--ink-soft);
	border-radius: 999px;
}

.bar i {
	display: block;
	height: 100%;
	background: var(--fetch-line);
	border-radius: 999px;
	transition: width var(--slow) linear;
}

.count {
	font-size: 14px;
	font-weight: 700;
	font-variant-numeric: tabular-nums;
}

.blocker {
	font-size: 13px;
	color: var(--health);
}

.cancel {
	flex: 0 0 auto;
	padding: 4px 14px;
	font-size: 13px;
	font-weight: 700;
	background: var(--parchment);
	border: var(--line-thin) solid var(--ink);
	border-radius: var(--radius-small);
}

.primary {
	flex: 0 0 auto;
	min-height: 46px;
	padding: 8px 22px;
	font-size: 17px;
	font-weight: 700;
	background: var(--gold);
	border: var(--line) solid var(--ink);
	border-radius: var(--radius);
	box-shadow: var(--shadow);
	white-space: nowrap;
	transition: transform var(--quick) var(--ease-out);
}

.primary:hover:not(:disabled) {
	transform: translateY(-2px);
}

@media (max-width: 560px) {
	.ready-bar {
		flex-wrap: wrap;
	}

	.primary {
		width: 100%;
	}
}

@media (prefers-reduced-motion: reduce) {
	.primary {
		transition: none;
	}
}
</style>
