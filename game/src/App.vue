<script setup lang="ts">
import { computed, reactive, ref, shallowRef, provide, watch, onUnmounted } from 'vue';
import type { Audio } from '@arc-director/kindling';
import KindlingView from './ui/KindlingView.vue';
import HudPickup from './ui/HudPickup.vue';
import HudLayer from './ui/HudLayer.vue';
import CursorLayer from './ui/CursorLayer.vue';
import MusicPlayer from './ui/MusicPlayer.vue';
import SceneBackdrop from './ui/SceneBackdrop.vue';
import SayPreview from './ui/SayPreview.vue';
import { disposeMenuPreview, fetchPreviewsAhead } from './ui/menu-preview';
import { REVEAL, REVEAL_EASE, REVEAL_FEATHER, REVEAL_REACH, revealCovers } from './ui/menu-reveal';
import InferencePicker from './ui/InferencePicker.vue';
import MindMenu from './ui/MindMenu.vue';
import HudBench from './ui/HudBench.vue';
import { askServersAgain, inferenceSetup } from './director/inference';
import { emptyHud } from './ui/hud-model';
import { sessionKey } from './ui/session-key';
import type { Session } from './engine/Session';
import type { Scene } from './scenes/scene';
import { MENU_SCENES, SCENES } from './scenes/scene-registry';
import { clearURLSetup, clearURLView, readURLBench, readURLSetup } from './engine/url-view';
import { preloadArt } from './render/preload-art';
import { MENU_REVEAL, startMenuAudio, type MenuAudioHandle } from './audio/menu';
import { setMusicMuted } from './prefs';
import { usePrefs } from './ui/use-prefs';

preloadArt();

const params = new URLSearchParams(window.location.search);
const fromURL = params.get('scene');
const hud = reactive(emptyHud());
hud.bench = readURLBench() ?? null;
const session = shallowRef<Session | null>(null);
provide(sessionKey, session);
const linkedScene = fromURL && SCENES[fromURL] ? fromURL : null;
/** A `setup` link: the init screen comes first, and the scene or bench the link names once it is continued from. */
const setupAsked = ref(readURLSetup());
const sceneID = ref<string | null>(setupAsked.value ? null : linkedScene);
/** Where NPCs think is picked: the init screen gives way to the scene cards. A scene deep link skips it. */
const setupDone = ref(sceneID.value !== null);
// The browser model picked before is being taken up again: nothing left to pick, unless the link asks to pick again.
watch(() => inferenceSetup.resumed, (resumed) => {
	if (resumed && !setupAsked.value) {
		setupDone.value = true;
	}
}, { immediate: true });

/** Width the init screen is laid out at; less room scales it down whole rather than squeezing it. */
const SETUP_WIDTH = 700;
/** The least a narrow room scales the init screen to, so its text stays readable on a phone; narrower, it reflows to the room's width. */
const SETUP_MIN_WIDTH_SCALE = 0.85;
/** The least a short room scales it to; shorter, it scrolls. */
const SETUP_MIN_HEIGHT_SCALE = 0.5;
/** How much more room it takes to scale the init screen up again (back to full size it always goes). */
const SETUP_GROW_STEP = 0.03;
const setupPanel = ref<HTMLElement | null>(null);
const column = ref<HTMLElement | null>(null);
const title = ref<HTMLElement | null>(null);
/** The init screen's scale and its laid-out width: as large as the room under the title allows, by width and by height, up to its full size. */
const setupFit = ref({ scale: 1, width: SETUP_WIDTH });

