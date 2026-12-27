<script setup lang="ts">
import { computed, inject, nextTick, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue';
import { sameWords } from 'arc-director';
import type { HudModel } from './hud-model';
import { gapped, isChip, parseSlash, replaceWord, sayPieces, saySlots, slotAt, slotOptions, steppedAmount, suggestSay, ungapped, type SayChoice, type SaySlot } from './say-commands';
import { clearSayHistory, readSayHistory, rememberSaid } from './say-history';
import { setPrefs } from '../prefs';
import { TALK_KEY, isTalkKey } from './bindings';
import { sessionKey } from './session-key';
import { usePrefs } from './use-prefs';
import LanguageSelect from './LanguageSelect.vue';

const props = defineProps<{
	hud:HudModel;
}>();

const session = inject(sessionKey);
const live = usePrefs();
const root = ref<HTMLElement | null>(null);
const field = ref<HTMLInputElement | null>(null);
const draft = ref('');
const pick = ref(0);
const hist = ref<string[]>([]);
const histAt = ref(-1);
const histLive = ref('');
/** The caret's place while the field has focus; -1 for none. */
const caret = ref(-1);
/** Where completing a word left the caret: until it moves, the arrows step the amount just written. */
const pinned = ref(-1);
/** How far the field has scrolled its text. */
const scrolled = ref(0);
/** The chip whose list is open, with what could stand there as it was opened, and the list's left edge in the field. */
const drop = shallowRef<{ slot:SaySlot; rows:SayChoice[]; left:number } | null>(null);

const catalog = computed(() => ({
	peers: props.hud.sayPeers,
	items: props.hud.sayItems,
	gold: props.hud.gold,
	offers: props.hud.sayOffers,
	notes: props.hud.sayNotes,
}));

const slots = computed(() => saySlots(draft.value, catalog.value));

const pieces = computed(() => sayPieces(draft.value, slots.value, caret.value, drop.value?.slot.start));

/** What the field shows. */
const written = computed(() => gapped(draft.value, pieces.value.map(({ slot }) => slot)));

/** Show the draft as {@link written}, with the caret and the selection where they were. */
watch([written, field], ([text, el]) => {
	if (el && el.value !== text) {
		const { selectionStart, selectionEnd } = el;
		el.value = text;
		el.setSelectionRange(selectionStart, selectionEnd);
	}
}, { flush: 'post' });

/** The draft is what is written, once a composed letter is whole. */
function onInput(e:Event):void {
	if (!(e as InputEvent).isComposing) {
		draft.value = ungapped(field.value!.value);
		syncCaret();
	}
}

/** The amount the arrow keys step: from the word just completed while the caret stays pinned past it, else from the caret. */
const stepped = computed(() => steppedAmount(slots.value, pinned.value >= 0 ? pinned.value - 1 : caret.value));

/** Completions of the word at the caret, at the end while the field has no focus. */
const suggestions = computed(():SayChoice[] => suggestSay(draft.value, catalog.value, caret.value < 0 ? undefined : caret.value));

/** The list over the field: what could stand at the open chip, else completions. */
const rows = computed(():SayChoice[] => drop.value?.rows ?? suggestions.value);

watch(draft, () => {
	drop.value = null;
});
// Moving off a pin drops it.
watch(caret, (at) => {
	if (at !== pinned.value) {
		pinned.value = -1;
	}
});
watch(() => rows.value.length, (length) => {
	if (pick.value >= length) {
		pick.value = 0;
	}
});
watch([pick, drop], () => root.value?.querySelector('.opt.on')?.scrollIntoView({ block: 'nearest' }), { flush: 'post' });

/** Write `text` in place of a word; the caret stays where it was in the text. */
function replace(slot:SaySlot, text:string):void {
	// A keystroke reaches the field before selectionchange reaches us; once the field shows the draft, it knows the caret.
	if (field.value?.value === written.value) {
		syncCaret();
	}
	const next = replaceWord(draft.value, slot, text, caret.value);
	draft.value = next.draft;
	if (caret.value >= 0) {
		placeCaret(next.caret);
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

/** Step an amount by `delta`, never below 1 nor past its most. */
function step(slot:SaySlot, delta:number):void {
	replace(slot, String(Math.min(slot.max ?? Infinity, Math.max(1, Number(slot.word) + delta))));
}

/** Open the list of a chip with its word picked, or close it. */
function toggleDrop(slot:SaySlot):void {
	const chip = root.value?.querySelector<HTMLElement>(`[data-at="${slot.start}"]`);
	if (drop.value?.slot.start === slot.start || !chip) {
		drop.value = null;
		return;
	}
	const options = slotOptions(slot);
	drop.value = { slot, rows: options, left: chip.getBoundingClientRect().left - root.value!.getBoundingClientRect().left };
	pick.value = options.findIndex(({ label }) => sameWords(label, slot.word));
}

/** Take a row of the list: in place of the open chip's word, else of the word being completed, with the caret past it. */
function apply(row:SayChoice):void {
	const open = drop.value?.slot;
	drop.value = null;
	pick.value = 0;
	if (open) {
		replace(open, row.label);
		return;
	}
	const slot = slotAt(slots.value, caret.value < 0 ? draft.value.length : caret.value);
	if (slot) {
		const isLast = slot.end === draft.value.length;
		const past = slot.start + row.insert.length + (isLast || draft.value[slot.end] === ' ' ? 1 : 0);
		replace(slot, row.insert + (isLast ? ' ' : ''));
		placeCaret(past);
		pinned.value = past;
	}
}

/** Follow every caret move in the field: typing, arrows, clicks. */
function onFieldKeyUp():void {
	syncCaret();
}

/**
 * The talk key while the box is open, wherever the focus is: held down with nothing typed it speaks, and what a tap
 * does waits for it to come up; else it does what Enter does at once.
 */
function onTalkKeyDown(e:KeyboardEvent):void {
	if (!props.hud.sayOpen || !isTalkKey(e.code) || e.isComposing) {
		return;
	}
	e.preventDefault();
	e.stopPropagation();
	field.value?.focus();
	// Held down, the key repeats: it does its work once.
	if (e.repeat) {
		return;
	}
	if (!draft.value.trim() && props.hud.micReady && session?.value) {
		holding.value = true;
		session.value.pressTalkKey();
		return;
	}
	enter();
}

/** The talk key coming up after it was held to speak: a tap after all does what Enter does. */
function onTalkKeyUp(e:KeyboardEvent):void {
	if (!isTalkKey(e.code) || !holding.value) {
		return;
	}
	holding.value = false;
	if (session?.value?.releaseTalkKey() === 'tap') {
		enter();
	}
}

/**
 * The talk key let go of with no key-up to tell (the window lost focus while it was held, or the box closed): what was
 * said is said, and a tap does nothing.
 */
function letGoUnseen():void {
	if (holding.value) {
		holding.value = false;
		session?.value?.releaseTalkKey();
	}
}

/** The talk key held down in the box with nothing typed, to speak. */
const holding = ref(false);

/** What the microphone button says on hover: the key held to speak. */
const talkHint = `Hold ${TALK_KEY.name} to speak`;

function syncCaret():void {
	const el = field.value;
	if (!el || document.activeElement !== el) {
		return;
	}
	caret.value = el.selectionStart ?? -1;
}

/** The talk above (HudAgent) and the invitation: what is pressed there is pressed beside the open box. */
const TALK = '.hud-agent, .hud-invitation';
/** Reading the talk: the field lets go of the focus, so what is selected there can be copied. */
let isReading = false;

/**
 * On a touch screen, or in a talk with a gamemaster, pressing anywhere else closes the box. On a touch screen it closes
 * the chat with it and does nothing more: that press is not the game's. The talk itself is pressed to select and copy.
 * While a chip's list is open, a press beside it closes only that.
 */
function closeOnPress(e:PointerEvent):void {
	const at = e.target as HTMLElement;
	const hadDrop = drop.value !== null;
	if (!at.closest('.suggest, .chip')) {
		drop.value = null;
	}
	if (!props.hud.sayOpen || !(props.hud.touch || props.hud.agent) || root.value?.contains(at)) {
		isReading = false;
		return;
	}
	isReading = !!props.hud.agent && !!at.closest(TALK);
	if (isReading) {
		return;
	}
	if (props.hud.touch) {
		e.stopPropagation();
	}
	if (!hadDrop) {
		props.hud.chatOpen &&= !props.hud.touch;
		cancel();
	}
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
	document.addEventListener('keydown', onTalkKeyDown, true);
	document.addEventListener('keyup', onTalkKeyUp, true);
	window.addEventListener('blur', letGoUnseen);
});
onUnmounted(() => {
	document.removeEventListener('selectionchange', syncCaret);
	document.removeEventListener('pointerdown', closeOnPress, true);
	document.removeEventListener('pointerup', doneReading);
	document.removeEventListener('keydown', typeOn, true);
	document.removeEventListener('keydown', onTalkKeyDown, true);
	document.removeEventListener('keyup', onTalkKeyUp, true);
	window.removeEventListener('blur', letGoUnseen);
	letGoUnseen();
});

watch(
	() => props.hud.sayOpen,
	async (open) => {
		if (!open) {
			draft.value = '';
			pick.value = 0;
			histAt.value = -1;
			return;
		}
		hist.value = readSayHistory();
		histAt.value = -1;
		await nextTick();
		field.value?.focus();
		field.value?.select();
	},
);

function send():void {
	const text = draft.value.trim();
	draft.value = '';
	props.hud.sayOpen = false;
	props.hud.chatOpen = false;
	if (text.length > 0) {
		if (/^\/clear$/i.test(text)) {
			clearSayHistory();
			hist.value = [];
			histAt.value = -1;
			return;
		}
		hist.value = rememberSaid(text);
		session?.value?.say(text);
	}
}

function cancel():void {
	draft.value = '';
	props.hud.sayOpen = false;
}

/** But for the talk's buttons, when the focus goes `to` one. */
function keepFocus(to?:EventTarget | null):void {
	// A control of this window's own, the language list, keeps the focus it was given.
	if (!props.hud.sayOpen || isReading || !document.hasFocus() || (to instanceof Element && (to.closest(TALK) || root.value?.contains(to)))) {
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

/** Show an older (-1) or newer (1) line of the history. */
function recall(by:number):void {
	if (by < 0 ? hist.value.length === 0 : histAt.value < 0) {
		return;
	}
	if (histAt.value < 0) {
		histLive.value = draft.value;
		histAt.value = hist.value.length;
	}
	const at = Math.max(0, histAt.value + by);
	histAt.value = at < hist.value.length ? at : -1;
	draft.value = hist.value[at] ?? histLive.value;
	placeCaret(draft.value.length);
}

function onFieldKey(e:KeyboardEvent):void {
	if (!e.isComposing && press(e)) {
		e.preventDefault();
		e.stopPropagation();
	}
}

/** What Enter does: picks the suggestion in hand, else sends the line. */
function enter():void {
	const row = rows.value[pick.value] ?? rows.value[0];
	if (row && (drop.value || !parseSlash(draft.value)?.ok)) {
		apply(row);
	}
	else {
		send();
	}
}

/** What a key does in the field but typing; false for nothing. */
function press(e:KeyboardEvent):boolean {
	const row = rows.value[pick.value] ?? rows.value[0];
	switch (e.code) {
		case 'ArrowUp':
		case 'ArrowDown': {
			const by = e.code === 'ArrowUp' ? -1 : 1;
			const here = slotAt(slots.value, caret.value);
			const chip = by > 0 && !drop.value && here && isChip(here) ? here : undefined;
			// A line of the history as it was recalled, the caret still past it: on through the history.
			const isRecalled = !drop.value && draft.value === hist.value[histAt.value] && caret.value === draft.value.length;
			if (chip && e.altKey) {
				toggleDrop(chip);
			}
			else if (isRecalled) {
				recall(by);
			}
			else if (stepped.value && !drop.value) {
				step(stepped.value, -by);
			}
			else if (drop.value || rows.value.length > 1) {
				pick.value = (pick.value + by + rows.value.length) % rows.value.length;
			}
			else if (chip) {
				toggleDrop(chip);
			}
			else {
				recall(by);
			}
			return true;
		}
		case 'Tab':
			if (row) {
				apply(row);
			}
			return !!row;
		case 'Escape':
			if (drop.value) {
				drop.value = null;
			}
			else {
				cancel();
			}
			return true;
		default:
			return false;
	}
}
</script>

<template>
	<div v-if="hud.sayOpen" ref="root" class="hud-say" :class="{ agent: hud.agent, speaks: hud.micReady }" aria-label="say">
		<label class="who" for="hud-say-input">
			<template v-if="hud.agent" />
			<template v-else-if="hud.sayPeers.length">To {{ hud.sayPeers.join(', ') }}</template>
			<template v-else>No one in earshot</template>
			<span class="hint">Enter send · Tab complete · / commands · @Name</span>
		</label>
		<LanguageSelect v-if="!hud.agent" class="lang" @change="field?.focus()" />
		<div class="field">
			<ul
				v-if="rows.length > 0"
				id="hud-say-list"
				class="suggest"
				:class="{ drop }"
				:style="drop ? { '--left': `${drop.left}px` } : {}"
				role="listbox"
				:aria-label="drop ? `instead of ${drop.slot.word}` : 'completions'"
			>
				<li
					v-for="(row, i) in rows"
					:id="`hud-say-${i}`"
					:key="row.insert + row.label"
					class="opt"
					:class="{ on: i === pick, now: drop && sameWords(row.label, drop.slot.word) }"
					role="option"
					:aria-selected="i === pick"
					@mousedown.prevent="apply(row)"
				>
					<span class="lab">{{ row.label }}</span>
					<span class="meta">{{ row.hint }}</span>
				</li>
			</ul>
			<input
				id="hud-say-input"
				ref="field"
				type="text"
				autocomplete="off"
				spellcheck="false"
				role="combobox"
				aria-autocomplete="list"
				aria-controls="hud-say-list"
				:aria-expanded="rows.length > 0"
				:aria-activedescendant="rows.length > 0 ? `hud-say-${pick}` : undefined"
				:placeholder="hud.agent ? `Ask ${hud.agent} to build…` : 'Say something… or /give'"
				@input="onInput"
				@compositionend="onInput"
				@keydown="onFieldKey"
				@keyup="onFieldKeyUp"
				@click="syncCaret"
				@scroll="scrolled = field!.scrollLeft"
				@blur="caret = -1; keepFocus($event.relatedTarget)"
			>
			<div class="words">
				<div :style="{ transform: `translateX(${-scrolled}px)` }">
					<template v-for="{ slot, lead } in pieces" :key="slot.start">
						<span aria-hidden="true">{{ lead }}</span>
						<span v-if="slot.kind === 'amount'" class="amount" :class="{ on: slot === stepped }"><button type="button" tabindex="-1" :aria-label="`more than ${slot.word}`" @mousedown.prevent @click="step(slot, 1)"></button>{{ slot.word }}<button type="button" tabindex="-1" :aria-label="`fewer than ${slot.word}`" @mousedown.prevent @click="step(slot, -1)"></button></span>
						<button
							v-else
							type="button"
							tabindex="-1"
							class="chip"
							:class="[slot.kind, { gone: !slot.isEligible, tight: /\S/.test(draft[slot.end] ?? ' ') }]"
							:data-at="slot.start"
							aria-haspopup="listbox"
							:aria-expanded="drop?.slot.start === slot.start"
							:aria-label="`${slot.word}, ${slot.kind}`"
							@mousedown.prevent
							@click="toggleDrop(slot)"
						>{{ slot.word }}</button>
					</template>
				</div>
			</div>
			<button
				v-if="hud.agent"
				:key="String(hasBody)"
				type="button"
				tabindex="-1"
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
			<button
				v-if="hud.micReady"
				type="button"
				tabindex="-1"
				class="mic"
				:class="{ on: hud.micOn }"
				:aria-label="talkHint"
				:title="talkHint"
				@pointerdown.prevent="session?.startTalking()"
				@pointerup="session?.stopTalking()"
				@pointerleave="hud.micOn && session?.stopTalking()"
			>
				<svg viewBox="0 0 24 24" aria-hidden="true">
					<rect x="9" y="3" width="6" height="11" rx="3" fill="currentColor" />
					<path d="M6 11a6 6 0 0 0 12 0M12 17v4" stroke="currentColor" stroke-width="2" fill="none" />
				</svg>
			</button>
			<button v-if="hud.agent && hud.agentThinking && !draft.trim()" type="button" tabindex="-1" class="send stop" aria-label="stop" @mousedown.prevent="session?.stopAgent()">■</button>
			<button v-else-if="hud.agent" type="button" tabindex="-1" class="send" aria-label="send" :disabled="!draft.trim()" @mousedown.prevent="send()">↑</button>
		</div>
	</div>
</template>

<style scoped>
/* Three blank letters: as wide as a chip's end and a space (U+2002), the ends of two chips (U+2003), and a space and a chip's start (U+2004). */
@font-face {
	font-family: Gap;
	src: url("data:font/ttf;base64,AAEAAAAKAIAAAwAgT1MvMpySd6MAAACsAAAAYGNtYXAADCA3AAABDAAAACxnbHlmFgr8DQAAATgAAAAgaGVhZF8dQO8AAAFYAAAANmhoZWECyAgbAAABkAAAACRobXR4Fk4AAAAAAbQAAAAQbG9jYQAgACAAAAHEAAAACm1heHAABgAEAAAB0AAAACBuYW1lA4sTXgAAAfAAAABWcG9zdAADAAAAAAJIAAAAIAAECN4BkAAFAAACigJYAAAASwKKAlgAAAFeADIA+gAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABHQVAgAEAgAiAEArz/OAAAArwAyAAAAAEAAAAAAAAAAAAAIAMAAQAAAAEAAwABAAAADAAEACAAAAAEAAQAAQAAIAT//wAAIAL//9//AAEAAAAAAAEAAAAAAAoACgACAAABAQEAAAAK//sAAAAAAAoAAAAAAQAAAAEAAEh2uzdfDzz1AAAD6AAAAAAAAAAAAAAAAAAAAAAAAAAAAAoACgAAAAgAAgAAAAAAAAABAAACvP84AAAI3gAAAAAACgABAAAAAAAAAAAAAAAAAAAABAH0AAAHTgAACN4AAAQuAAAAAAAQABAAEAAQAAAAAQAAAAQAAwABAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAQANgADAAEECQABAAYAAAADAAEECQACAA4ABgADAAEECQAEAAYAFAADAAEECQAGAAYAGgBHAGEAcABSAGUAZwB1AGwAYQByAEcAYQBwAEcAYQBwAAAAAwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==");
	unicode-range: U+2002-2004;
}

/*
 * The say box: who hears it on the world above, suggestions in a parchment list, and the line itself in
 * a parchment field. Words that can be chosen again have chips over them, set in the type of the text beneath.
 */
.hud-say {
	--edge: var(--line);
	--pad-left: 14px;
	--pad-right: 14px;
	--verb: var(--ink);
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

/* The language list, small, at the right end of the line over the field. */
.lang {
	position: absolute;
	top: 0;
	right: 0;
	width: 96px;
	padding: 1px 6px;
	font: inherit;
	font-size: 12px;
	color: var(--ink);
	background: var(--parchment);
	border: var(--line-thin) solid var(--ink);
	border-radius: var(--radius-small);
	cursor: pointer;
}

.hint {
	float: right;
	margin-right: 104px;
	margin-top: 2px;
	font-size: 12px;
	font-weight: 400;
	opacity: 0.8;
}

/* Over the field and the line that says who hears it. A chip's own list drops up from the chip. */
.suggest {
	position: absolute;
	z-index: 1;
	right: 0;
	bottom: calc(100% + 32px);
	left: 0;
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

.suggest.drop {
	right: auto;
	bottom: calc(100% + 4px);
	left: clamp(0px, var(--left), calc(100% - 230px));
	min-width: 170px;
	max-width: 100%;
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

.now .lab::before {
	content: "✓ ";
}

@media (pointer: coarse) {
	.opt {
		align-items: center;
		min-height: 44px;
	}
}

.meta {
	opacity: 0.65;
	font-size: 12px;
}

input,
.words {
	font-family: Gap, var(--font-mono);
	font-size: 15px;
}

input {
	width: 100%;
	padding: 10px var(--pad-right) 10px var(--pad-left);
	color: var(--ink);
	background: var(--parchment);
	border: var(--edge) solid var(--ink);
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

/* The text again, unseen, so what lies over a word is where it is; cut off where the field cuts off its own. */
.words {
	--slack: 8px;
	position: absolute;
	inset: 0 calc(var(--edge) + var(--pad-right) - var(--slack)) 0 calc(var(--edge) + var(--pad-left) - var(--slack));
	padding-left: var(--slack);
	display: flex;
	align-items: center;
	overflow: hidden;
	color: transparent;
	white-space: pre;
	user-select: none;
	pointer-events: none;
}

.words button {
	padding: 0;
	font: inherit;
	color: transparent;
	background: none;
	border: 0;
	cursor: pointer;
	pointer-events: auto;
}

/* A pill a little wider than its word, which its margins take back: the word, then where its list opens or its amount steps. */
.words .chip,
.amount {
	--tint: var(--verb);
	--left: 7px;
	--right: 19px;
	position: relative;
	display: inline-block;
	margin: 0 calc(-1px - var(--right)) 0 calc(-1px - var(--left));
	padding: 3px var(--right) 3px var(--left);
	background: linear-gradient(color-mix(in srgb, var(--tint) 34%, transparent), color-mix(in srgb, var(--tint) 16%, transparent));
	border: 1px solid color-mix(in srgb, var(--tint) 50%, transparent);
	border-radius: 999px;
	box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.12);
	transition: border-color var(--quick), box-shadow var(--quick);
}

/* A letter follows at once (a comma): no room for its list's arrow. */
.words .tight {
	--right: 1px;
}

.tight::after {
	display: none;
}

.words .chip:hover,
.words .chip[aria-expanded="true"],
.amount.on {
	border-color: var(--tint);
	box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.2), 0 0 5px color-mix(in srgb, var(--tint) 25%, transparent);
}

.chip::after,
.words .amount button::before {
	content: "";
	position: absolute;
	top: calc(50% - 1px);
	right: 8px;
	width: 5px;
	height: 5px;
	border: solid var(--tint);
	border-width: 1.5px 0 0 1.5px;
	transform: rotate(45deg);
	transition: transform var(--quick);
}

.chip[aria-expanded="true"]::after {
	transform: translateY(-3px) rotate(225deg);
}

.words .person {
	--tint: var(--person);
}

.words .item {
	--tint: var(--item);
}

.words .gold {
	--tint: var(--coin);
}

.words .gesture,
.words .duration {
	--tint: var(--gesture);
}

/* No choice now, and kept as it is. */
.words .gone {
	border-style: dashed;
	opacity: 0.6;
}

.amount {
	--tint: var(--coin);
}

/* One over the other at the number's end. */
.words .amount button {
	position: absolute;
	top: 0;
	right: 0;
	width: 20px;
	height: 50%;
	opacity: 0.7;
}

.words .amount button:last-child {
	top: 50%;
}

.words .amount button::before {
	top: 7px;
}

.words .amount button:last-child::before {
	top: -1px;
	transform: rotate(225deg);
}

.words .amount button:hover {
	opacity: 1;
}

input::placeholder {
	color: var(--ink);
	opacity: 0.45;
}

/* In a talk with a gamemaster (HudAgent): the same box in glass, under its transcript. */
.agent {
	--edge: 1px;
	--pad-left: 58px;
	--pad-right: 60px;
	--verb: var(--glass-text);
	--person: var(--person-glass);
	--item: var(--item-glass);
	--coin: var(--gold);
	--gesture: var(--gesture-glass);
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
	padding-block: 15px;
	color: #fff6dc;
	caret-color: var(--gold);
	background: var(--glass-facet), var(--glass);
	border-color: rgba(233, 196, 106, 0.55);
	border-radius: 22px;
	box-shadow: 0 14px 44px rgba(10, 6, 14, 0.55), 0 0 30px rgba(181, 140, 255, 0.2), inset 0 1px 0 rgba(255, 255, 255, 0.1);
}

.agent input:focus-visible {
	border-color: var(--gold);
}

.agent input::placeholder {
	color: var(--glass-text);
}

/* Hold to speak: on the field's right, left of send where there is one; red while it records. */
.mic {
	position: absolute;
	top: 50%;
	right: 10px;
	width: 34px;
	height: 34px;
	padding: 0;
	display: grid;
	place-items: center;
	transform: translateY(-50%);
	color: inherit;
	background: none;
	border: 0;
	border-radius: 50%;
	opacity: 0.7;
	cursor: pointer;
	transition: opacity var(--quick), background var(--quick);
}

.mic svg {
	width: 18px;
	height: 18px;
}

.mic:hover {
	opacity: 1;
	background: color-mix(in srgb, currentColor 12%, transparent);
}

.mic.on {
	color: #ff6a5a;
	opacity: 1;
}

.speaks {
	--pad-right: 52px;
}

.agent .mic {
	right: 50px;
	color: var(--glass-text);
}

.agent.speaks {
	--pad-right: 96px;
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

/* Its list lies over the invitation. */
.agent:has(.suggest) {
	z-index: calc(var(--z-overlay) + 1);
}

.agent .suggest:not(.drop) {
	bottom: calc(100% + 6px);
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
