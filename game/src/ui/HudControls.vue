<script setup lang="ts">
import { inject, ref, watch } from 'vue';
import { spaced } from '../spaced';
import type { HudModel } from './hud-model';
import { sessionKey } from './session-key';
import HudDialog from './HudDialog.vue';

const props = defineProps<{
	hud:HudModel;
}>();

const session = inject(sessionKey);
/** Where each slider is dragged to, by name, until it is set. */
const dragged = ref<{ [slider:string]:number }>({});

watch(() => props.hud.controls, () => {
	dragged.value = {};
});

function operate(control:string, to?:number | string | boolean):void {
	const panel = props.hud.controls;
	if (panel) {
		session?.value?.operate(panel.thing, control, to);
	}
}
</script>

<template>
	<HudDialog :open="!!hud.controls" :title="spaced(hud.controls?.thing ?? '')" :width="440" @close="hud.controls = null">
		<ul class="rows">
			<li v-for="(row, i) in hud.controls?.rows" :key="i" class="row">
				<template v-if="row.kind === 'slider'">
					<label :for="`control-${row.name}`">{{ spaced(row.name) }} <b>{{ dragged[row.name] ?? row.value }}</b></label>
					<input
						:id="`control-${row.name}`"
						type="range"
						:min="row.min"
						:max="row.max"
						:step="row.step || 'any'"
						:value="dragged[row.name] ?? row.value"
						@input="dragged[row.name] = Number(($event.target as HTMLInputElement).value)"
						@change="operate(row.name, Number(($event.target as HTMLInputElement).value))"
					>
				</template>
				<label v-else-if="row.kind === 'switch'" class="switch">
					<input type="checkbox" :checked="row.value" @change="operate(row.name, ($event.target as HTMLInputElement).checked)">
					{{ spaced(row.name) }}
				</label>
				<template v-else-if="row.kind === 'choice'">
					<span class="name">{{ spaced(row.name) }}</span>
					<div class="choices">
						<button v-for="option in row.options" :key="option" type="button" class="press" :class="{ on: option === row.value }" @click="operate(row.name, option)">{{ spaced(option) }}</button>
					</div>
				</template>
				<template v-else-if="row.kind === 'text'">
					<label :for="`control-${row.name}`">{{ spaced(row.name) }}</label>
					<input :id="`control-${row.name}`" type="text" maxlength="80" :value="row.value" @change="operate(row.name, ($event.target as HTMLInputElement).value)">
				</template>
				<button v-else-if="row.kind === 'button'" type="button" class="press" @click="operate(row.name)">{{ spaced(row.name) }}</button>
				<p v-else>{{ row.text }}</p>
			</li>
		</ul>
	</HudDialog>
</template>

<style scoped>
.rows {
	display: grid;
	gap: 12px;
	margin: 12px 0;
	padding: 0;
	list-style: none;
}

.row {
	display: grid;
	gap: 6px;
}

.row input {
	width: 100%;
	accent-color: var(--ink);
}

.row label,
.name {
	text-transform: capitalize;
}

.switch {
	display: flex;
	align-items: center;
	gap: 8px;
	cursor: pointer;
}

.choices {
	display: flex;
	gap: 6px;
}

.choices .press {
	flex: 1;
}

.press.on {
	background: var(--ink);
	color: var(--parchment);
}

.row p {
	margin: 0;
}

.press {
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
