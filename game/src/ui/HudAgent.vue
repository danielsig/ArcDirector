<script setup lang="ts">
import { computed, inject, nextTick, onUnmounted, ref, watch } from 'vue';
import { sortBy } from 'arc-director/utils';
import { arcLines, reasoningTail, type ArcLine } from './arc-text';
import HudArcLine from './HudArcLine.vue';
import { judgeTitle } from './judge-words';
import type { HudChatLine, HudModel, HudThought } from './hud-model';
import { sessionKey } from './session-key';

const props = defineProps<{
	hud:HudModel;
}>();

/** How long the pill shows what the gamemaster last did or said (ms). */
const NEWS_MS = 15000;
/** The newest lines kept on show. */
const SHOWN = 40;

const session = inject(sessionKey);
const logEl = ref<HTMLElement | null>(null);

/** One thing in the talk: a line said or done, or a thought. */
type Entry = { key:string; at:number; who:string; line?:HudChatLine; thought?:HudThought };

/** The talk with the gamemaster in order: what the player and it said, what it did, and its thoughts. */
const entries = computed(():Entry[] => sortBy([
	...props.hud.chat
		.filter((line) => line.speaker === props.hud.playerID || line.speaker === props.hud.agent)
		.map((line, i):Entry => ({ key: `line:${line.timestamp}:${i}`, at: line.timestamp, who: line.speaker, line })),
	...props.hud.agentThoughts.map((thought):Entry => ({ key: `thought:${thought.seq}`, at: thought.at, who: props.hud.agent, thought })),
], (entry) => entry.at).slice(-SHOWN));

/** The thoughts folded open. One being written is open by itself. */
const unfolded = ref(new Set<number>());

function fold(seq:number):void {
	const next = new Set(unfolded.value);
	if (!next.delete(seq)) {
		next.add(seq);
	}
	unfolded.value = next;
}

function isOpen(thought:HudThought):boolean {
	return thought.state === 'writing' || unfolded.value.has(thought.seq);
}

function titleOf({ state, ms, judge }:HudThought):string {
	const seconds = `${Math.max(0.1, ms / 1000).toFixed(1)} s`;
	if (judge) {
		return judgeTitle(judge, state, seconds);
	}
	return state === 'writing' ? `Thinking ${seconds}` : state === 'done' ? `Thought for ${seconds}` : state === 'failed' ? `Could not think: ${seconds}` : 'Stopped thinking';
}

function arcOf(thought:HudThought):ArcLine[] {
	return arcLines(thought.arc);
}

/** Thinking, with nothing written yet. */
const isWaiting = computed(() => props.hud.agentThinking && props.hud.agentThoughts.at(-1)?.state !== 'writing');

const MARK:{ readonly [act in NonNullable<HudChatLine['act']>]:string } = { did: '✓', undid: '↺', refused: '✕' };

function kindOf(line:HudChatLine):string {
	return line.act ?? (line.speaker === props.hud.playerID ? 'mine' : 'said');
}

/** The first of a run of lines by one speaker. */
function leads(i:number):boolean {
	return entries.value[i - 1]?.who !== entries.value[i]!.who;
}

watch(() => [entries.value.length, props.hud.agentThoughts.at(-1)?.arc.length, props.hud.agentThinking, props.hud.sayOpen] as const, async () => {
	await nextTick();
	logEl.value?.scrollTo({ top: logEl.value.scrollHeight });
});

/** What the gamemaster last did or said is still news. */
const isNews = ref(false);
let newsTimer:ReturnType<typeof setTimeout> | undefined;

watch(() => props.hud.chat.filter((line) => line.speaker === props.hud.agent).at(-1), (line) => {
	clearTimeout(newsTimer);
	isNews.value = !!line;
	newsTimer = setTimeout(() => {
		isNews.value = false;
	}, NEWS_MS);
});

onUnmounted(() => clearTimeout(newsTimer));

/** What the gamemaster is at, for the closed say box: thinking, and the Arc line it is on, else its latest news. */
const status = computed(():{ kind:string; mark?:string; text:string } | null => {
	const thought = props.hud.agentThoughts.at(-1);
	if (props.hud.agentThinking) {
		const isWriting = thought?.state === 'writing';
		const line = isWriting ? thought.arc.trim().split('\n').at(-1)?.trim() : '';
		return { kind: 'busy', text: [isWriting ? titleOf(thought) : 'Thinking', line].filter(Boolean).join(' · ') };
	}
	const news = isNews.value ? props.hud.chat.filter((line) => line.speaker === props.hud.agent).at(-1) : undefined;
	return news ? { kind: kindOf(news), ...news.act ? { mark: MARK[news.act] } : {}, text: news.text } : null;
});

