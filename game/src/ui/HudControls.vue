<script setup lang="ts">
import { computed, inject, ref, watch } from 'vue';
import type { ControlView, JsonValue } from 'arc-director';
import { spaced } from '../spaced';
import type { HudModel } from './hud-model';
import { sessionKey } from './session-key';
import HudDialog from './HudDialog.vue';

const props = defineProps<{
	hud:HudModel;
}>();

/** How a row looks on the player's panel. */
type Widget = 'range' | 'switch' | 'choice' | 'line' | 'button' | 'label' | 'readout';
/** How each kind of row looks, by its kind. */
const BY_KIND:{ readonly [kind:string]:Widget } = { slider: 'range', toggle: 'switch', button: 'button', label: 'label' };
/** How a row of a kind {@link BY_KIND} lacks looks, by the type of value it sets. */
const BY_TYPE:{ readonly [type:string]:Widget } = { number: 'range', switch: 'switch', option: 'choice', text: 'line' };

const session = inject(sessionKey);
/** Where each slider is dragged to, by name, until it is set. */
const dragged = ref<{ [slider:string]:number }>({});

watch(() => props.hud.controls?.thing, () => {
	dragged.value = {};
});

/** How `row` looks: a value only read as a readout, else by its kind, else by its value's type, else a nameless row as a line of text; none for a row the panel does not show (a law it keeps). */
function widgetOf(row:ControlView):Widget | undefined {
	if (row.isReadOnly) {
		return 'readout';
	}
	return BY_KIND[row.control.kind] ?? BY_TYPE[row.spec?.type ?? ''] ?? (row.control.name === undefined ? 'label' : undefined);
}

/** The rows the panel shows: those with a widget. */
const rows = computed(() => (props.hud.controls?.rows ?? []).filter((row) => widgetOf(row) !== undefined));

function operate(control:string, to?:JsonValue):void {
	const panel = props.hud.controls;
	if (panel) {
		session?.value?.operate(panel.thing, control, to);
	}
}
</script>

<template>
	<HudDialog :open="!!hud.controls" :title="spaced(hud.controls?.thing ?? '')" :width="440" @close="hud.controls = null">
		<ul class="rows">
			<li v-for="(row, i) in rows" :key="i" class="row">
				<template v-if="widgetOf(row) === 'range' && row.control.name && typeof row.value === 'number'">
					<label :for="`control-${row.control.name}`">{{ spaced(row.control.name) }} <b>{{ dragged[row.control.name] ?? row.value }}</b></label>
					<input
						:id="`control-${row.control.name}`"
						type="range"
						:min="row.spec?.min ?? 0"
						:max="row.spec?.max ?? 1"
						:step="row.spec?.step || 'any'"
						:value="dragged[row.control.name] ?? row.value"
						@input="dragged[row.control.name!] = Number(($event.target as HTMLInputElement).value)"
						@change="operate(row.control.name!, Number(($event.target as HTMLInputElement).value))"
					>
				</template>
				<label v-else-if="widgetOf(row) === 'switch' && row.control.name" class="switch">
					<input type="checkbox" :checked="row.value === true" @change="operate(row.control.name!, ($event.target as HTMLInputElement).checked)">
					{{ spaced(row.control.name) }}
				</label>
				<template v-else-if="widgetOf(row) === 'choice' && row.control.name">
					<span class="name">{{ spaced(row.control.name) }}</span>
					<div class="choices">
						<button v-for="option in row.spec?.options ?? []" :key="option" type="button" class="press" :class="{ on: option === row.value }" @click="operate(row.control.name!, option)">{{ spaced(option) }}</button>
					</div>
				</template>
				<template v-else-if="widgetOf(row) === 'line' && row.control.name">
					<label :for="`control-${row.control.name}`">{{ spaced(row.control.name) }}</label>
					<input :id="`control-${row.control.name}`" type="text" maxlength="80" :value="String(row.value ?? '')" @change="operate(row.control.name!, ($event.target as HTMLInputElement).value)">
				</template>
				<p v-else-if="widgetOf(row) === 'readout' && row.control.name"><span class="name">{{ spaced(row.control.name) }}</span> <b>{{ row.shown }}</b></p>
				<button v-else-if="widgetOf(row) === 'button' && row.control.name" type="button" class="press" @click="operate(row.control.name!)">{{ spaced(row.control.name) }}</button>
				<p v-else>{{ row.shown }}</p>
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
