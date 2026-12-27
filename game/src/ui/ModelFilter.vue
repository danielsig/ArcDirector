<script setup lang="ts">
import { nextTick, watch } from 'vue';

/**
 * The box that finds a model among many by the words typed into it. As filtering starts, each of `lists` keeps the height
 * it had, so the panel does not jump as matches thin out; `filtered` follows each change once the lists show it.
 */
const props = withDefaults(defineProps<{
	lists:()=>HTMLElement[];
	placeholder?:string;
}>(), { placeholder: 'Find a model' });

const emit = defineEmits<{
	filtered: [];
}>();

const query = defineModel<string>({ required: true });

// Pre-flush: measured before the filter applies.
watch(query, (now, was) => {
	if (now && !was) {
		props.lists().forEach((list) => {
			list.style.minHeight = `${list.clientHeight}px`;
		});
	}
	void nextTick(() => emit('filtered'));
});
</script>

<template>
	<label class="filter">
		<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6" /><path d="M15 15l5 5" /></svg>
		<input v-model="query" type="search" :placeholder="placeholder" aria-label="Find a model">
	</label>
</template>

<style scoped>
.filter {
	flex: 0 0 auto;
	min-width: 0;
	display: flex;
	align-items: center;
	gap: 6px;
	padding: 0 10px;
	height: 38px;
	border: var(--line-thin) solid var(--ink-soft);
	border-radius: 999px;
	transition: background var(--quick) var(--ease-out);
}

.filter:focus-within {
	border-color: var(--ink);
	background: var(--parchment-deep);
}

.filter svg {
	flex: 0 0 auto;
	width: 16px;
	height: 16px;
	fill: none;
	stroke: var(--ink);
	stroke-width: 2.6;
	stroke-linecap: round;
}

.filter input {
	flex: 1 1 auto;
	min-width: 0;
	font: inherit;
	font-size: 15px;
	color: var(--ink);
	background: none;
	border: 0;
	outline: none;
}

.filter input::placeholder {
	color: var(--ink);
	opacity: 0.6;
}
</style>
