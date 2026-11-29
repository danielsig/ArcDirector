<script setup lang="ts">
import { computed, inject, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import type { HudModel } from './hud-model';
import { parseSlash, slashComplete, suggestSay, type SaySuggestion } from './say-commands';
import { lsDel, lsGet, lsSet, setPrefs } from '../prefs';
import { sessionKey } from './session-key';
import { usePrefs } from './use-prefs';

const props = defineProps<{
	hud:HudModel;
}>();

const session = inject(sessionKey);
const live = usePrefs();
const root = ref<HTMLElement | null>(null);
const field = ref<HTMLInputElement | null>(null);
const draft = ref('');
const pick = ref(0);
const histKey = 'arc-director.sayHistory';
const hist = ref<string[]>([]);
const histAt = ref(-1);
const histLive = ref('');
/** Character index under the mouse, and the caret's while the field has focus; -1 for none. */
const hoverAt = ref(-1);
const caret = ref(-1);
const chipHover = ref(false);
/** A good just picked keeps its chip until the caret moves or the field is clicked. `at` is where the caret was left. */
const pinned = ref<{ start:number; at:number } | null>(null);

type Amount = { start:number; end:number; digits:number; name:string };

/** Every `6 gold` / `2 Bowl` in a slash command. Plain speech has none. */
const amounts = computed(():Amount[] => [...(draft.value.startsWith('/') ? draft.value : '').matchAll(/\b(\d+) +([A-Za-z]\w*)/g)].map((m) => ({
	start: m.index,
	end: m.index + m[0].length,
	digits: m[1].length,
	name: m[2],
})));

/** Which amount has the chip: the one the mouse, a pin, or the caret is on. Kept while the mouse is on the chip. */
const chipAt = ref(-1);
const chip = computed(():Amount | null => amounts.value[chipAt.value] ?? null);
watch([amounts, hoverAt, caret, chipHover, pinned], () => {
	if (chipHover.value) {
		return;
	}
	const on = (at:number):number => amounts.value.findIndex((a) => at >= a.start && at <= a.end);
	const hovered = on(hoverAt.value);
	const next = hovered >= 0 ? hovered : on(pinned.value?.start ?? caret.value);
	if (next === chipAt.value) {
		return;
	}
	// Room for the chip between amount and name while it shows.
	gap(chipAt.value, 1);
	gap(next, 3);
	chipAt.value = next;
});

/** Put `spaces` between the amount and the name of amount `i`, keeping the caret where it was in the text. */
function gap(i:number, spaces:number):void {
	const a = amounts.value[i];
	if (!a) {
		return;
	}
	const from = a.start + a.digits;
	const old = a.end - a.name.length - from;
	splice(from, old, ' '.repeat(spaces));
}

/** Replace `length` characters at `from` with `text`; a caret or pin past them moves with them. */
function splice(from:number, length:number, text:string):void {
	const shift = text.length - length;
	if (shift === 0 && draft.value.slice(from, from + length) === text) {
		return;
	}
	// A keystroke reaches the field before selectionchange reaches us; once the field shows the draft, it knows the caret.
	const el = field.value;
	if (el && document.activeElement === el && el.value === draft.value) {
		caret.value = el.selectionStart ?? caret.value;
	}
	draft.value = draft.value.slice(0, from) + text + draft.value.slice(from + length);
	const moved = (at:number):number => (at > from ? at + shift : at);
	if (pinned.value) {
		pinned.value = { start: moved(pinned.value.start), at: moved(pinned.value.at) };
	}
	if (caret.value >= 0) {
		placeCaret(moved(caret.value));
	}
}

/** Put the caret at `at` once the field shows the new draft. `caret` leads, so the last call wins. */
function placeCaret(at:number):void {
	caret.value = at;
	void nextTick(() => {
		const el = field.value;
		if (el && caret.value >= 0) {
			el.focus();
			el.setSelectionRange(caret.value, caret.value);
		}
	});
}

/** The field's monospace character width, left padding and left border, for mapping pixels to characters. */
function metrics():{ char:number; pad:number; border:number } {
	const el = field.value!;
	const style = getComputedStyle(el);
	const ctx = document.createElement('canvas').getContext('2d')!;
	ctx.font = style.font;
	return { char: ctx.measureText('0').width, pad: parseFloat(style.paddingLeft), border: parseFloat(style.borderLeftWidth) };
}

/** The middle of the gap between the chip's amount and name. */
const chipLeft = computed(() => {
	const el = field.value;
	const a = chip.value;
	if (!a || !el) {
		return 0;
	}
	// Placed in the field's box, so past its border too.
	const { char, pad, border } = metrics();
	const mid = a.start + a.digits + (a.end - a.name.length - a.start - a.digits) / 2;
	return border + pad + mid * char - el.scrollLeft;
});

function onHover(e:MouseEvent):void {
	const { char, pad } = metrics();
	hoverAt.value = Math.floor((e.offsetX - pad + field.value!.scrollLeft) / char);
}

/** Follow every caret move in the field: typing, arrows, clicks. Moving off a pin drops it. */
function syncCaret():void {
	const el = field.value;
	if (!el || document.activeElement !== el) {
		return;
	}
	caret.value = el.selectionStart ?? -1;
	if (pinned.value && caret.value !== pinned.value.at) {
		pinned.value = null;
	}
}

/** Reading the talk above (HudAgent): the field lets go of the focus, so what is selected there can be copied. */
let isReading = false;

/**
 * On a touch screen, or in a talk with a gamemaster, pressing anywhere else closes the box. On a touch screen it closes
 * the chat with it and does nothing more: that press is not the game's. The talk itself is pressed to select and copy.
 */
function closeOnPress(e:PointerEvent):void {
	const at = e.target as HTMLElement;
	if (!props.hud.sayOpen || !(props.hud.touch || props.hud.agent) || root.value?.contains(at)) {
		isReading = false;
		return;
	}
	isReading = !!props.hud.agent && !!at.closest('.hud-agent .log');
	if (isReading) {
		return;
	}
	if (props.hud.touch) {
		e.stopPropagation();
		props.hud.chatOpen = false;
	}
	cancel();
	if (at instanceof HTMLCanvasElement) {
		// Nor is the click of it the game's, which would take the mouse.
		window.addEventListener('click', (click) => click.stopPropagation(), { capture: true, once: true });
	}
}

/** A press on the talk that selected nothing goes back to the field. */
function doneReading():void {
	if (isReading && document.getSelection()?.isCollapsed) {
		isReading = false;
		keepFocus();
	}
}

/** Typing goes on in the field, but for copying what is selected. */
function typeOn(e:KeyboardEvent):void {
	if (!isReading || !props.hud.sayOpen || e.ctrlKey || e.metaKey || e.altKey || ['Control', 'Meta', 'Alt', 'Shift'].includes(e.key)) {
		return;
	}
	isReading = false;
	if (e.code === 'Escape') {
		cancel();
		return;
	}
	field.value?.focus();
}

onMounted(() => {
	document.addEventListener('selectionchange', syncCaret);
	document.addEventListener('pointerdown', closeOnPress, true);
	document.addEventListener('pointerup', doneReading);
	document.addEventListener('keydown', typeOn, true);
});
onUnmounted(() => {
	document.removeEventListener('selectionchange', syncCaret);
	document.removeEventListener('pointerdown', closeOnPress, true);
	document.removeEventListener('pointerup', doneReading);
	document.removeEventListener('keydown', typeOn, true);
});

/** Step the chip's amount by `delta`, never below 1, and gold you give never past your purse. */
function step(delta:number):void {
	const a = chip.value;
	if (!a) {
		return;
	}
	const giving = !/\bfor\b/i.test(draft.value.slice(0, a.start));
	const most = a.name.toLowerCase() === 'gold' && giving && props.hud.gold > 0 ? props.hud.gold : Infinity;
	const n = Math.min(most, Math.max(1, Number(draft.value.slice(a.start, a.start + a.digits)) + delta));
	splice(a.start, a.digits, String(n));
}

function readHist():string[] {
	try {
		const raw = JSON.parse(lsGet(histKey) ?? '[]');
		return Array.isArray(raw)
			? raw.filter((s):s is string => typeof s === 'string' && s.length > 0).slice(-20)
			: [];
	}
	catch {
		return [];
	}
}

function remember(text:string):void {
	const rows = readHist();
	if (rows[rows.length - 1] === text) {
		hist.value = rows;
		return;
	}
	rows.push(text);
	const next = rows.slice(-20);
	hist.value = next;
	lsSet(histKey, JSON.stringify(next));
}

const catalog = computed(() => ({
	peers: props.hud.sayPeers,
	items: props.hud.sayItems,
	gold: props.hud.gold,
	offers: props.hud.sayOffers,
}));

/** Completions for the end of the draft: only while the caret is there. */
const suggestions = computed(():SaySuggestion[] => (
	caret.value >= 0 && caret.value < draft.value.length ? [] : suggestSay(draft.value, catalog.value)
));

watch(
	() => props.hud.sayOpen,
	async (open) => {
		if (!open) {
			draft.value = '';
			pick.value = 0;
			histAt.value = -1;
			return;
		}
		hist.value = readHist();
		histAt.value = -1;
		await nextTick();
		field.value?.focus();
		field.value?.select();
	},
);

watch(suggestions, (rows) => {
	if (rows.length === 0) {
		pick.value = 0;
		return;
	}
	if (pick.value >= rows.length) {
		pick.value = 0;
	}
});

function apply(row:SaySuggestion):void {
	draft.value = row.insert;
	pick.value = 0;
	const picked = amounts.value.find((a) => a.end === row.insert.trimEnd().length);
	pinned.value = picked ? { start: picked.start, at: row.insert.length } : null;
	placeCaret(row.insert.length);
}

function send():void {
	gap(chipAt.value, 1);
	const text = draft.value.trim();
	draft.value = '';
	props.hud.sayOpen = false;
	props.hud.chatOpen = false;
	if (text.length > 0) {
		if (/^\/clear$/i.test(text)) {
			lsDel(histKey);
			hist.value = [];
			histAt.value = -1;
			return;
		}
		remember(text);
		session?.value?.say(text);
	}
}

function cancel():void {
	draft.value = '';
	props.hud.sayOpen = false;
}

function keepFocus():void {
	if (!props.hud.sayOpen || isReading || !document.hasFocus()) {
		return;
	}
	void nextTick(() => {
		field.value?.focus();
	});
}

/** In a talk with a gamemaster: the player is a camera, or has a body to look around with. */
const hasBody = computed(() => live.player !== 'camera');

function toggleBody():void {
	setPrefs({ player: live.player === 'camera' ? 'observer' : 'camera' });
}

function onFieldKey(e:KeyboardEvent):void {
	const rows = suggestions.value;
	if ((e.code === 'ArrowUp' || e.code === 'ArrowDown') && chip.value) {
		e.preventDefault();
		e.stopPropagation();
		step(e.code === 'ArrowUp' ? 1 : -1);
		return;
	}
	if (e.code === 'ArrowUp' && rows.length === 0) {
		e.preventDefault();
		e.stopPropagation();
		if (hist.value.length === 0) {
			return;
		}
		if (histAt.value < 0) {
			histLive.value = draft.value;
			histAt.value = hist.value.length;
		}
		if (histAt.value > 0) {
			histAt.value -= 1;
			draft.value = hist.value[histAt.value] ?? '';
		}
		return;
	}
	if (e.code === 'ArrowDown' && rows.length === 0) {
		e.preventDefault();
		e.stopPropagation();
		if (histAt.value < 0) {
			return;
		}
		histAt.value += 1;
		if (histAt.value >= hist.value.length) {
			histAt.value = -1;
			draft.value = histLive.value;
			return;
		}
		draft.value = hist.value[histAt.value] ?? '';
		return;
	}
	if (e.code === 'ArrowDown' && rows.length > 0) {
		e.preventDefault();
		e.stopPropagation();
		pick.value = (pick.value + 1) % rows.length;
		return;
	}
	if (e.code === 'ArrowUp' && rows.length > 0) {
		e.preventDefault();
		e.stopPropagation();
		pick.value = (pick.value + rows.length - 1) % rows.length;
		return;
	}
	if (e.code === 'Tab' && rows.length > 0) {
		e.preventDefault();
		e.stopPropagation();
		apply(rows[pick.value] ?? rows[0]);
		return;
	}
	if (e.code === 'Enter' || e.code === 'NumpadEnter') {
		e.preventDefault();
		e.stopPropagation();
		const parsed = parseSlash(draft.value);
		if (parsed && !parsed.ok && rows.length > 0 && !slashComplete(draft.value)) {
			apply(rows[pick.value] ?? rows[0]);
			return;
		}
		send();
		return;
	}
	if (e.code === 'Escape') {
		e.preventDefault();
		e.stopPropagation();
		cancel();
	}
}

function onPick(row:SaySuggestion, e:MouseEvent):void {
	e.preventDefault();
	apply(row);
}
</script>

<template>
	<div v-if="hud.sayOpen" ref="root" class="hud-say" :class="{ agent: hud.agent }" aria-label="say">
		<label class="who" for="hud-say-input">
			<template v-if="hud.agent" />
			<template v-else-if="hud.sayPeers.length">To {{ hud.sayPeers.join(', ') }}</template>
			<template v-else>No one in earshot</template>
			<span class="hint">Enter send · Tab complete · / commands · @Name</span>
		</label>
		<ul v-if="suggestions.length > 0" class="suggest" role="listbox">
			<li
				v-for="(row, i) in suggestions"
				:key="row.insert + row.label"
				class="opt"
				:class="{ on: i === pick }"
				role="option"
				:aria-selected="i === pick"
				@mousedown="onPick(row, $event)"
			>
				<span class="lab">{{ row.label }}</span>
				<span class="meta">{{ row.hint }}</span>
			</li>
		</ul>
		<div class="field">
			<div
				v-if="chip"
				class="chip"
				:style="{ left: `${chipLeft}px` }"
				@mouseenter="chipHover = true"
				@mouseleave="chipHover = false"
			>
				<button type="button" aria-label="more" @mousedown.prevent="step(1)">▲</button>
				<button type="button" aria-label="fewer" @mousedown.prevent="step(-1)">▼</button>
			</div>
			<input
				id="hud-say-input"
				ref="field"
				v-model="draft"
				type="text"
				autocomplete="off"
				spellcheck="false"
				:placeholder="hud.agent ? `Ask ${hud.agent} to build…` : 'Say something… or /give'"
				@keydown="onFieldKey"
				@keyup="syncCaret"
				@click="syncCaret"
				@mousemove="onHover"
				@mouseleave="hoverAt = -1"
				@blur="caret = -1; keepFocus()"
			>
			<button
				v-if="hud.agent"
				:key="String(hasBody)"
				type="button"
				class="form"
				:class="{ bodied: hasBody }"
				:aria-pressed="hasBody"
				:aria-label="hasBody ? 'leave the body' : 'take on a body'"
				:title="hasBody ? 'Leave the body' : 'Take on a body'"
				@mousedown.prevent="toggleBody()"
			>
				<svg viewBox="0 0 24 24" aria-hidden="true">
					<template v-if="hasBody">
						<circle cx="12" cy="6.2" r="3.6" fill="currentColor" />
						<path d="M4.8 21c0-5.6 3.1-9 7.2-9s7.2 3.4 7.2 9z" fill="currentColor" />
					</template>
					<template v-else>
						<path d="M12 2.6c-4.3 0-7 3.1-7 7.4V21l2.6-2 2.2 2 2.2-2 2.2 2 2.2-2 2.6 2V10c0-4.3-2.7-7.4-7-7.4z" fill="currentColor" />
						<circle cx="9.4" cy="10" r="1.4" fill="#1a1220" />
						<circle cx="14.6" cy="10" r="1.4" fill="#1a1220" />
					</template>
				</svg>
			</button>
			<button v-if="hud.agent && hud.agentThinking && !draft.trim()" type="button" class="send stop" aria-label="stop" @mousedown.prevent="session?.stopAgent()">■</button>
			<button v-else-if="hud.agent" type="button" class="send" aria-label="send" :disabled="!draft.trim()" @mousedown.prevent="send()">↑</button>
		</div>
	</div>
</template>

<style scoped>
/*
 * The say box: who hears it on the world above, suggestions in a parchment list, and the line itself in
 * a parchment field. What is typed stays monospace: the caret chip is placed by character width.
 */
.hud-say {
	position: absolute;
	left: 50%;
	/* Above the AI log drawer when it is open (it sets --ai-log-height). */
	bottom: max(72px, calc(var(--ai-log-height, 0px) + 12px));
	transform: translateX(-50%);
	width: min(520px, 86vw);
	display: flex;
	flex-direction: column;
	gap: 6px;
	pointer-events: auto;
	font-family: var(--font);
	color: var(--ink);
}

.who {
	font-size: 14px;
	font-weight: 700;
	color: var(--on-world);
	text-shadow: var(--on-world-edge);
	white-space: normal;
}

.hint {
	float: right;
	margin-top: 2px;
	font-size: 12px;
	font-weight: 400;
	opacity: 0.8;
}

.suggest {
	margin: 0;
	padding: 4px;
	list-style: none;
	max-height: 220px;
	overflow-y: auto;
	background: var(--parchment);
	border: var(--line) solid var(--ink);
	border-radius: var(--radius);
	box-shadow: var(--shadow-panel);
}

.opt {
	display: flex;
	justify-content: space-between;
	gap: 12px;
	padding: 6px 10px;
	font-size: 14px;
	border-radius: var(--radius-small);
	cursor: pointer;
}

/* The picked suggestion is a gold pad, as the pause menu's open tab. */
.opt.on,
.opt:hover {
	background: var(--gold);
}

.lab {
	font-weight: 700;
}

.meta {
	opacity: 0.65;
	font-size: 12px;
}

input {
	width: 100%;
	padding: 10px 14px;
	font-family: var(--font-mono);
	font-size: 15px;
	color: var(--ink);
	background: var(--parchment);
	border: var(--line) solid var(--ink);
	border-radius: var(--radius);
	box-shadow: var(--shadow-panel);
	outline: none;
}

input:focus-visible {
	border-color: var(--gold-deep);
}

.field {
	position: relative;
}

.chip {
	position: absolute;
	top: 50%;
	z-index: 1;
	transform: translate(-50%, -50%);
	display: flex;
	flex-direction: column;
	overflow: hidden;
	background: var(--parchment);
	border: var(--line-thin) solid var(--ink);
	border-radius: 6px;
}

.chip button {
	padding: 0 4px;
	font-size: 10px;
	line-height: 14px;
	color: var(--ink);
	background: none;
	border: 0;
	cursor: pointer;
}

.chip button:hover {
	background: var(--gold);
}

input::placeholder {
	color: var(--ink);
	opacity: 0.45;
}

/* In a talk with a gamemaster (HudAgent): the same box in glass, under its transcript. */
.agent {
	bottom: max(34px, calc(var(--ai-log-height, 0px) + 14px));
	width: min(600px, 92vw);
	flex-direction: column-reverse;
	z-index: var(--z-overlay);
	color: var(--glass-text);
	animation: open var(--slow) var(--ease-out);
}

.agent .who {
	min-height: 16px;
	font-weight: 400;
	text-align: center;
}

.agent .hint {
	float: none;
	opacity: 0.6;
}

/* The player's form: a violet spirit adrift, or a gold body. It turns over as it changes, in a ring of light. */
.form {
	--form: #c9a6ff;
	position: absolute;
	top: 50%;
	left: 10px;
	width: 34px;
	height: 34px;
	margin-top: -17px;
	padding: 0;
	display: flex;
	align-items: center;
	justify-content: center;
	color: var(--form);
	background: radial-gradient(circle at 50% 35%, color-mix(in srgb, var(--form) 30%, transparent), transparent 70%);
	border: 1px solid color-mix(in srgb, var(--form) 55%, transparent);
	border-radius: 50%;
	cursor: pointer;
	filter: drop-shadow(0 0 7px color-mix(in srgb, var(--form) 70%, transparent));
	animation: turn-over 520ms var(--ease-pop);
}

.form.bodied {
	--form: #f3d27a;
}

.form svg {
	width: 19px;
	height: 19px;
	animation: adrift 2.8s ease-in-out infinite;
}

.form.bodied svg {
	animation: none;
}

.form::after {
	content: "";
	position: absolute;
	inset: -1px;
	border: 2px solid var(--form);
	border-radius: 50%;
	opacity: 0;
	pointer-events: none;
	animation: ring-out 700ms var(--ease-out);
}

.form:hover {
	background: radial-gradient(circle at 50% 35%, color-mix(in srgb, var(--form) 55%, transparent), transparent 75%);
}

@keyframes turn-over {
	from {
		transform: rotateY(180deg) scale(0.6);
	}
}

@keyframes ring-out {
	from {
		opacity: 0.9;
		transform: scale(1);
	}

	to {
		opacity: 0;
		transform: scale(2.1);
	}
}

@keyframes adrift {
	50% {
		transform: translateY(-2.5px);
	}
}

@media (prefers-reduced-motion: reduce) {
	.form,
	.form svg,
	.form::after {
		animation: none;
	}
}

.agent input {
	padding: 15px 60px 15px 58px;
	color: #fff6dc;
	caret-color: var(--gold);
	background: var(--glass-facet), var(--glass);
	border: 1px solid rgba(233, 196, 106, 0.55);
	border-radius: 22px;
	box-shadow: 0 14px 44px rgba(10, 6, 14, 0.55), 0 0 30px rgba(181, 140, 255, 0.2), inset 0 1px 0 rgba(255, 255, 255, 0.1);
}

.agent input:focus-visible {
	border-color: var(--gold);
}

.agent input::placeholder {
	color: var(--glass-text);
}

.send {
	position: absolute;
	top: 50%;
	right: 10px;
	width: 34px;
	height: 34px;
	padding: 0;
	transform: translateY(-50%);
	font: 700 18px/1 var(--font);
	color: #2a1a0c;
	background: linear-gradient(135deg, #fff3c4, var(--gold));
	border: 0;
	border-radius: 50%;
	cursor: pointer;
	transition: opacity var(--quick), transform var(--quick);
}

.stop {
	font-size: 12px;
	color: #fff6dc;
	background: rgba(255, 143, 120, 0.85);
}

.send:hover:not(:disabled) {
	transform: translateY(-50%) scale(1.08);
}

.send:disabled {
	opacity: 0.25;
	cursor: default;
}

.agent .suggest {
	color: var(--glass-text);
	background: rgba(26, 18, 32, 0.92);
	border: 1px solid rgba(233, 196, 106, 0.35);
	box-shadow: 0 14px 44px rgba(10, 6, 14, 0.55);
	backdrop-filter: blur(8px);
}

.agent .opt.on,
.agent .opt:hover {
	color: #2a1a0c;
}

@keyframes open {
	from {
		opacity: 0;
		transform: translateX(-50%) translateY(8px) scale(0.97);
	}
}
</style>
