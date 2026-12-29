<script setup lang="ts">
import { computed, onBeforeUnmount, ref, useId, watch } from 'vue';
import { clamp, round } from 'arc-director/utils';
import HudBurst from './HudBurst.vue';

const props = defineProps<{
	/** The hour of the day, 0 up to 24: midnight at the foot of the ring, noon at its top. */
	hour:number;
	/** Whether the day goes round on its own. */
	isRunning:boolean;
	/** Shows the hour only: no knob to drag and no button to stop the day. */
	readonly?:boolean;
}>();

const emit = defineEmits<{
	set:[hour:number];
	toggle:[];
}>();

/** The ring, in the picture's own units: the picture's side, its middle, the band the sun goes round, and the window in it. */
const RING = { size: 80, mid: 40, band: 33, pane: 26 } as const;
/** Stars in the window at night: where they stand, how big, and when each twinkles, s. */
const STARS = [
	{ x: 28, y: 27, size: 1.8, delay: 0 }, { x: 37, y: 20, size: 1.3, delay: 1.1 }, { x: 51, y: 25, size: 1.6, delay: 2.3 },
	{ x: 44, y: 31, size: 1.1, delay: 0.6 }, { x: 31, y: 34, size: 1.1, delay: 1.7 }, { x: 56, y: 34, size: 1.3, delay: 2.8 },
];
/** The gems set in the band: midnight, dawn, noon and dusk. */
const QUARTERS = [0, 6, 12, 18];
/** The sky's colors round the day, by hour: night at the ends, dawn and dusk low on either side, the blue of day on top. */
const SKY:readonly [hour:number, color:string][] = [
	[0, '#141b3d'], [4.5, '#26326e'], [6, '#c76a8a'], [7, '#ffb36b'], [9, '#a5d8ff'], [12, '#6fb8ff'],
	[15, '#a5d8ff'], [17.5, '#ffc06a'], [18.8, '#ff7048'], [20, '#6a3f8f'], [21.5, '#26326e'], [24, '#141b3d'],
];
/** The moon's crescent round the knob's middle: the part of a disc of 12 that a disc of 10 off to its upper right leaves lit. */
const CRESCENT = 'M0,-12A12,12 0 1 0 11.08,4.61A10,10 0 0 1 0,-12Z';
/** How long the swap of sun and moon bursts, ms. */
const BURST_MS = 1400;

/** Where `hour` stands on the band: midnight at the foot, dawn on the left, noon at the top, dusk on the right. */
function pointAt(hour:number):{ x:number; y:number } {
	const a = (2 * Math.PI * hour) / 24;
	return { x: RING.mid - RING.band * Math.sin(a), y: RING.mid + RING.band * Math.cos(a) };
}

/** `from` to `to` at `t`, two colors written `#rrggbb`, as CSS reads a color. */
function mixed(from:string, to:string, t:number):string {
	const channel = (c:string, i:number):number => parseInt(c.slice(1 + i * 2, 3 + i * 2), 16);
	return `rgb(${[0, 1, 2].map((i) => Math.round(channel(from, i) + (channel(to, i) - channel(from, i)) * t)).join(', ')})`;
}

/** `#rrggbb` of a color `rgb(r, g, b)`. */
function hexOf(rgb:string):string {
	return `#${(rgb.match(/\d+/g) ?? []).map((n) => Number(n).toString(16).padStart(2, '0')).join('')}`;
}

/** The sky's color at `hour`, between the two of {@link SKY} round it. */
function skyAt(hour:number):string {
	const next = SKY.findIndex(([h]) => h >= hour);
	const [h1, c1] = SKY[Math.max(0, next)]!;
	const [h0, c0] = SKY[Math.max(0, next - 1)]!;
	return mixed(c0, c1, h1 === h0 ? 0 : (hour - h0) / (h1 - h0));
}


/** How far `x` is from `from` to `to`, 0 to 1, eased at both ends. */
function ease(x:number, from:number, to:number):number {
	const t = clamp((x - from) / (to - from), 0, 1);
	return t * t * (3 - 2 * t);
}

/** How much it is day at `hour`: 0 at night, 1 by day, eased over dawn and dusk. */
function daylightAt(hour:number):number {
	return ease(hour, 5.2, 6.6) * (1 - ease(hour, 18.6, 19.8));
}

