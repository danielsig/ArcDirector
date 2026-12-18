<script setup lang="ts">
import { nextTick, ref, watch } from 'vue';
import type { HudChatLine, HudModel } from './hud-model';

const props = defineProps<{
	hud:HudModel;
}>();

const logEl = ref<HTMLElement | null>(null);
/** The log is scrolled to its newest line: new lines keep it there. Scrolled up, it stays where it was. */
const isPinned = ref(true);

function atBottom(el:HTMLElement):boolean {
	return el.scrollHeight - el.scrollTop - el.clientHeight < 8;
}

function onScroll():void {
	if (logEl.value) {
		isPinned.value = atBottom(logEl.value);
	}
}

async function toBottom():Promise<void> {
	await nextTick();
	if (logEl.value) {
		logEl.value.scrollTop = logEl.value.scrollHeight;
	}
}

watch(() => props.hud.chatOpen, (isOpen) => {
	if (isOpen) {
		isPinned.value = true;
		void toBottom();
	}
});

watch(() => props.hud.chatShown.length, () => {
	if (isPinned.value) {
		void toBottom();
	}
});

watch(() => props.hud.chatFocus, async (at) => {
	await nextTick();
	logEl.value?.querySelector(`[data-at="${at}"]`)?.scrollIntoView({ block: 'nearest' });
});

function focus(at:number):void {
	props.hud.chatFocus = props.hud.chatFocus === at ? -1 : at;
}

function isAct(line:HudChatLine):boolean {
	return line.act !== undefined;
}

function initial(id:string):string {
	return id.slice(0, 1).toUpperCase();
}
</script>

<template>
	<div v-if="hud.chatOpen" class="hud-chat" aria-label="chat history">
		<div class="head">Chat <span class="hint">↑ ↓ to pick · C to close</span></div>
		<div ref="logEl" class="log" @scroll="onScroll">
			<div v-if="hud.chatShown.length === 0" class="empty">No one in view has spoken yet.</div>
			<div
				v-for="(line, i) in hud.chatShown"
				:key="i"
				:data-at="i"
				class="line"
				:class="{ act: isAct(line), focused: hud.chatFocus === i }"
				@click="focus(i)"
			>
				<template v-if="isAct(line)">
					<div class="pair">
						<span class="face small speaker">
							<img v-if="hud.portraits[line.speaker]" :src="hud.portraits[line.speaker]" alt="">
							<template v-else>{{ initial(line.speaker) }}</template>
						</span>
						<span class="name">{{ line.speaker }}</span>
						<template v-if="line.to">
							<span class="arrow">→</span>
							<span class="face small partner">
								<img v-if="hud.portraits[line.to]" :src="hud.portraits[line.to]" alt="">
								<template v-else>{{ initial(line.to) }}</template>
							</span>
							<span class="name">{{ line.to }}</span>
						</template>
					</div>
					<div class="did">{{ line.text }}</div>
				</template>
				<template v-else>
					<span class="face speaker">
						<img v-if="hud.portraits[line.speaker]" :src="hud.portraits[line.speaker]" alt="">
						<template v-else>{{ initial(line.speaker) }}</template>
					</span>
					<div class="body">
						<div class="who">
							{{ line.speaker }}<template v-if="line.to">
								<span class="arrow">→</span><span class="face tiny partner">
									<img v-if="hud.portraits[line.to]" :src="hud.portraits[line.to]" alt="">
									<template v-else>{{ initial(line.to) }}</template>
								</span>{{ line.to }}
							</template>
						</div>
						<div class="said">{{ line.text }}</div>
					</div>
				</template>
			</div>
		</div>
	</div>
</template>

<style scoped>
/* The chat history: a parchment panel under the hearts and gold, as the pause menu's. */
.hud-chat {
	position: absolute;
	top: 98px;
	left: 14px;
	width: min(440px, 46vw);
	max-height: min(62vh, 560px);
	display: flex;
	flex-direction: column;
	pointer-events: auto;
	color: var(--ink);
	font-family: var(--font);
	background: var(--parchment);
	border: var(--line) solid var(--ink);
	border-radius: var(--radius);
	box-shadow: var(--shadow-panel);
	overflow: hidden;
}

.head {
	flex: 0 0 auto;
	padding: 10px 14px 8px;
	font-size: 18px;
	font-weight: 700;
	border-bottom: var(--line-thin) solid var(--ink-soft);
}

.hint {
	float: right;
	margin-top: 3px;
	font-size: 12px;
	font-weight: 400;
	opacity: 0.6;
}

.log {
	flex: 1 1 auto;
	overflow-y: auto;
	padding: 8px 8px 10px;
	min-height: 80px;
}

.empty {
	padding: 0 6px;
	opacity: 0.6;
	font-size: 14px;
}

.line {
	display: flex;
	gap: 10px;
	align-items: flex-start;
	margin-bottom: 4px;
	padding: 6px;
	border: 2px solid transparent;
	border-radius: 10px;
	cursor: pointer;
}

.line:last-child {
	margin-bottom: 0;
}

/* The focused line, as its speaker's ring on the ground. */
.line.focused {
	border-color: #f2c14e;
	background: rgba(242, 193, 78, 0.18);
}

/* A face: the character's head shot in a circle, or its initial until it is drawn. Gold is the speaker, as its ring on
   the ground; dashed blue is whom it was said to. */
.face {
	flex: 0 0 auto;
	display: inline-flex;
	align-items: center;
	justify-content: center;
	width: 42px;
	height: 42px;
	border-radius: 50%;
	overflow: hidden;
	background: var(--ink-soft);
	color: var(--parchment);
	font-weight: 700;
	font-size: 18px;
	box-sizing: border-box;
}

.face img {
	width: 100%;
	height: 100%;
	object-fit: cover;
}

.face.speaker {
	border: 3px solid #f2c14e;
}

.face.partner {
	border: 2px dashed #5aa8e6;
}

.face.small {
	width: 22px;
	height: 22px;
	font-size: 11px;
}

.face.small.speaker {
	border-width: 2px;
}

.face.tiny {
	width: 18px;
	height: 18px;
	margin-right: 4px;
	vertical-align: -4px;
	font-size: 10px;
}

.body {
	min-width: 0;
	flex: 1 1 auto;
}

.who {
	margin-bottom: 1px;
	font-size: 14px;
	font-weight: 700;
	color: var(--gold-deep);
}

.arrow {
	margin: 0 5px;
	opacity: 0.7;
}

.said {
	font-size: 14px;
	line-height: 1.4;
	white-space: pre-wrap;
}

/* Something done, not said: one short row of the two faces and names, what was done in bold under it. */
.line.act {
	flex-direction: column;
	gap: 1px;
	padding: 3px 6px;
}

.pair {
	display: flex;
	align-items: center;
	gap: 4px;
	font-size: 12px;
	line-height: 1;
	color: var(--gold-deep);
}

.pair .arrow {
	margin: 0 2px;
}

.did {
	padding-left: 26px;
	font-size: 12px;
	font-weight: 700;
	line-height: 1.25;
}
</style>