function fitSetup():void {
	const panel = setupPanel.value;
	if (!panel || !column.value || !title.value) {
		return;
	}
	const style = getComputedStyle(column.value);
	const body = getComputedStyle(panel.parentElement!);
	const roomW = column.value.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
	const roomH = column.value.clientHeight - title.value.offsetHeight - parseFloat(style.rowGap) - parseFloat(body.paddingTop) - parseFloat(body.paddingBottom);
	const { scale, width } = setupFit.value;
	// Its height at full size, for the width it is laid out at now.
	const naturalH = panel.getBoundingClientRect().height / scale;
	const byWidth = Math.max(SETUP_MIN_WIDTH_SCALE, roomW / SETUP_WIDTH);
	const next = Math.max(SETUP_MIN_HEIGHT_SCALE, Math.min(1, byWidth, roomH / naturalH));
	// Laid out for the width alone: widened to fill the room a smaller scale leaves, its text would wrap into fewer lines,
	// and the shorter panel would allow a larger scale again, back and forth every frame.
	const nextWidth = Math.min(SETUP_WIDTH, roomW / Math.min(1, byWidth));
	// It shrinks at once to fit, but grows back only for clearly more room, so two nearly equal fits never take turns.
	const isShrinking = next < scale - 0.005;
	const isGrowing = next > scale + SETUP_GROW_STEP || (next === 1 && scale < 1);
	if (isShrinking || isGrowing || Math.abs(nextWidth - width) > 1) {
		setupFit.value = { scale: next, width: nextWidth };
	}
}

// Refits as the window, the column, the title (its logo loading) or the panel's own content (a section opening, a download's progress) changes size.
watch(setupPanel, (panel, before, onCleanup) => {
	if (!panel || !column.value || !title.value) {
		return;
	}
	const sizes = new ResizeObserver(fitSetup);
	sizes.observe(panel);
	sizes.observe(column.value);
	sizes.observe(title.value);
	onCleanup(() => sizes.disconnect());
});

const picker = ref<HTMLElement | null>(null);
const live = usePrefs();
const menuHandle = shallowRef<MenuAudioHandle | null>(null);

/**
 * The demos on the main menu, in the registry's order, each with its blurb. Card screenshots are `public/menu/<id>.jpg`,
 * full-screen stills of where each preview starts circling `public/menu/backdrop/<id>.jpg`, and the previews
 * `public/menu/preview/<id>/`; `pnpm --filter @arc-director/game backdrops` shoots and exports them all.
 */
const CARDS = MENU_SCENES;
/** Seconds a card stays hovered before its preview loads behind the menu, so a quick pass over the cards loads none. */
const PREVIEW_DELAY = 0.3;

/** The card hovered or focused: it widens and shows its blurb at once. */
const hovered = ref<string | null>(null);
/** The hovered card's scene: its `starters` are typed into a say box over the cards. */
const hoveredScene = computed(() => CARDS.find((card) => card.id === hovered.value));
/** The scene whose preview circles behind the menu, over its still once it has drawn; null shows the still, or the painted background. */
const backdrop = ref<string | null>(null);
/** Where on screen the still spreads from: the middle of the hovered card. */
const revealFrom = ref({ x: 0, y: 0 });
let backdropTimer = 0;

function preview(scene:Scene, card:EventTarget | null):void {
	const id = scene.id;
	if (hovered.value === id) {
		return;
	}
	if (card instanceof HTMLElement) {
		const r = card.getBoundingClientRect();
		revealFrom.value = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
	}
	hovered.value = id;
	menuHandle.value?.reveal(scene.reveal ?? MENU_REVEAL, revealCovers(revealFrom.value.x, revealFrom.value.y), REVEAL);
	window.clearTimeout(backdropTimer);
	backdrop.value = null;
	backdropTimer = window.setTimeout(() => {
		backdrop.value = id;
	}, PREVIEW_DELAY * 1000);
}

function unpreview():void {
	menuHandle.value?.cancelReveal();
	window.clearTimeout(backdropTimer);
	hovered.value = null;
	backdrop.value = null;
}

watch(picker, (el) => {
	menuHandle.value?.stop();
	menuHandle.value = el ? startMenuAudio(el) : null;
	if (el) {
		fetchPreviewsAhead(CARDS.map((card) => card.id));
	}
	else {
		disposeMenuPreview();
	}
});
// A model server started or stopped while the player was in another tab shows as it is now when they come back.
window.addEventListener('focus', askServersAgain);
onUnmounted(() => {
	window.removeEventListener('focus', askServersAgain);
	window.clearTimeout(backdropTimer);
	menuHandle.value?.stop();
	menuHandle.value = null;
	disposeMenuPreview();
});

const liveAudio = computed(():Audio | null => {
	if (!sceneID.value) {
		return menuHandle.value?.audio ?? null;
	}
	return session.value?.gameObject.world?.audio ?? null;
});