/** Beside the status, or over the open say box: never alone over the world. */
const offersUndo = computed(() => props.hud.canUndo && (props.hud.sayOpen || status.value !== null));
</script>

<template>
	<div class="hud-agent" :class="{ open: hud.sayOpen }" @keydown.stop @keydown.esc="hud.sayOpen = false">
		<!-- The talk shows while the say box is open, over the world otherwise clear. -->
		<div v-if="hud.sayOpen && (entries.length || hud.agentThinking)" ref="logEl" class="log" role="log" aria-label="chat with the gamemaster" @wheel.stop>
			<template v-for="({ key, line, thought }, i) in entries" :key="key">
				<div v-if="line" class="line" :class="[kindOf(line), { lead: leads(i), own: line.speaker === props.hud.playerID }]">
					<span v-if="line.act" class="mark" aria-hidden="true">{{ MARK[line.act] }}</span>
					<span v-else-if="kindOf(line) === 'said' && leads(i)" class="rune" aria-hidden="true" />
					<span class="text">{{ line.text }}</span>
				</div>
				<div v-else-if="thought" class="thought" :class="[thought.judge ? 'hue-judge' : 'hue-gold', thought.state, { wrong: thought.wrong, lead: leads(i) }]">
					<button type="button" class="title" :aria-expanded="isOpen(thought)" @click="fold(thought.seq)">
						<span class="rune" :class="{ busy: thought.state === 'writing' }" aria-hidden="true" />
						<span :class="{ shimmer: thought.state === 'writing' }">
							<template v-if="thought.verdict === 'approved'"><span class="verdict approved" aria-label="approved">✓</span> </template>
							<template v-else-if="thought.verdict === 'rejected'"><svg class="verdict rejected" viewBox="0 0 16 16" role="img" aria-label="rejected"><rect x="6" y="2" width="7" height="3.6" rx="0.8" transform="rotate(45 9.5 3.8)" /><path d="M8.2 6.6 2.4 12.4" /><rect x="8.5" y="12.6" width="6" height="1.8" rx="0.5" /></svg> </template>
							<template v-else-if="thought.judge">⚖ </template>{{ titleOf(thought) }}
						</span>
						<span v-if="thought.state !== 'writing'" class="caret" :class="{ open: isOpen(thought) }" aria-hidden="true">›</span>
					</button>
					<div v-if="isOpen(thought)" class="body">
						<p v-if="thought.reasoning" class="reasoning">{{ thought.state === 'writing' ? reasoningTail(thought.reasoning) : thought.reasoning }}</p>
						<div v-if="thought.arc" class="arc"><HudArcLine v-for="(row, r) in arcOf(thought)" :key="r" :line="row" /></div>
						<p v-if="thought.error" class="error">{{ thought.error }}</p>
					</div>
				</div>
			</template>
			<div v-if="isWaiting" class="line thinking" role="status">
				<span class="rune" aria-hidden="true" />
				<span class="text shimmer">{{ hud.agent }} is thinking</span>
			</div>
		</div>
		<div v-if="!hud.sayOpen || offersUndo" class="bar">
			<button v-if="!hud.sayOpen" type="button" class="ask glass-btn" :aria-label="`Ask ${hud.agent}`" @click="session?.openSay()">
				<span class="rune" :class="{ busy: hud.agentThinking }" aria-hidden="true" />
				<span v-if="status" class="prompt status" :class="status.kind" role="status"><span v-if="status.mark" class="mark" aria-hidden="true">{{ status.mark }}</span> <span :class="{ shimmer: status.kind === 'busy' }">{{ status.text }}</span></span>
				<span v-else class="prompt">Ask {{ hud.agent }} to build…</span>
				<kbd v-if="!hud.touch">Enter</kbd>
			</button>
			<button v-if="offersUndo" type="button" class="undo glass-btn" aria-label="Undo your last request" title="Undo your last request" @click="session?.undo()"><span aria-hidden="true">↺</span> Undo</button>
			<button v-if="hud.agentThinking && !hud.sayOpen" type="button" class="stop" aria-label="stop" title="Stop" @click="session?.stopAgent()">■</button>
		</div>
		<!-- Where the open box has its hint. -->
		<p v-if="!hud.sayOpen" class="sub">Say what to build, change or take away</p>
	</div>
</template>

<style scoped>
/*
 * The talk with a gamemaster, floating over the world: the transcript fades upward into it, what was said as
 * text, what was done as rows with a mark, and under it the pill that opens the say box (HudSay, which takes the
 * pill's place).
 */
