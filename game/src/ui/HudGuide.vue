<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, useTemplateRef, watch } from 'vue';
import { SCENE_KEYS } from '../scenes/scene';
import { SCENES } from '../scenes/scene-registry';
import type { HudModel } from './hud-model';
import { readBackquoteGlyph, universalKeys } from './bindings';
import { briefSeen, markBriefSeen } from './briefs';
import HudDialog from './HudDialog.vue';

const props = defineProps<{
	hud:HudModel;
	sceneID:string;
}>();

const scene = computed(() => SCENES[props.sceneID]);
const btn = useTemplateRef('btn');
const consoleKey = ref('~');
const rows = computed(() => universalKeys(consoleKey.value));

/** Reads what the AI log's key is printed with on the keyboard layout in use now. */
function readConsoleKey():void {
	void readBackquoteGlyph().then((glyph) => {
		consoleKey.value = glyph;
	});
}

// A scene's first visit opens it, unless it opens with an invitation.
watch(
	() => props.sceneID,
	(id) => {
		const first = !!SCENES[id] && !SCENES[id].starters && !briefSeen(id);
		if (first) {
			markBriefSeen(id);
		}
		props.hud.guideOpen = first;
	},
	{ immediate: true },
);

// The layout can change at any time (a language switch), so read it each time the window opens,
// and again on any key press while it is open.
watch(() => props.hud.guideOpen, (open) => {
	if (open) {
		readConsoleKey();
	}
}, { immediate: true });

function onAnyKey():void {
	if (props.hud.guideOpen) {
		readConsoleKey();
	}
}

onMounted(() => {
	window.addEventListener('keydown', onAnyKey);
});

watch(
	() => props.hud.menuOpen,
	(open) => {
		if (open) {
			props.hud.guideOpen = false;
		}
	},
);

onUnmounted(() => {
	window.removeEventListener('keydown', onAnyKey);
	props.hud.guideOpen = false;
});
</script>

<template>
	<button
		ref="btn"
		type="button"
		class="quick-btn guide"
		:class="{ on: hud.guideOpen, away: hud.menuOpen }"
		:aria-expanded="hud.guideOpen"
		aria-label="About this scene, and the keys"
		title="About this scene, and the keys"
		@click.stop="hud.guideOpen = !hud.guideOpen"
	>
		<svg viewBox="0 0 24 24" aria-hidden="true">
			<!-- An open guidebook: lines of text, and a ribbon marking a page. -->
			<path fill="currentColor" d="M11.2 6.2C9 4.6 6 4 2.2 4.3v14.4c3.8-.3 6.8.3 9 1.9z" />
			<path fill="currentColor" d="M12.8 6.2C15 4.6 18 4 21.8 4.3v14.4c-3.8-.3-6.8.3-9 1.9z" />
			<path
				fill="currentColor"
				d="M1 6.5v13.4c4.4-.4 8.3.3 11 2.1 2.7-1.8 6.6-2.5 11-2.1V6.5h-.6v12.6c-4.3-.2-7.9.5-10.4 2.2-2.5-1.7-6.1-2.4-10.4-2.2V6.5z"
			/>
			<path
				fill="none"
				stroke="var(--parchment)"
				stroke-width="1.3"
				stroke-linecap="round"
				d="M4.4 8.3c1.8-.1 3.4.2 4.7.9M4.4 11.3c1.8-.1 3.4.2 4.7.9M4.4 14.3c1.8-.1 3.4.2 4.7.9M19.6 11.3c-1.8-.1-3.4.2-4.7.9M19.6 14.3c-1.8-.1-3.4.2-4.7.9"
			/>
			<path fill="var(--parchment)" d="M16.4 4h2.4v5.6l-1.2-.9-1.2.9z" />
		</svg>
	</button>
	<HudDialog :open="hud.guideOpen && !!scene" :title="scene?.title ?? ''" :width="1000" :from="btn" @close="hud.guideOpen = false">
		<div class="columns">
			<section class="column about">
				<h3>About</h3>
				<p class="copy">{{ scene?.brief }}</p>
			</section>
			<section class="column keys">
				<h3>Keys</h3>
				<dl>
					<div v-for="row in [...rows, ...SCENE_KEYS, ...(scene?.keys ?? [])]" :key="row.action" class="row">
						<dt>{{ row.action }}</dt>
						<dd>{{ row.key }}</dd>
					</div>
				</dl>
			</section>
		</div>
	</HudDialog>
</template>

<style scoped>
.guide {
	/* Left of Menu. */
	right: calc(14px + var(--menu-btn) + var(--btn-gap));
}

.guide svg {
	width: 32px;
	height: 32px;
}

/*
 * Two columns, which wrap when the screen gets too narrow. Each has a rule along its left and its top, and the row hides
 * whichever of them falls outside it: side by side the rule between them stands upright, wrapped it lies flat.
 */
.columns {
	display: flex;
	flex-wrap: wrap;
	margin: 0 -28px;
	overflow: hidden;
}

.column {
	box-sizing: border-box;
	min-width: 0;
	margin: calc(-1 * var(--line-thin)) 0 0 calc(-1 * var(--line-thin));
	padding: 10px 28px 12px;
	border-top: var(--line-thin) solid var(--ink-soft);
	border-left: var(--line-thin) solid var(--ink-soft);
}

.about {
	flex: 3 1 340px;
}

.keys {
	flex: 2 1 280px;
}

h3 {
	margin: 0 0 8px;
	font-size: 14px;
	font-weight: 700;
	letter-spacing: 0.08em;
	text-transform: uppercase;
	opacity: 0.7;
}

.copy {
	margin: 0;
	font-size: 17px;
	line-height: 1.55;
	white-space: pre-wrap;
}

dl {
	margin: 0;
}

.row {
	display: grid;
	grid-template-columns: 1fr auto;
	gap: 16px;
	align-items: baseline;
	padding: 5px 0;
	border-bottom: 1px solid var(--ink-soft);
}

dt {
	margin: 0;
}

dd {
	margin: 0;
	font-weight: 700;
	text-align: right;
}
</style>