function kickLive():void {
	if (!sceneID.value) {
		menuHandle.value?.kick();
		return;
	}
	void session.value?.gameObject.world?.audio.resume();
}

function toggleMenuMusic():void {
	menuHandle.value?.setMuted(setMusicMuted(!live.musicMuted).musicMuted);
}

/** Leaves the init screen for the scene cards, or for the scene a `setup` link names. */
function continueFromSetup():void {
	setupDone.value = true;
	if (!setupAsked.value) {
		return;
	}
	setupAsked.value = false;
	clearURLSetup();
	sceneID.value = linkedScene;
}

function sceneHref(id:string):string {
	const url = new URL(window.location.href);
	url.searchParams.set('scene', id);
	return `${url.pathname}${url.search}`;
}

function pick(id:string, event:MouseEvent):void {
	if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
		return;
	}
	event.preventDefault();
	window.clearTimeout(backdropTimer);
	sceneID.value = id;
	window.history.replaceState({}, '', sceneHref(id));
}

function leave():void {
	hud.menuOpen = false;
	hud.guideOpen = false;
	hud.menuNotice = '';
	hud.sayOpen = false;
	hud.chatOpen = false;
	hud.aiLogOpen = false;
	sceneID.value = null;
	const url = new URL(window.location.href);
	url.searchParams.delete('scene');
	window.history.replaceState({}, '', url);
	clearURLView();
}
</script>