.hud-agent {
	--agent-width: min(600px, 92vw);
	position: absolute;
	z-index: var(--z-hud);
	left: 50%;
	/* Clear of the model's name along the bottom edge (HudModelName). */
	bottom: max(34px, calc(var(--ai-log-height, 0px) + 14px));
	transform: translateX(-50%);
	width: var(--agent-width);
	display: flex;
	flex-direction: column;
	gap: 10px;
	font-family: var(--font);
	color: var(--glass-text);
	pointer-events: none;
}

/* The say box stands where the pill was: the transcript stays above it. */
.hud-agent.open {
	padding-bottom: 92px;
}

.log {
	max-height: 52vh;
	padding: 34px 6px 4px;
	display: flex;
	flex-direction: column;
	gap: 5px;
	overflow-y: auto;
	scrollbar-width: none;
	pointer-events: auto;
	user-select: text;
	cursor: text;
	animation: rise var(--slow) var(--ease-out);
	-webkit-mask-image: linear-gradient(to bottom, transparent, #000 46px);
	mask-image: linear-gradient(to bottom, transparent, #000 46px);
}

.line {
	display: flex;
	align-items: baseline;
	gap: 9px;
	max-width: 88%;
	font-size: 14px;
	line-height: 1.45;
	animation: rise var(--slow) var(--ease-out);
}

.line.lead {
	margin-top: 7px;
}

.text {
	white-space: pre-wrap;
	overflow-wrap: anywhere;
}

/* What the player said: a pill of glass on the right, edged in gold. */
.mine {
	align-self: flex-end;
	padding: 7px 14px;
	color: #fff6dc;
	background: var(--glass-facet), var(--glass);
	border: 1px solid color-mix(in srgb, var(--gold) 55%, transparent);
	border-radius: 16px 16px 4px 16px;
	box-shadow: 0 6px 18px rgba(10, 6, 14, 0.35);
}

/* What it said, and that it thinks: glass on the left, a rune before its first. */
.said,
.thinking {
	align-self: flex-start;
	padding: 7px 14px;
	background: var(--glass-facet), var(--glass);
	border: 1px solid rgba(255, 255, 255, 0.12);
	border-radius: 16px 16px 16px 4px;
	box-shadow: 0 6px 18px rgba(10, 6, 14, 0.35);
}

/* What either did: a row of glass with its mark, on the side of who did it. */
.did,
.undid,
.refused {
	align-self: flex-start;
	padding: 4px 11px 4px 8px;
	font-family: var(--font-mono);
	font-size: 12.5px;
	background: rgba(26, 18, 32, 0.9);
	border-left: 2px solid var(--act);
	border-radius: 4px 9px 9px 4px;
	backdrop-filter: blur(6px);
}

.own:is(.did, .undid, .refused) {
	flex-direction: row-reverse;
	align-self: flex-end;
	padding: 4px 8px 4px 11px;
	border-right: 2px solid var(--act);
	border-left: 0;
	border-radius: 9px 4px 4px 9px;
}

.did {
	--act: #8fd694;
}

.undid {
	--act: var(--gold);
	opacity: 0.85;
}

.refused {
	--act: #ff8f78;
}

.mark {
	font-weight: 700;
	color: var(--act);
}

/* The verdict of a judge's thought: a check mark when all is approved, a gavel when something is turned down. */
.verdict {
	font-weight: 700;
}

.verdict.approved {
	color: #8fd694;
}

svg.verdict {
	width: 1em;
	height: 1em;
	vertical-align: -0.15em;
	fill: #ff8f78;
	stroke: #ff8f78;
	stroke-width: 1.8;
	stroke-linecap: round;
}

svg.verdict rect {
	stroke: none;
}

/* A thought: one line that folds open to its reasoning and the Arc it wrote. */
.thought {
	align-self: flex-start;
	max-width: 100%;
	font-size: 13px;
	animation: rise var(--slow) var(--ease-out);
}

.thought.lead {
	margin-top: 7px;
}

.title {
	display: flex;
	align-items: center;
	gap: 9px;
	padding: 6px 13px 6px 11px;
	font: inherit;
	color: var(--glass-text);
	background: var(--glass-facet), var(--glass);
	border: 1px solid rgba(255, 255, 255, 0.12);
	border-radius: 999px;
	box-shadow: 0 6px 18px rgba(10, 6, 14, 0.35);
	cursor: pointer;
}

.title:hover {
	border-color: rgba(233, 196, 106, 0.6);
}

.failed .title {
	color: #ff8f78;
}

.caret {
	transition: transform var(--quick);
}

.caret.open {
	transform: rotate(90deg);
}

.body {
	margin: 5px 0 2px;
	padding: 9px 13px;
	max-height: 190px;
	overflow-y: auto;
	background: var(--glass-facet), var(--glass);
	border: 1px solid rgba(233, 196, 106, 0.22);
	border-radius: 4px 14px 14px;
	box-shadow: 0 8px 26px rgba(10, 6, 14, 0.4);
}

.writing .body {
	border-color: rgba(233, 196, 106, 0.6);
}

.wrong .body {
	border-color: #ff8f78;
}

.reasoning {
	margin: 0 0 6px;
	font-style: italic;
	line-height: 1.4;
	opacity: 0.65;
	white-space: pre-wrap;
}

.reasoning:last-child {
	margin-bottom: 0;
}

.arc {
	font-family: var(--font-mono);
	font-size: 12.5px;
	line-height: 1.35;
}

.error {
	margin: 6px 0 0;
	color: #ff8f78;
}

/* A small turning diamond: the gamemaster. */
.rune {
	flex: none;
	align-self: center;
	width: 9px;
	height: 9px;
	margin: 0 2px 0 3px;
	background: linear-gradient(135deg, #fff3c4, var(--gold) 45%, #b58cff);
	border-radius: 2px;
	transform: rotate(45deg);
	box-shadow: 0 0 10px rgba(233, 196, 106, 0.75);
}

.thinking .rune,
.rune.busy {
	animation: turn 1.6s linear infinite;
}

.shimmer {
	color: transparent;
	background: linear-gradient(100deg, rgba(239, 230, 210, 0.75) 35%, #fff 50%, rgba(239, 230, 210, 0.75) 65%) 0 0 / 220% 100%;
	background-clip: text;
	-webkit-background-clip: text;
	text-shadow: none;
	animation: shimmer 1.8s linear infinite;
}

/* The closed say box: press Enter, or it, to write; beside it, while it thinks, stop. */
.bar {
	display: flex;
	align-items: center;
	justify-content: center;
	gap: 8px;
}

.stop {
	flex: none;
	width: 40px;
	height: 40px;
	padding: 0;
	font-size: 12px;
	color: #fff6dc;
	background: rgba(200, 67, 47, 0.8);
	border: 1px solid rgba(255, 255, 255, 0.2);
	border-radius: 50%;
	cursor: pointer;
	pointer-events: auto;
}

.undo {
	flex: none;
	height: 40px;
	padding: 0 15px 0 12px;
	font-size: 14px;
	border-radius: 999px;
	box-shadow: 0 6px 18px rgba(10, 6, 14, 0.35);
	pointer-events: auto;
}

.undo span {
	color: var(--gold);
}

.sub {
	margin: -4px 0 0;
	font-size: 12px;
	line-height: 16px;
	text-align: center;
	color: var(--on-world);
	text-shadow: var(--on-world-edge);
}

.stop:hover {
	background: rgba(220, 84, 62, 0.95);
}

.ask {
	display: flex;
	align-items: center;
	gap: 11px;
	width: min(460px, 100%);
	padding: 11px 13px 11px 15px;
	font-size: 14px;
	text-align: left;
	border-radius: 999px;
	box-shadow: 0 10px 34px rgba(10, 6, 14, 0.45), inset 0 1px 0 rgba(255, 255, 255, 0.08);
	cursor: text;
	pointer-events: auto;
	transition: border-color var(--quick), box-shadow var(--quick), transform var(--quick);
}

.ask:hover,
.ask:focus-visible {
	box-shadow: 0 10px 34px rgba(10, 6, 14, 0.45), 0 0 22px rgba(233, 196, 106, 0.28);
	transform: translateY(-1px);
}

.prompt {
	flex: 1;
	min-width: 0;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
	opacity: 0.72;
}

/* One line of what it is at; not the rows of the talk these kinds are named after. */
.prompt.status {
	align-self: center;
	padding: 0;
	font: inherit;
	background: none;
	border: 0;
	box-shadow: none;
	backdrop-filter: none;
	opacity: 1;
}

kbd {
	padding: 2px 8px;
	font-family: var(--font-mono);
	font-size: 11px;
	color: var(--glass-text);
	background: rgba(255, 255, 255, 0.09);
	border-radius: 6px;
}

@keyframes rise {
	from {
		opacity: 0;
		transform: translateY(8px);
	}
}

@keyframes turn {
	to {
		transform: rotate(405deg);
	}
}

@keyframes shimmer {
	from {
		background-position: 110% 0;
	}

	to {
		background-position: -110% 0;
	}
}

@media (prefers-reduced-motion: reduce) {
	.line,
	.rune,
	.shimmer {
		animation: none !important;
	}

	.shimmer {
		color: inherit;
		background: none;
	}
}
</style>
