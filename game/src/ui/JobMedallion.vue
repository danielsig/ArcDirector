<script setup lang="ts">
import { computed } from 'vue';
import type { JobStatus, ModelJob } from '../director/inference';

/**
 * A job's mark: its icon on a round medallion, and how its model stands on it alone. Still to download, a blue dashed
 * ring with a download mark at its foot; downloading, a blue arc filling clockwise from 12 o'clock, the percentage in place of the icon and a download mark at
 * its foot; loading, a green arc sweeping round and the icon green; ready, that arc closed into a full green ring with a check at its foot.
 * Where it failed, a red cross at its foot; a job that is off is a faint dashed ring, struck through.
 */
const props = defineProps<{
	job:ModelJob;
	status:JobStatus;
	/** 0 to 1 while it downloads. */
	progress?:number;
	/** Why it failed or waits, as its tooltip says. */
	note?:string;
}>();

const WORDS:{ readonly [status in JobStatus]:string } = {
	off: 'Off',
	missing: 'To download',
	queued: 'Waiting to download',
	downloading: 'Downloading',
	loading: 'Loading',
	ready: 'Ready',
	loaded: 'Loaded',
	failed: 'Failed',
};

const percent = computed(() => Math.round((props.progress ?? 0) * 100));
const label = computed(() => [props.status === 'downloading' ? `Downloading ${percent.value}%` : WORDS[props.status], props.note].filter(Boolean).join(': '));
/** How it looks: ready to run (loaded or not), getting it, still to get, loading, failed, or off. */
const look = computed(() => {
	switch (props.status) {
		case 'ready':
		case 'loaded': return 'ready';
		case 'queued':
		case 'downloading': return 'fetch';
		default: return props.status;
	}
});
</script>

<template>
	<svg class="medallion" :class="[look, job]" viewBox="0 0 80 80" role="img" :aria-label="label">
		<title>{{ label }}</title>
		<circle class="face" cx="40" cy="40" :r="look === 'missing' || look === 'off' ? 29 : 30" />
		<template v-if="look === 'fetch' || look === 'loading'">
			<circle class="track" cx="40" cy="40" r="30" />
			<!-- Rotated a quarter back, so it starts at 12 o'clock and runs clockwise. -->
			<circle
				v-if="look === 'loading' || percent > 0"
				class="arc"
				cx="40"
				cy="40"
				r="30"
				pathLength="100"
				:stroke-dasharray="look === 'fetch' ? `${percent} 100` : undefined"
				transform="rotate(-90 40 40)"
			/>
		</template>
		<text v-if="status === 'downloading'" class="percent" x="40" y="41">{{ percent }}%</text>
		<g v-else class="glyph" transform="translate(22.4 22.4) scale(1.47)">
			<path v-if="job === 'thinks'" class="solid" d="M10 2.5l1.9 5.6 5.6 1.9-5.6 1.9L10 17.5l-1.9-5.6L2.5 10l5.6-1.9zM18.5 14l.9 2.6 2.6.9-2.6.9-.9 2.6-.9-2.6-2.6-.9 2.6-.9z" />
			<template v-else-if="job === 'decides'">
				<!-- One way forks into three; the one taken is drawn in full and ends in gold. -->
				<path class="faint" d="M12 14.5C12 10.5 5 11 5 7.1M12 14.5V7.1" />
				<circle class="faint" cx="5" cy="5" r="2.1" />
				<circle class="faint" cx="12" cy="5" r="2.1" />
				<path d="M12 21v-6.5c0-4 7-3.5 7-7" />
				<circle class="chosen" cx="19" cy="5" r="2.6" />
			</template>
			<path v-else-if="job === 'hears'" d="M12 3a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3zM6 11a6 6 0 0 0 12 0M12 17v4" />
			<path v-else d="M5 5h14a1.5 1.5 0 0 1 1.5 1.5v8A1.5 1.5 0 0 1 19 16h-7l-4.5 4v-4H5a1.5 1.5 0 0 1-1.5-1.5v-8A1.5 1.5 0 0 1 5 5zM8 9h8M8 12h5" />
		</g>
		<path v-if="look === 'off'" class="strike" d="M20 60L60 20" />
		<g v-if="look === 'fetch' || look === 'missing'" class="badge get">
			<circle cx="63" cy="63" r="10" />
			<path d="M63 57.5v9M59 63l4 4 4-4" />
		</g>
		<g v-else-if="look === 'ready'" class="badge done">
			<circle cx="63" cy="63" r="10" />
			<path d="M58.5 63.2l3 3 5.5-6" />
		</g>
		<g v-else-if="look === 'failed'" class="badge bad">
			<circle cx="63" cy="63" r="10" />
			<path d="M59 59l8 8m0-8l-8 8" />
		</g>
	</svg>