<template>
	<div
		v-if="!sceneID"
		ref="picker"
		class="picker"
		:style="{ '--reveal-x': `${revealFrom.x}px`, '--reveal-y': `${revealFrom.y}px`, '--reveal-time': `${REVEAL}s`, '--reveal-ease': `cubic-bezier(${REVEAL_EASE.join()})`, '--reveal-reach': `${REVEAL_REACH}vmax`, '--reveal-feather': `${REVEAL_FEATHER}px` }"
	>
		<img class="bg" src="/main_menu_background.jpg" alt="">
		<img
			v-for="card in CARDS"
			:key="card.id"
			class="still"
			:class="{ shown: hovered === card.id }"
			:src="`/menu/backdrop/${card.id}.jpg`"
			alt=""
		>
		<SceneBackdrop v-if="backdrop" :key="backdrop" class="live" :sceneID="backdrop" />
		<div ref="column" class="column" :class="{ stage: setupDone }" :style="{ '--column-width': `${SETUP_WIDTH}px` }">
			<div ref="title" class="title">
				<img class="logo" src="/text-logo.png" alt="Arc Director">
				<p class="slogan">Where NPCs write their own destiny</p>
			</div>
			<div class="body">
				<section
					v-if="!setupDone"
					ref="setupPanel"
					class="setup"
					:style="{ zoom: setupFit.scale, width: `${setupFit.width}px` }"
					aria-labelledby="setup-title"
				>
					<h2 id="setup-title">Where should NPCs think?</h2>
					<p>On your own model server, or right here in your browser.</p>
					<InferencePicker @chosen="continueFromSetup" />
				</section>
				<template v-else>
					<div class="cards" @mouseleave="unpreview">
						<Transition name="say-preview">
							<SayPreview
								v-if="hoveredScene?.starters?.length"
								:key="hoveredScene.id"
								class="say-preview"
								:agent="hoveredScene.agentChat ?? ''"
								:starters="hoveredScene.starters"
							/>
						</Transition>
						<a
							v-for="(card, i) in CARDS"
							:key="card.id"
							class="card"
							:class="{ on: hovered === card.id }"
							:style="{ '--i': i }"
							:href="sceneHref(card.id)"
							@mouseenter="preview(card, $event.currentTarget)"
							@focus="preview(card, $event.currentTarget)"
							@blur="unpreview"
							@click="pick(card.id, $event)"
						>
							<img :src="`/menu/${card.id}.jpg`" alt="">
							<span class="label">
								<b>{{ card.title }}</b>
								<span>{{ card.blurb }}</span>
							</span>
						</a>
					</div>
					<MindMenu />
				</template>
			</div>
		</div>
		<nav class="links" aria-label="Project">
			<button v-if="setupDone" type="button" title="How well each model does, on the ArcDirector, ArcSelector and ArcMaster Benches" @click="hud.bench = 'arc'">
				<!-- A gauge, its needle well past the middle; the view box is cropped to it, so it sits centered. -->
				<svg class="gauge" viewBox="2 7 20 13" aria-hidden="true">
					<path d="M3.5 17a8.5 8.5 0 1 1 17 0" />
					<path d="M12 8.5v1.6M6 11l1.1 1.1M18 11l-1.1 1.1" />
					<path d="M12 17l4.2-4.6" />
					<circle cx="12" cy="17" r="1.7" />
				</svg>
				<span>Benchmarks</span>
			</button>
			<a href="https://github.com/danielsig/ArcDirector" target="_blank" rel="noopener" title="GitHub repository">
				<img src="/logos/github.svg" alt="">
				<span>GitHub</span>
			</a>
			<a href="https://www.npmjs.com/package/arc-director" target="_blank" rel="noopener" title="arc-director on npm">
				<img src="/logos/npm.svg" alt="">
				<span>npm</span>
			</a>
			<a href="https://huggingface.co/arc-director" target="_blank" rel="noopener" title="Skaldic models on Hugging Face">
				<img class="face" src="/logos/huggingface.svg" alt="">
				<span>Skaldic</span>
			</a>
			<a class="mark" href="https://x.com/DanielSigur" target="_blank" rel="noopener" title="@DanielSigur on X">
				<img src="/logos/x.svg" alt="@DanielSigur on X">
			</a>
		</nav>
		<footer v-if="!setupDone" class="promise">
			<p>Powered by AI models on your own machine. No cloud or account needed.</p>
		</footer>
		<button
			type="button"
			class="music"
			:aria-label="live.musicMuted ? 'Music off (click to play)' : 'Music on (click to mute)'"
			:title="live.musicMuted ? 'Music off' : 'Music on'"
			:aria-pressed="!live.musicMuted"
			@click="toggleMenuMusic"
		>
			<svg viewBox="0 0 24 24" aria-hidden="true">
				<path fill="currentColor" d="M4 9v6h4l5 4V5L8 9H4z" />
				<path
					v-if="!live.musicMuted"
					fill="currentColor"
					d="M15.5 12c0-1.8-1-3.3-2.5-4.1v8.2c1.5-.8 2.5-2.3 2.5-4.1zM14 3.2v2.1c2.9.9 5 3.5 5 6.7s-2.1 5.8-5 6.7v2.1c4-.9 7-4.5 7-8.8S18 4.1 14 3.2z"
				/>
				<path v-else d="M16 9l5 6m0-6l-5 6" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
			</svg>
		</button>
		<HudBench v-if="hud.bench && !setupAsked" :hud="hud" :kind="hud.bench" />
	</div>
	<template v-else>
		<KindlingView :key="hud.boots" :hud="hud" :sceneID="sceneID" />
		<HudPickup :hud="hud" />
		<HudLayer :hud="hud" :sceneID="sceneID ?? ''" @scenes="leave" />
		<CursorLayer />
	</template>
	<MusicPlayer :audio="liveAudio" :kick="kickLive" :blocked="hud.sayOpen" />
</template>

<style scoped>
/*
 * The main menu: the painted background, or a hovered demo's still spreading from its card and then its scene live over it; the logo, and
 * a row of slanted banners, one per scene. GitHub, npm, the Skaldic models and X sit in the top right, beside the music.
 */
.picker {
	position: absolute;
	inset: 0;
	overflow: hidden;
	isolation: isolate;
	background: var(--health-track);
	font-family: var(--font);
	color: var(--ink);
}

/* Covers the screen; narrower than 16:9 keeps the knight and the witch in view. */
.bg {
	position: absolute;
	inset: 0;
	width: 100%;
	height: 100%;
	object-fit: cover;
	object-position: 66% 50%;
	pointer-events: none;
	user-select: none;
}

/* The radius of a still's soft-edged circle, animatable (a plain custom property would jump). */
@property --reveal {
	syntax: "<length>";
	inherits: false;
	initial-value: 0px;
}