/** The button's glyphs: two bars while the day goes round, to stop it; a wedge while it stands, to let it go on. */
const PAUSE = 'M-3.2,-3.4H-0.9V3.4H-3.2ZM0.9,-3.4H3.2V3.4H0.9Z';
const PLAY = 'M-2.2,-3.8L3.8,0L-2.2,3.8Z';
/** What the knob snaps to, in hours. */
const STEP = 0.5;
/** Where the knob is dragged to, until let go. */
const dragged = ref<number | undefined>();
const hour = computed(() => dragged.value ?? props.hour);
/** The hour as a clock reads it: `18:30`. */
const clock = computed(() => `${Math.floor(hour.value)}:${String(Math.floor((hour.value % 1) * 60)).padStart(2, '0')}`);
const knob = computed(() => pointAt(hour.value));
const daylight = computed(() => daylightAt(hour.value));
const isDay = computed(() => daylight.value >= 0.5);
/** The window's colors at this hour, worked out here so each paint is a plain color: the sky low and overhead, and the near and far hills. */
const colors = computed(() => {
	const sky = skyAt(hour.value);
	return { sky, overhead: mixed('#0a0f2e', hexOf(sky), 0.45), hills: mixed('#141a34', '#5d8a46', daylight.value), farHills: mixed('#2e3462', '#9cc0a0', daylight.value) };
});
/** This dial's own ids for what its paints point at, so two dials on a page never paint with each other's. */
const uid = useId();
const id = (name:string):string => `sky-dial-${uid}-${name}`;
const paint = (name:string):string => `url(#${id(name)})`;

/** A burst where the sun and the moon trade places, keyed so each crossing plays anew. */
const burst = ref<{ key:number; isDay:boolean } | undefined>();
let burstTimer:ReturnType<typeof setTimeout> | undefined;

const svg = ref<SVGSVGElement | null>(null);

/** The hour the band has under the pointer at `x`, `y` on the screen, snapped to {@link STEP}. */
function hourUnder(x:number, y:number):number {
	const toPicture = svg.value?.getScreenCTM()?.inverse();
	if (!toPicture) {
		return hour.value;
	}
	const at = new DOMPoint(x, y).matrixTransform(toPicture);
	const a = Math.atan2(RING.mid - at.x, at.y - RING.mid);
	return round(Math.round(((((a / (2 * Math.PI)) * 24) + 24) % 24) / STEP) * STEP, 2) % 24;
}


/** The knob moved to `to`: the hour set at once, so the sky follows the hand. */
function moveTo(to:number):void {
	if (to === hour.value) {
		return;
	}
	if (dragged.value !== undefined) {
		dragged.value = to;
	}
	emit('set', to);
}

// A burst where the sun and the moon trade places, by hand or as the day goes round.
watch(isDay, (day) => {
	clearTimeout(burstTimer);
	burst.value = { key: performance.now(), isDay: day };
	burstTimer = setTimeout(() => {
		burst.value = undefined;
	}, BURST_MS);
});

function grab(event:PointerEvent):void {
	if (props.readonly) {
		return;
	}
	(event.currentTarget as Element).setPointerCapture(event.pointerId);
	dragged.value = hour.value;
	moveTo(hourUnder(event.clientX, event.clientY));
}

function drag(event:PointerEvent):void {
	if (dragged.value !== undefined) {
		moveTo(hourUnder(event.clientX, event.clientY));
	}
}

function letGo():void {
	dragged.value = undefined;
}

function step(event:KeyboardEvent):void {
	if (props.readonly) {
		return;
	}
	const by = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[event.key];
	if (by === undefined) {
		return;
	}
	event.preventDefault();
	// From the step it is nearest, round the ring: midnight follows the last hour.
	moveTo((Math.round(hour.value / STEP) * STEP + by * STEP + 24) % 24);
}

onBeforeUnmount(() => clearTimeout(burstTimer));

</script>

