<script setup lang="ts">
import { computed, ref } from 'vue';
import type { ControlView, JsonValue } from 'arc-director';
import { spaced } from '../spaced';
import { slotStyle } from './slot-style';

const props = defineProps<{
	rows:readonly ControlView[];
	/** Lays the rows side by side, wrapping, a hotbar's way; else one under another. */
	isAcross?:boolean;
}>();

const emit = defineEmits<{
	operate:[control:string, to?:JsonValue];
}>();

/** How a row looks on a panel. */
type Widget = 'range' | 'switch' | 'choice' | 'line' | 'button' | 'label' | 'readout' | 'section';
/** How each kind of row looks, by its kind. */
const BY_KIND:{ readonly [kind:string]:Widget } = { slider: 'range', toggle: 'switch', button: 'button', label: 'label', section: 'section' };
/** How a row of a kind {@link BY_KIND} lacks looks, by the type of value it sets. */
const BY_TYPE:{ readonly [type:string]:Widget } = { number: 'range', switch: 'switch', option: 'choice', text: 'line' };

/** Where each slider is dragged to, by name, until it is set. */
const dragged = ref<{ [slider:string]:number }>({});

/** How `row` looks: a value only read as a readout, else by its kind, else by its value's type, else a nameless row as a line of text; none for a row the panel does not show (a law it keeps). */
function widgetOf(row:ControlView):Widget | undefined {
	if (row.isReadOnly) {
		return 'readout';
	}
	return BY_KIND[row.control.kind] ?? BY_TYPE[row.spec?.type ?? ''] ?? (row.control.name === undefined ? 'label' : undefined);
}

/** The rows the panel shows: those with a widget. */
const shown = computed(() => (isLaidOut.value ? flat(props.rows) : props.rows).filter((row) => widgetOf(row) !== undefined));
/** `rows`, each section's in its place. */
const flat = (rows:readonly ControlView[]):ControlView[] => rows.flatMap((row) => (row.rows ? flat(row.rows) : [row]));
/** Whether the panel's layout places any of its rows, a section's too: the rows then lie in a box of their own, sections let go, each placed one at its slot. */
const isLaidOut = computed(() => flat(props.rows).some((row) => row.slot));

function operate(control:string, to?:JsonValue):void {
	emit('operate', control, to);
}
</script>

<template>
	<ul class="rows" :class="{ across: isAcross && !isLaidOut, laid: isLaidOut }">
		<li v-for="(row, i) in shown" :key="i" class="row" :class="{ placed: row.slot }" :style="row.slot ? slotStyle(row.slot) : undefined">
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
			<section v-else-if="widgetOf(row) === 'section'" class="section">
				<h4 class="name">{{ spaced(row.control.name ?? '') }}</h4>
				<HudPanel :rows="row.rows ?? []" @operate="operate" />
			</section>
			<p v-else>{{ row.shown }}</p>
		</li>
	</ul>
</template>

<style scoped>
.rows {
	display: grid;
	gap: 12px;
	margin: 12px 0;
	padding: 0;
	list-style: none;
}

/* Rows the panel's layout places lie at their slots, in hundredths of the box the rows fill. */
.rows.laid {
	position: relative;
	flex: 1;
	min-height: 10em;
}

.placed {
	position: absolute;
	box-sizing: border-box;
	overflow: hidden;
}

.rows.across {
	display: flex;
	flex-wrap: wrap;
}

.across > .row {
	flex: 1 1 auto;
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

.row p,
.section h4 {
	margin: 0;
}

.section {
	padding-left: 10px;
	border-left: var(--line-thin) solid var(--ink-soft);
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