/*
 * The hovered demo's still, where its scene starts: it spreads out of the card in a soft circle while it comes into focus,
 * and fades when left. Every card's loads with the menu so a hover shows one at once.
 */
.still {
	position: absolute;
	inset: 0;
	width: 100%;
	height: 100%;
	object-fit: cover;
	pointer-events: none;
	user-select: none;
	opacity: 0;
	transform: scale(1.12);
	filter: blur(10px) saturate(1.4);
	mask-image: radial-gradient(circle at var(--reveal-x) var(--reveal-y), #000 calc(var(--reveal) - var(--reveal-feather)), transparent var(--reveal));
	transform-origin: var(--reveal-x) var(--reveal-y);
	/* Leaving: fade, then reset out of sight. */
	transition: opacity var(--slow) var(--ease-out), --reveal 0s var(--slow), transform 0s var(--slow), filter 0s var(--slow);
}

.still.shown {
	z-index: 1;
	opacity: 1;
	--reveal: var(--reveal-reach);
	transform: none;
	filter: none;
	transition:
		--reveal var(--reveal-time) var(--reveal-ease),
		transform var(--reveal-time) var(--ease-out),
		filter var(--reveal-time) var(--ease-out);
}

/* The live scene, over the still it starts from. */
.live {
	z-index: 1;
}

/* Darkens the left a little so the init screen reads over the picture or the scene. */
.picker::before {
	content: "";
	position: absolute;
	inset: 0;
	z-index: 2;
	pointer-events: none;
	background: linear-gradient(90deg, var(--backdrop), transparent 55%);
}

/* The scene picker: a dusk over the top left for the title, and night rising from the bottom behind the banners. */
.picker:has(.stage)::before {
	background:
		radial-gradient(ellipse 70% 55% at 0% 0%, rgba(12, 7, 2, 0.7), transparent 70%),
		linear-gradient(0deg, rgba(12, 7, 2, 0.85), rgba(12, 7, 2, 0.35) 38%, transparent 62%);
}

/*
 * The init screen, centered in the left half of the screen, over the darkened side of the picture; a narrow window gives it the whole width.
 * It ends above the line along the foot of the screen.
 */
.column {
	position: absolute;
	z-index: 3;
	left: 0;
	width: clamp(50%, 760px, 100%);
	top: 64px;
	bottom: 40px;
	padding: 0 32px;
	box-sizing: border-box;
	display: flex;
	flex-direction: column;
	align-items: center;
	justify-content: safe center;
	gap: 22px;
}

/* The title always shows whole; what is under it scrolls when it runs past the screen (zoomed in, or a small screen), with room
 * round it so nothing lifted or glowing is cut at the scrolling box's edges. */
.body {
	--lift-room: 10px;
	width: calc(min(var(--column-width), 100%) + 2 * var(--lift-room));
	min-height: 0;
	margin: calc(-1 * var(--lift-room));
	padding: var(--lift-room);
	overflow-x: hidden;
	overflow-y: auto;
	display: flex;
	flex-direction: column;
	gap: inherit;
}

.body > * {
	flex-shrink: 0;
}

/* The init screen: a parchment box asking where NPCs think, scaled to its room (`fitSetup`). */
.setup {
	align-self: center;
	padding: 18px 22px 22px;
	background: var(--parchment);
	border: var(--line) solid var(--ink);
	border-radius: var(--radius-panel);
	box-shadow: var(--shadow-panel);
}

.setup h2 {
	margin: 0;
	font-size: 24px;
}

.setup p {
	margin: 2px 0 14px;
	font-size: 15px;
}

/* A quiet line centered along the foot of the init screen, saying where the minds run. */
.promise {
	position: absolute;
	z-index: 3;
	left: 0;
	right: 0;
	bottom: 12px;
	padding: 0 16px;
	text-align: center;
	pointer-events: none;
}

.promise p {
	margin: 0;
	font-size: 13px;
	line-height: 1.3;
	font-weight: 700;
	letter-spacing: 0.03em;
	color: var(--on-world);
	text-shadow: var(--on-world-edge);
	opacity: 0.85;
}

/* The logo with the slogan under it. */
.title {
	flex-shrink: 0;
	width: min(var(--column-width), 100%);
	display: flex;
	flex-direction: column;
	align-items: center;
	gap: 2px;
	animation: title-in 0.9s var(--ease-out) backwards;
}

/* Shrinks on a short window too, so the init screen keeps room under it. */
.logo {
	width: min(440px, 100%, 70vh);
	filter: drop-shadow(var(--shadow)) drop-shadow(0 0 18px rgba(255, 240, 200, 0.5));
}

.slogan {
	margin: 0;
	font-size: clamp(13px, 3.4vh, 20px);
	font-weight: 700;
	font-style: italic;
	letter-spacing: 0.03em;
	color: var(--on-world);
	text-shadow: var(--on-world-edge);
}

@keyframes title-in {
	from {
		opacity: 0;
		transform: scale(0.92);
		filter: blur(6px);
	}
}

/*
 * The scene picker fills the screen: the title large in the top left, the scenes as a row of slanted banners along the bottom
 * (any number fit: the hovered one widens), and and the mind's pill under them.
 */
.column.stage {
	--pad-x: clamp(20px, 4vw, 72px);
	inset: 0;
	width: auto;
	padding: 22px var(--pad-x) 20px;
	justify-content: space-between;
	align-items: stretch;
	overflow-y: auto;
	gap: 18px;
}

/* The title centered in the left half of the screen at every width, clear of the links. */
.stage .title {
	width: 50vw;
	padding: 0 24px;
	margin: 42px 0 0 calc(-1 * var(--pad-x));
}

.stage .logo {
	/* Half follows the window, half is fixed, so zooming scales it some but not all the way. */
	width: min(calc(18vw + 345px), 100%);
	filter: drop-shadow(var(--shadow)) drop-shadow(0 0 28px rgba(255, 228, 170, 0.45));
}

.stage .slogan {
	font-size: clamp(16px, 1.5vw, 26px);
	letter-spacing: 0.06em;
}

/* Shrinks the banners to fit before the picker scrolls. */
.stage .body {
	width: auto;
	margin: 0;
	padding: 0;
	overflow: visible;
	align-items: center;
	gap: 18px;
}

.stage .body > :not(.cards) {
	width: min(520px, 100%);
}

/* Banners leaning forward, side by side; their slant hangs past the row's ends, so it keeps room for it. */
.cards {
	--skew: -7deg;
	/* A share of the screen's height, and as wide as keeps the banners' shape. */
	--height: max(24vh, 110px);
	height: var(--height);
	width: min(100%, calc(var(--height) * 5));
	padding: 0 calc(0.13 * var(--height) / 2);
	box-sizing: border-box;
	position: relative;
	display: flex;
	gap: clamp(8px, 1vw, 18px);
}

/* A hovered scene's requests being typed to its gamemaster, centered over the row, clear of the lifted card. */
.say-preview {
	position: absolute;
	left: 50%;
	bottom: calc(100% + 28px);
	transform: translateX(-50%);
}

.say-preview-enter-active,
.say-preview-leave-active {
	transition: opacity var(--slow) var(--ease-out), transform var(--slow) var(--ease-out);
}

.say-preview-enter-from,
.say-preview-leave-to {
	opacity: 0;
	transform: translateX(-50%) translateY(8px);
}

/* One scene: its screenshot through a slanted gold-edged frame, its name at the foot. Hovered, it widens, glows and lifts. */
.card {
	position: relative;
	flex: 1 1 0;
	min-width: 0;
	/* Its name is sized to its own width, so it fits however many scenes share the row. */
	container-type: inline-size;
	overflow: hidden;
	border-radius: var(--radius-small);
	transform: skewX(var(--skew));
	box-shadow: 0 18px 40px rgba(0, 0, 0, 0.55);
	color: var(--on-world);
	text-decoration: none;
	cursor: pointer;
	animation: card-in 0.8s var(--ease-out) calc(0.25s + var(--i) * 0.09s) backwards;
	transition:
		flex-grow 0.5s var(--ease-out),
		transform 0.35s var(--ease-out),
		box-shadow 0.35s var(--ease-out);
}

.card.on {
	flex-grow: 2.3;
	transform: translateY(-10px) skewX(var(--skew));
	box-shadow: 0 0 36px rgba(233, 196, 106, 0.55), 0 28px 56px rgba(0, 0, 0, 0.65);
}

/* The gold edge, drawn over everything in the card so nothing in it darkens the edge. */
.card::before {
	content: "";
	position: absolute;
	inset: 0;
	z-index: 2;
	pointer-events: none;
	border-radius: inherit;
	box-shadow: inset 0 0 0 2px rgba(233, 196, 106, 0.6);
	transition: box-shadow 0.35s var(--ease-out);
}

.card.on::before {
	box-shadow: inset 0 0 0 3px var(--gold);
}

.card:focus-visible {
	outline: none;
}

.card:active {
	transform: translateY(-4px) skewX(var(--skew));
}

@keyframes card-in {
	from {
		opacity: 0;
		transform: translateY(60px) skewX(var(--skew));
	}
}

/* The screenshot, set upright again and wide enough to fill the slant. */
.card img {
	position: absolute;
	inset: 0;
	width: 100%;
	height: 100%;
	object-fit: cover;
	transform: skewX(calc(-1 * var(--skew))) scale(1.28);
	transition: transform 0.6s var(--ease-out), filter 0.35s var(--ease-out);
}

.card.on img {
	transform: skewX(calc(-1 * var(--skew))) scale(1.18);
}

/* While one is hovered the others sink into the dark. */
.cards:has(.on) .card:not(.on) img {
	filter: brightness(0.55) saturate(0.7);
}

/* A glint of light sweeping across as it is hovered. */
.card::after {
	content: "";
	position: absolute;
	inset: 0;
	pointer-events: none;
	background: linear-gradient(100deg, transparent 35%, rgba(255, 240, 200, 0.4) 50%, transparent 65%);
	transform: translateX(-130%);
}

.card.on::after {
	transform: translateX(130%);
	transition: transform 0.9s var(--ease-out);
}

/*
 * Name at the foot over a fade to dark; the blurb opens under it while hovered. The fade stands upright in the slanted card, so it
 * reaches past both sides (its text stays in place) and the card cuts it to its own shape.
 */
.label {
	--past: 25cqi;
	position: absolute;
	left: calc(-1 * var(--past));
	right: calc(-1 * var(--past));
	bottom: 0;
	padding: 48px calc(var(--past) + clamp(10px, 8cqi, 18px)) 16px;
	display: flex;
	flex-direction: column;
	gap: 4px;
	background: linear-gradient(0deg, rgba(12, 7, 2, 0.9), rgba(12, 7, 2, 0.55) 55%, transparent);
	transform: skewX(calc(-1 * var(--skew)));
	text-shadow: var(--on-world-edge);
}

.label b {
	overflow: hidden;
	white-space: nowrap;
	text-overflow: ellipsis;
	font-size: clamp(13px, 9cqi, 24px);
	letter-spacing: 0.04em;
}

.card.on .label b {
	color: var(--gold);
}

.label span {
	max-height: 0;
	overflow: hidden;
	opacity: 0;
	font-size: clamp(13px, 0.95vw, 16px);
	line-height: 1.3;
	transition: max-height 0.4s var(--ease-out), opacity 0.3s var(--ease-out);
}

.card.on .label span {
	max-height: 5em;
	opacity: 1;
	transition-delay: 0.15s;
}

/*
 * GitHub, the npm packages, the Skaldic models, and X: parchment chips in the top right, where developers look for them, centered on
 * the music button and well apart from it, so they read as links and it as a control.
 */
.links {
	--chip: 40px;
	position: absolute;
	z-index: 4;
	top: calc(14px + (var(--btn) - var(--chip)) / 2);
	right: calc(38px + var(--btn));
	display: flex;
	justify-content: flex-end;
	gap: 8px;
}

.links a,
.links button {
	display: flex;
	align-items: center;
	gap: 6px;
	height: var(--chip);
	padding: 0 14px 0 10px;
	color: var(--ink);
	background: var(--parchment);
	border: var(--line) solid var(--ink);
	border-radius: 999px;
	box-shadow: var(--shadow);
	font-size: 15px;
	font-weight: 700;
	text-decoration: none;
	transition: background var(--quick) var(--ease-out), transform var(--quick) var(--ease-out);
}

.links img {
	width: 18px;
	height: 18px;
	display: block;
}

.links img.face {
	width: 22px;
	height: 22px;
}

/* A chip with only a logo in it is a circle. */
.links a.mark {
	aspect-ratio: 1;
	padding: 0;
	justify-content: center;
}

.links a:hover,
.links button:hover {
	background: var(--gold);
	transform: translateY(-2px);
}

.links a:active,
.links button:active {
	transform: none;
}

.links a:focus-visible,
.links button:focus-visible {
	outline: var(--line-thin) solid var(--gold-deep);
	outline-offset: 2px;
}

/* Where room is short, every chip is its logo alone; its name stays for screen readers, and its title for a pointer. */
@media (max-width: 1000px), (max-height: 500px) {
	.links a,
	.links button {
		aspect-ratio: 1;
		padding: 0;
		justify-content: center;
	}

	.links a span,
	.links button span {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip-path: inset(50%);
	}
}

/* A short window (a phone on its side): the title up beside the links, smaller, and the banners free to shrink further. */
@media (max-height: 500px) {
	.column.stage {
		padding-top: 14px;
		padding-bottom: 12px;
		gap: 10px;
	}

	.stage .title {
		margin-top: 0;
		padding: 0 12px;
	}

	.stage .logo {
		width: min(calc(18vw + 345px), 100%, 62vh);
	}

	.stage .slogan {
		font-size: 13px;
		white-space: nowrap;
	}

	.stage .body {
		gap: 10px;
	}
}

/* Music on or off: a round button in the corner, as the HUD's. */
.music {
	position: absolute;
	z-index: 3;
	top: 14px;
	right: 14px;
	width: var(--btn);
	height: var(--btn);
	padding: 0;
	display: grid;
	place-items: center;
	color: var(--ink);
	background: var(--parchment);
	border: var(--line) solid var(--ink);
	border-radius: 50%;
	box-shadow: var(--shadow);
	cursor: pointer;
}

.music svg {
	width: 26px;
	height: 26px;
}

.music:focus-visible {
	outline: var(--line-thin) solid var(--gold-deep);
	outline-offset: 2px;
}

.links button {
	font: inherit;
	font-size: 15px;
	font-weight: 700;
	cursor: pointer;
}

.links .gauge {
	width: 22px;
	height: 15px;
	fill: none;
	stroke: currentColor;
	stroke-width: 2.2;
	stroke-linecap: round;
	stroke-linejoin: round;
}

.links .gauge circle {
	fill: currentColor;
	stroke: none;
}

@media (max-width: 700px) {
	.column {
		left: 16px;
		right: 16px;
		/* Under the links and the music button, and above the line along the foot, which wraps to two lines here. */
		top: 80px;
		bottom: 56px;
		width: auto;
		padding: 0;
		justify-content: flex-start;
		gap: 12px;
	}

	.logo {
		width: min(320px, 70%);
	}

	.slogan {
		font-size: 16px;
	}

	.links {
		--chip: 34px;
	}

	.links img {
		width: 16px;
		height: 16px;
	}

	.links img.face {
		width: 20px;
		height: 20px;
	}
}

/*
 * A phone held upright: the picker scrolls as one, the title, then the scenes two by two, upright and at their own size. The
 * title stands over the painting's figures here, so the dusk covers the whole top.
 */
@media (max-width: 700px) and (min-height: 501px) {
	.picker:has(.stage)::before {
		background: linear-gradient(180deg, rgba(12, 7, 2, 0.6), rgba(12, 7, 2, 0.45) 45%, rgba(12, 7, 2, 0.85));
	}

	.column.stage {
		inset: 0;
		padding: 80px 16px 16px;
		justify-content: safe center;
	}

	.stage .title {
		width: auto;
		padding: 0;
		margin: 0;
	}

	.stage .logo {
		width: min(320px, 80%);
	}

	.cards {
		--skew: 0deg;
		height: auto;
		min-height: 0;
		flex-shrink: 0;
		padding: 0;
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 10px;
	}

	.card {
		aspect-ratio: 4 / 3;
	}

	.card.on {
		transform: none;
	}

	.label {
		--past: 0px;
		padding: 28px 10px 8px;
	}
}
</style>
