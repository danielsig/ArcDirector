<script setup lang="ts">
import { inject } from 'vue';
import { spaced } from '../spaced';
import type { HudModel } from './hud-model';
import { sessionKey } from './session-key';
import HudDialog from './HudDialog.vue';

const props = defineProps<{
	hud:HudModel;
}>();

const session = inject(sessionKey);

function take(quest:string):void {
	props.hud.board = null;
	session?.value?.takeQuest(quest);
}
</script>

<template>
	<HudDialog :open="!!hud.board" title="Quests" :width="560" @close="hud.board = null">
		<p v-if="!hud.board?.length" class="none">No quests are up.</p>
		<ul v-else class="notes">
			<li v-for="quest in hud.board" :key="quest.name" class="note">
				<div>
					<h3>{{ spaced(quest.name) }}</h3>
					<p>{{ quest.text }}</p>
				</div>
				<button type="button" class="take" @click="take(quest.name)">Take</button>
			</li>
		</ul>
	</HudDialog>
</template>

<style scoped>
.notes {
	display: grid;
	gap: 10px;
	margin: 12px 0;
	padding: 0;
	list-style: none;
}

.note {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 16px;
	padding: 10px 14px;
	border: var(--line-thin) solid var(--ink-soft);
	border-radius: var(--radius-small);
}

.note h3,
.note p,
.none {
	margin: 4px 0;
}

.take {
	min-width: 72px;
	min-height: 44px;
	border: var(--line-thin) solid var(--ink);
	border-radius: var(--radius-small);
	background: none;
	color: inherit;
	font: inherit;
	font-weight: 600;
	cursor: pointer;
}
</style>