<template>
	<div class="sky-dial" :class="{ day: isDay, held: dragged !== undefined, readonly }" :style="{ '--daylight': daylight }">
		<svg
			ref="svg"
			:viewBox="`0 0 ${RING.size} ${RING.size}`"
			:role="readonly ? 'img' : 'slider'"
			:tabindex="readonly ? undefined : 0"
			aria-label="time of day"
			aria-valuemin="0"
			aria-valuemax="24"
			:aria-valuenow="hour"
			:aria-valuetext="clock"
			@pointerdown="grab"
			@pointermove="drag"
			@pointerup="letGo"
			@pointercancel="letGo"
			@keydown="step"
		>
			<defs>
				<linearGradient :id="id('brass')" x1="0" x2="0.4" y1="0" y2="1">
					<stop offset="0" stop-color="#fff1bf" />
					<stop offset="0.35" stop-color="#e9b94e" />
					<stop offset="0.7" stop-color="#b07a24" />
					<stop offset="1" stop-color="#6e4614" />
				</linearGradient>
				<linearGradient :id="id('window')" x1="0" x2="0" y1="0" y2="1">
					<stop offset="0" :stop-color="colors.overhead" />
					<stop offset="0.55" :stop-color="colors.sky" />
				</linearGradient>
				<radialGradient :id="id('glow')">
					<stop offset="0.55" :stop-color="colors.sky" stop-opacity="0.55" />
					<stop offset="1" :stop-color="colors.sky" stop-opacity="0" />
				</radialGradient>
				<radialGradient :id="id('glass')" cx="0.5" cy="0.25" r="0.75">
					<stop offset="0" stop-color="#fff" stop-opacity="0.35" />
					<stop offset="0.5" stop-color="#fff" stop-opacity="0" />
				</radialGradient>
				<radialGradient :id="id('sun')" cx="0.36" cy="0.32" r="0.75">
					<stop offset="0" stop-color="#fffbe8" />
					<stop offset="0.45" stop-color="#ffd24a" />
					<stop offset="1" stop-color="#d9661a" />
				</radialGradient>
				<radialGradient :id="id('moon')" cx="0.36" cy="0.32" r="0.75">
					<stop offset="0" stop-color="#fffdf2" />
					<stop offset="0.55" stop-color="#e3e9ff" />
					<stop offset="1" stop-color="#a7b8ea" />
				</radialGradient>
				<radialGradient :id="id('shade')" cx="0.5" cy="0.5" r="0.5">
					<stop offset="0.6" stop-color="#000" stop-opacity="0" />
					<stop offset="1" stop-color="#000" stop-opacity="0.5" />
				</radialGradient>
				<radialGradient :id="id('aura')">
					<stop offset="0" class="aura-heart" />
					<stop offset="1" class="aura-edge" />
				</radialGradient>
				<clipPath :id="id('ball')">
					<circle r="12" />
				</clipPath>
				<clipPath :id="id('pane')">
					<circle :cx="RING.mid" :cy="RING.mid" :r="RING.pane" />
				</clipPath>
			</defs>

			<!-- The sky's own light round the whole dial -->
			<circle class="glow" :cx="RING.mid" :cy="RING.mid" :r="RING.mid" :fill="paint('glow')" />

			<!-- The window: the sky at this hour over the land, its stars, the turning star net, and the hour engraved below -->
			<g :clip-path="paint('pane')">
				<rect x="0" y="0" :width="RING.size" :height="RING.size" :fill="paint('window')" />
				<g class="stars" :style="{ opacity: 1 - daylight }">
					<path
						v-for="s in STARS"
						:key="`${s.x}`"
						class="star"
						:style="{ animationDelay: `${-s.delay}s`, transformOrigin: `${s.x}px ${s.y}px` }"
						:d="`M${s.x},${s.y - s.size}L${s.x + s.size * 0.3},${s.y - s.size * 0.3}L${s.x + s.size},${s.y}L${s.x + s.size * 0.3},${s.y + s.size * 0.3}L${s.x},${s.y + s.size}L${s.x - s.size * 0.3},${s.y + s.size * 0.3}L${s.x - s.size},${s.y}L${s.x - s.size * 0.3},${s.y - s.size * 0.3}Z`"
					/>
				</g>
				<g class="rete" :style="{ transformOrigin: `${RING.mid}px ${RING.mid}px` }">
					<circle :cx="RING.mid" :cy="RING.mid" r="18" />
					<circle :cx="RING.mid + 5" :cy="RING.mid - 3" r="11" />
					<path v-for="a in 6" :key="a" :transform="`rotate(${a * 30} ${RING.mid} ${RING.mid})`" :d="`M${RING.mid},${RING.mid - RING.pane}V${RING.mid + RING.pane}`" />
				</g>
				<path class="hills" :fill="colors.farHills" :d="`M0,${RING.mid + 2}C13,${RING.mid - 2} 23,${RING.mid - 3} 35,${RING.mid}S55,${RING.mid - 4} 80,${RING.mid + 1}V80H0Z`" />
				<path class="hills" :fill="colors.hills" :d="`M0,${RING.mid + 5}C12,${RING.mid + 1} 22,${RING.mid + 2} 32,${RING.mid + 4}S52,${RING.mid} 62,${RING.mid + 3}S75,${RING.mid + 5} 80,${RING.mid + 4}V80H0Z`" />
				<path class="horizon" :d="`M0,${RING.mid + 5}C12,${RING.mid + 1} 22,${RING.mid + 2} 32,${RING.mid + 4}S52,${RING.mid} 62,${RING.mid + 3}S75,${RING.mid + 5} 80,${RING.mid + 4}`" />
				<text class="hour" :x="RING.mid" :y="RING.mid + (readonly ? 15 : 19)" :fill="paint('brass')">{{ clock }}</text>
				<circle class="glass" :cx="RING.mid" :cy="RING.mid" :r="RING.pane" :fill="paint('glass')" />
			</g>
			<circle class="pane-rim" :cx="RING.mid" :cy="RING.mid" :r="RING.pane" />

			<!-- In the middle, a brass button that stops the day going round, or lets it go on: its glyph engraved -->
			<g
				v-if="!readonly"
				class="day-button"
				role="button"
				tabindex="0"
				:aria-label="isRunning ? 'pause the day' : 'let the day go on'"
				:transform="`translate(${RING.mid} ${RING.mid - 4})`"
				@pointerdown.stop
				@click.stop="emit('toggle')"
				@keydown.enter.space.stop.prevent="emit('toggle')"
			>
				<circle class="button-ink" r="8.6" />
				<circle r="7.8" :fill="paint('brass')" />
				<circle class="button-bevel" r="6.1" />
				<path class="glyph-light" :d="isRunning ? PAUSE : PLAY" transform="translate(0 0.6)" />
				<path class="button-glyph" :d="isRunning ? PAUSE : PLAY" />
			</g>

			<!-- The engraved brass band the sun and the moon go round: an hour a notch, the quarters set with gems -->
			<circle class="band-ink" :cx="RING.mid" :cy="RING.mid" :r="RING.band" />
			<circle class="band" :cx="RING.mid" :cy="RING.mid" :r="RING.band" :stroke="paint('brass')" />
			<circle class="band-glint" :cx="RING.mid" :cy="RING.mid" :r="RING.band" />
			<path
				v-for="h in 24"
				:key="h"
				class="notch"
				:class="{ long: h % 6 === 0 }"
				:transform="`translate(${pointAt(h).x} ${pointAt(h).y}) rotate(${h * 15})`"
				:d="h % 6 === 0 ? 'M0,-3.2V3.2' : 'M0,-1.8V1.8'"
			/>
			<g v-for="h in QUARTERS" :key="`gem${h}`" :transform="`translate(${pointAt(h).x} ${pointAt(h).y})`">
				<circle class="gem" r="2" :class="{ dusk: h === 6 || h === 18, night: h === 0 }" />
				<circle class="gem-shine" cx="-0.6" cy="-0.7" r="0.6" />
			</g>

			<!-- The knob: the sun by day, the moon by night, a glass orb in a turning setting -->
			<g class="knob" :transform="`translate(${knob.x} ${knob.y})`">
				<circle class="aura" r="34" :fill="paint('aura')" />
				<g class="knob-body">
					<!-- By day the sun: a glass orb of gold in a turning ring of rays -->
					<g class="sun" :style="{ opacity: daylight }">
						<g class="rays">
							<path v-for="a in 8" :key="a" class="ray" :transform="`rotate(${a * 45})`" d="M0,-21L2.4,-15.5L0,-13.5L-2.4,-15.5Z" />
						</g>
						<circle class="socket" r="12.6" />
						<circle r="12" :fill="paint('sun')" />
						<g :clip-path="paint('ball')">
							<g class="mist">
								<path d="M-12,2C-8,-6 2,-8 11,-3" />
								<path d="M-10,8C-4,2 4,4 12,3" />
							</g>
						</g>
						<path class="glyph" d="M-3,-5L2,-2L-2,2L3,5" />
						<circle r="12" :fill="paint('shade')" />
						<ellipse class="shine" cx="-4.4" cy="-6" rx="4.2" ry="2.4" transform="rotate(-35 -4.4 -6)" />
						<circle class="shine small" cx="5.5" cy="-7.5" r="0.9" />
						<circle class="outline" r="12" />
					</g>
					<!-- By night the moon: a pale crescent, its craters and a cool glow -->
					<g class="moon" :style="{ opacity: 1 - daylight }" transform="rotate(-20)">
						<path class="crescent" :fill="paint('moon')" :d="CRESCENT" />
						<circle class="crater" cx="-6" cy="-3" r="1.7" />
						<circle class="crater" cx="-3.5" cy="5.5" r="1.2" />
						<circle class="crater" cx="-8.5" cy="3.5" r="0.8" />
						<path class="moon-shine" d="M-7.5,-6.5A9.8,9.8 0 0 1 -4,-9" />
						<path class="outline" :d="CRESCENT" />
					</g>
				</g>
			</g>
		</svg>
		<span
			v-if="burst"
			:key="burst.key"
			class="burst"
			:class="burst.isDay ? 'hue-gold' : 'hue-blue'"
			:style="{ left: `${(knob.x / RING.size) * 100}%`, top: `${(knob.y / RING.size) * 100}%` }"
		><HudBurst :sparks="8" /></span>
	</div>
