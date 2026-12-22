<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { STOCK_SPOTS, type JsonValue } from 'arc-director';
import { compact } from 'arc-director/utils';
import { spaced } from '../spaced';
import type { HudModel } from './hud-model';
import { sessionKey } from './session-key';
import HudPanel from './HudPanel.vue';
import { slotStyle } from './slot-style';

const props = defineProps<{
	hud:HudModel;
	/** The HUD's own parts at the edges of the screen (hearts, buttons, the say box, the minimap), as they stand now: the panels keep clear of them. */
	furniture:()=>readonly Element[];
}>();

/** The spots whose panels lay their rows side by side, a hotbar's way. */
const ACROSS = new Set(['top_center', 'bottom_center']);

const session = inject(sessionKey);
const root = ref<HTMLElement | null>(null);
/** Each spot's element, by spot. */
const spotEls = new Map<string, HTMLElement>();
/** How far each spot stands in from its edge to clear the HUD's own parts, px, by spot. */
const clear = ref<{ [spot:string]:number }>({});

/** The panels on the player's screen with no slot of the screen's layout, by the spot they stand at, each spot's in the order they were put up. */
const spots = computed(() => STOCK_SPOTS.map((spot) => ({ spot, panels: props.hud.screen.filter(({ panel, slot }) => !slot && panel.at === spot) })).filter(({ panels }) => panels.length > 0));
/** The panels the screen's layout places, each at its slot. */
const placed = computed(() => props.hud.screen.filter(({ slot }) => slot));

/** The boxes `el` covers: its own, or where it spans the whole screen (a root that only places its parts), its parts'. */
function boxesOf(el:Element, screen:DOMRect):DOMRect[] {
	const box = el.getBoundingClientRect();
	if (box.width < screen.width || box.height < screen.height) {
		return box.width > 0 && box.height > 0 ? [box] : [];
	}
	return [...el.children].flatMap((part) => boxesOf(part, screen));
}

/** For each top and bottom spot, how far in from its edge the furniture across its width reaches; middle spots clear nothing. */
function measure():void {
	if (!root.value) {
		return;
	}
	const screen = root.value.getBoundingClientRect();
	const boxes = props.furniture().flatMap((el) => boxesOf(el, screen));
	const next:{ [spot:string]:number } = {};
	for (const [spot, el] of spotEls) {
		const { left, right } = el.getBoundingClientRect();
		const across = boxes.filter((box) => box.right > left && box.left < right);
		if (spot.startsWith('top_')) {
			next[spot] = Math.max(0, ...across.filter((box) => box.top < screen.top + screen.height / 2).map((box) => box.bottom - screen.top));
		} else if (spot.startsWith('bottom_')) {
			next[spot] = Math.max(0, ...across.filter((box) => box.bottom > screen.top + screen.height / 2).map((box) => screen.bottom - box.top));
		}
	}
	clear.value = next;
}

function setSpot(spot:string, el:Element | null):void {
	if (el instanceof HTMLElement) {
		spotEls.set(spot, el);
	} else {
		spotEls.delete(spot);
	}
}

// A part of the HUD that comes, goes or changes size, or a panel that does, moves the clear lines.
const resized = new ResizeObserver(measure);
const observed = new Set<Element>();
const changed = new MutationObserver(() => {
	observe();
	measure();
});

/** Watches the screen, its spots and the furniture as they stand now for a change of size, each once. */
function observe():void {
	const now = new Set(compact([root.value, ...spotEls.values(), ...props.furniture()]));
	for (const el of observed) {
		if (!now.has(el)) {
			observed.delete(el);
			resized.unobserve(el);
		}
	}
	for (const el of now) {
		if (!observed.has(el)) {
			observed.add(el);
			resized.observe(el);
		}
	}
}

onMounted(() => {
	if (root.value?.parentElement) {
		changed.observe(root.value.parentElement, { childList: true });
	}
	observe();
});
watch(() => props.hud.screen, () => requestAnimationFrame(() => {
	observe();
	measure();
}), { immediate: true });
onBeforeUnmount(() => {
	resized.disconnect();
	changed.disconnect();
});

function operate(panel:string, control:string, to?:JsonValue):void {
	session?.value?.operate(panel, control, to);
}
</script>

<template>
	<div ref="root" class="screen">
		<section v-for="{ panel, rows, slot } in placed" :key="panel.name" class="panel placed" :style="slotStyle(slot!)">
			<h3>{{ spaced(panel.name ?? '') }}</h3>
			<HudPanel :rows="rows" @operate="(control, to) => operate(panel.name!, control, to)" />
		</section>
		<div
			v-for="{ spot, panels } in spots"
			:key="spot"
			:ref="(el) => setSpot(spot, el as Element | null)"
			class="spot"
			:class="spot"
			:style="{ '--clear': `${clear[spot] ?? 0}px` }"
		>
			<section v-for="{ panel, rows } in panels" :key="panel.name" class="panel">
				<h3>{{ spaced(panel.name ?? '') }}</h3>
				<HudPanel :rows="rows" :isAcross="ACROSS.has(spot)" @operate="(control, to) => operate(panel.name!, control, to)" />
			</section>
		</div>
	</div>
</template>

<style scoped>
/* Over the HUD's own hints and the welcome (HudInvitation), which come before it, so what the game puts up is read first; under the character tooltip and the menu. */
.screen {
	--margin: 16px;
	position: absolute;
	z-index: var(--z-overlay);
	inset: 0;
	pointer-events: none;
}

.spot {
	position: absolute;
	display: flex;
	flex-direction: column;
	gap: 8px;
	max-width: min(320px, 40vw);
}

/* --clear: how far the HUD's own parts reach in from this spot's edge across its width (measured). */
.top_left,
.top_center,
.top_right {
	top: calc(var(--clear) + var(--margin));
}

.middle_left,
.center,
.middle_right {
	top: 50%;
	transform: translateY(-50%);
}

.bottom_left,
.bottom_center,
.bottom_right {
	bottom: calc(var(--clear) + var(--margin));
}

.top_left,
.middle_left,
.bottom_left {
	left: var(--margin);
}

.top_right,
.middle_right,
.bottom_right {
	right: var(--margin);
}

.top_center,
.bottom_center {
	left: 50%;
	transform: translateX(-50%);
}

.center {
	left: 50%;
	transform: translate(-50%, -50%);
}

.panel {
	padding: 10px 16px;
	color: var(--ink);
	font-family: var(--font);
	background: var(--parchment);
	border: var(--line) solid var(--ink);
	border-radius: var(--radius-panel);
	box-shadow: var(--shadow-panel);
	pointer-events: auto;
}

/* A panel the screen's layout places fills its slot, its rows laid out in it. */
.placed {
	position: absolute;
	display: flex;
	flex-direction: column;
	box-sizing: border-box;
	overflow: auto;
}

h3 {
	margin: 0;
	font-size: 18px;
}
</style>