</template>

<style scoped>
.medallion {
	--mark: var(--model-idle-ink);
	flex: 0 0 auto;
	width: var(--medallion, 52px);
	height: var(--medallion, 52px);
	overflow: visible;
	fill: none;
	stroke-linecap: round;
	stroke-linejoin: round;
}

.glyph {
	stroke: var(--mark);
	stroke-width: 1.6;
}

.solid {
	fill: var(--mark);
	stroke: none;
}

.faint {
	opacity: 0.4;
}

/* The branch taken: filled in the icon's own color, beside the two hollow ones. */
.chosen {
	fill: var(--mark);
}

/* Still to download: a blue dashed ring, the icon in deep blue. */
.medallion.missing {
	--mark: var(--fetch-ink);
}

.medallion.missing .face {
	stroke: var(--fetch-line);
	stroke-width: 3;
	stroke-dasharray: 5 5;
}

/* Downloading and loading: a parchment face, a track, and an arc over it. */
.medallion.fetch .face,
.medallion.loading .face,
.medallion.failed .face {
	fill: var(--model-face);
}

.track {
	stroke: var(--model-track);
	stroke-width: 4;
}

.arc {
	stroke: var(--fetch-line);
	stroke-width: 4;
	transition: stroke-dasharray var(--slow) linear;
}

.percent {
	fill: var(--fetch-ink);
	stroke: none;
	font-family: var(--font);
	font-size: 21px;
	font-weight: 700;
	text-anchor: middle;
	dominant-baseline: central;
}

.medallion.loading {
	--mark: var(--ready-ink);
}

.medallion.loading .arc {
	stroke: var(--ready-line);
	animation: sweep 1.4s linear infinite;
}

/* Ready: the loading arc closed into a full green ring, the icon green. */
.medallion.ready {
	--mark: var(--ready-ink);
}

.medallion.ready .face {
	fill: var(--model-face);
	stroke: var(--ready-line);
	stroke-width: 4;
}

/* Failed: as it was, a red cross at its foot. */
.medallion.failed .face {
	stroke: var(--model-idle-line);
	stroke-width: 2.5;
}

/* Off: faint and dashed, struck through. */
.medallion.off .face {
	stroke: var(--model-idle-line);
	stroke-width: 3;
	stroke-dasharray: 5 5;
	opacity: 0.6;
}

.medallion.off .glyph {
	opacity: 0.45;
}

.strike {
	stroke: var(--model-idle-ink);
	stroke-width: 3;
}

.badge circle {
	stroke: var(--model-face);
	stroke-width: 2.5;
}

.badge path {
	stroke: #fff;
	stroke-width: 2;
}

.badge.get circle {
	fill: var(--fetch-line);
}

.badge.done circle {
	fill: var(--ready-line);
}

.badge.bad circle {
	fill: var(--health);
}

@keyframes sweep {
	from {
		stroke-dasharray: 0 100;
	}

	to {
		stroke-dasharray: 100 100;
	}
}

@media (prefers-reduced-motion: reduce) {
	.medallion.loading .arc {
		animation: none;
	}
}
</style>
