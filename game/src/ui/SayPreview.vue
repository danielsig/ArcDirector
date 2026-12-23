<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue';

/**
 * A scene's `starters` typed one by one into the glass say box of a talk with its gamemaster (HudSay), held a moment and
 * taken back: what the main menu shows over a hovered card, so the scene reads as one to talk to. With reduced motion it
 * shows the first, written whole.
 */
const props = defineProps<{
	/** Who the box asks (`Scene.agentChat`); `''` for none. */
	agent:string;
	starters:readonly string[];
}>();

/** Milliseconds per letter typed, give or take {@link JITTER}. */
const TYPE_MS = 62;
const JITTER = 0.6;
/** Extra pause after a space or a mark, as a hand finishes a word. */
const WORD_PAUSE_MS = 90;
/** Milliseconds per letter taken back: faster than typing, as a held key. */
const ERASE_MS = 22;
/** How long a request stands whole, and the empty box before the next. */
const HOLD_MS = 1700;
const EMPTY_MS = 550;

const shown = ref('');
const isTyping = ref(false);
let timer:ReturnType<typeof setTimeout> | undefined;

function after(ms:number, next:()=>void):void {
	timer = setTimeout(next, ms);
}

function type(index:number, length:number):void {
	const text = props.starters[index % props.starters.length]!;
	isTyping.value = length < text.length;
	shown.value = text.slice(0, length);
	if (!isTyping.value) {
		after(HOLD_MS, () => erase(index, length));
		return;
	}
	const mark = /[\s,.!?:]/.test(text[length - 1] ?? '') ? WORD_PAUSE_MS : 0;
	after(TYPE_MS * (1 + JITTER * (Math.random() - 0.5)) + mark, () => type(index, length + 1));
}

function erase(index:number, length:number):void {
	isTyping.value = length > 0;
	shown.value = shown.value.slice(0, length);
	if (!isTyping.value) {
		after(EMPTY_MS, () => type(index + 1, 0));
		return;
	}
	after(ERASE_MS, () => erase(index, length - 1));
}

onMounted(() => {
	if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
		shown.value = props.starters[0] ?? '';
		return;
	}
	after(EMPTY_MS, () => type(0, 0));
});
onUnmounted(() => clearTimeout(timer));
</script>

<template>
	<div class="say-preview" aria-hidden="true">
		<p v-if="agent" class="who"><span class="rune" />{{ agent }}</p>
		<div class="field">
			<div class="line">
				<span class="text"><span v-if="shown">{{ shown }}</span><span v-else class="placeholder">{{ agent ? `Ask ${agent} to build…` : 'Say something…' }}</span><span class="caret" :class="{ typing: isTyping }" /></span>
			</div>
			<span class="send" :class="{ ready: shown }">↑</span>
		</div>
	</div>
</template>

<style scoped>
/* The glass say box of a talk with a gamemaster (HudSay's `.agent`), drawn as it looks, with no field to type in. */
.say-preview {
	width: min(600px, 92vw);
	display: flex;
	flex-direction: column;
	align-items: center;
	gap: 8px;
	font-family: var(--font);
	color: var(--glass-text);
	pointer-events: none;
}

/* Who is asked: the gamemaster's turning rune and its name, over the world. */
.who {
	display: flex;
	align-items: center;
	gap: 9px;
	margin: 0;
	font-size: 14px;
	font-weight: 700;
	letter-spacing: 0.04em;
	color: var(--on-world);
	text-shadow: var(--on-world-edge);
}

.rune {
	width: 9px;
	height: 9px;
	background: linear-gradient(135deg, #fff3c4, var(--gold) 45%, #b58cff);
	border-radius: 2px;
	transform: rotate(45deg);
	box-shadow: 0 0 10px rgba(233, 196, 106, 0.75);
	animation: turn 1.6s linear infinite;
}

.field {
	position: relative;
	width: 100%;
	box-sizing: border-box;
	padding: 15px 60px 15px 22px;
	font-family: var(--font-mono);
	font-size: 15px;
	line-height: 1.2;
	color: #fff6dc;
	background: var(--glass-facet), var(--glass);
	border: 1px solid var(--gold);
	border-radius: 22px;
	box-shadow: 0 14px 44px rgba(10, 6, 14, 0.55), 0 0 30px rgba(181, 140, 255, 0.2), inset 0 1px 0 rgba(255, 255, 255, 0.1);
}

/* Left-aligned while it fits; past the edge, its start slides out of sight so the caret stays in view, as a field scrolls. */
.line {
	display: flex;
	justify-content: flex-end;
	overflow: hidden;
	white-space: pre;
}

.text {
	flex: 1 0 auto;
}

.placeholder {
	color: var(--glass-text);
	opacity: 0.72;
}

/* The gold caret: steady while letters come, blinking while they rest. */
.caret {
	display: inline-block;
	width: 2px;
	height: 1.15em;
	margin-left: 1px;
	vertical-align: -0.2em;
	background: var(--gold);
	animation: blink 1.05s steps(1) infinite;
}

.caret.typing {
	animation: none;
}

.send {
	position: absolute;
	top: 50%;
	right: 10px;
	width: 34px;
	height: 34px;
	display: flex;
	align-items: center;
	justify-content: center;
	transform: translateY(-50%);
	font: 700 18px/1 var(--font);
	color: #2a1a0c;
	background: linear-gradient(135deg, #fff3c4, var(--gold));
	border-radius: 50%;
	opacity: 0.25;
	transition: opacity var(--quick);
}

.send.ready {
	opacity: 1;
}

@keyframes blink {
	50% {
		opacity: 0;
	}
}

@keyframes turn {
	to {
		transform: rotate(405deg);
	}
}

@media (prefers-reduced-motion: reduce) {
	.rune,
	.caret {
		animation: none;
	}
}
</style>