</template>

<style scoped>
/* Stands on the world by itself (no card), as the goal orbs do: a brass astrolabe ring round a window onto the sky. */
.sky-dial {
	position: relative;
	/* The knob keeps the arc's size: 1.15 px to the picture's unit. */
	width: var(--dial-width);
	margin: 0 auto;
	pointer-events: none;
}

svg {
	/* Over the burst, so its shafts fan out from behind the sun or the moon. */
	position: relative;
	z-index: 1;
	display: block;
	width: 100%;
	height: auto;
	overflow: visible;
	pointer-events: auto;
	cursor: grab;
	touch-action: none;
	outline: none;
	filter: drop-shadow(var(--shadow));
}

.held svg {
	cursor: grabbing;
}

.readonly svg {
	cursor: default;
}

.day-button {
	cursor: pointer;
	outline: none;
	transition: transform var(--quick) var(--ease-pop), filter var(--quick) var(--ease-out);
}

.day-button:hover,
.day-button:focus-visible {
	filter: drop-shadow(0 0 3px #ffd86a) brightness(1.08);
}

.day-button:active {
	filter: brightness(0.92);
}

.button-ink {
	fill: var(--ink);
}

/* An engraved ring inside the button's rim */
.button-bevel {
	fill: none;
	stroke: #7a5418;
	stroke-width: 0.6;
	opacity: 0.7;
}

.button-glyph {
	fill: #4a2c10;
}

.glyph-light {
	fill: #fff3c4;
	opacity: 0.7;
}

.glow {
	pointer-events: none;
	transition: opacity 400ms var(--ease-out);
}

.rete {
	fill: none;
	stroke: #ffe7a0;
	stroke-width: 0.6;
	opacity: 0.28;
	animation: turn 120s linear infinite;
}

/* Lit as the hour lights the land */
.hills {
	transition: fill 400ms var(--ease-out);
}

.horizon {
	fill: none;
	stroke: var(--ink);
	stroke-width: 1.4;
}

/* The hour, engraved in brass on the land */
.hour {
	font: 800 10px var(--font);
	font-variant-numeric: tabular-nums;
	letter-spacing: 0.05em;
	text-anchor: middle;
	stroke: var(--ink);
	stroke-width: 1.8;
	stroke-linejoin: round;
	paint-order: stroke;
}

.pane-rim {
	fill: none;
	stroke: var(--ink);
	stroke-width: 2;
}

.band-ink {
	fill: none;
	stroke: var(--ink);
	stroke-width: 10;
}

.band {
	fill: none;
	stroke-width: 7.4;
}

/* A glint running round the brass */
.band-glint {
	fill: none;
	stroke: rgba(255, 255, 255, 0.8);
	stroke-width: 2;
	stroke-linecap: round;
	stroke-dasharray: 8 199;
	animation: glint-round 5s linear infinite;
	mix-blend-mode: soft-light;
}

.notch {
	stroke: #5a3a1a;
	stroke-width: 1;
	stroke-linecap: round;
	opacity: 0.75;
}

.notch.long {
	stroke-width: 1.4;
	opacity: 1;
}

.gem {
	fill: #7fd0ff;
	stroke: var(--ink);
	stroke-width: 0.8;
}

.gem.dusk {
	fill: #ff8a5a;
}

.gem.night {
	fill: #8a78ff;
}

.gem-shine {
	fill: #fff;
	opacity: 0.85;
}

.star {
	fill: #fffbe8;
	filter: drop-shadow(0 0 2px #dff0ff);
	animation: twinkle 3.4s ease-in-out infinite;
}

.stars {
	transition: opacity 400ms var(--ease-out);
}

.knob-body {
	transition: transform var(--quick) var(--ease-pop);
	filter: drop-shadow(0 0 3px #e8f0ff) drop-shadow(0 0 8px #8fb4ff);
	animation: moon-glow 2.6s ease-in-out infinite;
}

.day .knob-body {
	filter: drop-shadow(0 0 6px #ffc94a);
	animation: sun-glow 2.4s ease-in-out infinite;
}

svg:hover .knob-body,
svg:focus-visible .knob-body,
.held .knob-body {
	transform: scale(1.12);
}

.rays {
	animation: turn 24s linear infinite;
}

.ray {
	fill: var(--gold);
	stroke: var(--ink);
	stroke-width: 0.9;
	stroke-linejoin: round;
}

/* The light the sun or the moon sheds on the sky round it */
.aura-heart {
	stop-color: #b9d0ff;
	stop-opacity: 0.45;
}

.aura-edge {
	stop-color: #b9d0ff;
	stop-opacity: 0;
}

.day .aura-heart,
.day .aura-edge {
	stop-color: #ffd86a;
}

.aura {
	pointer-events: none;
}

.socket {
	fill: var(--ink);
}

.mist path {
	fill: none;
	stroke: #fff;
	stroke-width: 2.2;
	stroke-linecap: round;
	opacity: 0.4;
}

.mist {
	animation: turn 9s linear infinite;
}

.glyph {
	fill: none;
	stroke: #fff;
	filter: drop-shadow(0 0 1.5px #fff3c4) drop-shadow(0 0 2.5px #ffb02e);
	stroke-width: 1.6;
	stroke-linecap: round;
	stroke-linejoin: round;
}

.crater {
	fill: #9fb0de;
	opacity: 0.55;
}

.moon-shine {
	fill: none;
	stroke: #fff;
	stroke-width: 1.6;
	stroke-linecap: round;
	opacity: 0.8;
}

.shine {
	fill: #fff;
	opacity: 0.75;
}

.shine.small {
	opacity: 0.6;
}

.outline {
	fill: none;
	stroke: var(--ink);
	stroke-width: 1.4;
}

.burst {
	position: absolute;
	width: 44px;
	height: 44px;
	transform: translate(-50%, -50%);
}

@keyframes glint-round {
	from { stroke-dashoffset: 207; }
	to { stroke-dashoffset: 0; }
}

@keyframes turn {
	to { transform: rotate(360deg); }
}

@keyframes sun-glow {
	0%, 100% { filter: drop-shadow(0 0 5px #ffc94a); }
	50% { filter: drop-shadow(0 0 11px #ffb02e) brightness(1.1); }
}

@keyframes moon-glow {
	0%, 100% { filter: drop-shadow(0 0 3px #e8f0ff) drop-shadow(0 0 8px #8fb4ff); }
	50% { filter: drop-shadow(0 0 4px #f2f6ff) drop-shadow(0 0 14px #a9c6ff) brightness(1.08); }
}

@keyframes twinkle {
	0%, 100% { transform: scale(0.6); opacity: 0.5; }
	50% { transform: scale(1.15); opacity: 1; }
}

@media (prefers-reduced-motion: reduce) {
	.rays,
	.mist,
	.star,
	.rete,
	.band-glint,
	.knob-body {
		animation: none;
	}
}
</style>
