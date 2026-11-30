<script setup lang="ts">
/** A setting's round button back to Auto, left of its control. It keeps its place, unseen, while the setting is on Auto. */
defineProps<{ auto:boolean }>();
const emit = defineEmits<{ reset:[] }>();
</script>

<template>
	<button type="button" class="reset" :class="{ auto }" :disabled="auto" title="Back to Auto" aria-label="Back to Auto" @click.stop="emit('reset')">
		<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12a8 8 0 1 0 2.4-5.7M4 4v5h5" /></svg>
	</button>
</template>

<style scoped>
.reset {
	flex: 0 0 auto;
	width: 26px;
	height: 26px;
	/* Pushes the name left, and stays by the control. */
	margin: 0 -8px 0 auto;
	display: grid;
	place-items: center;
	padding: 0;
	color: inherit;
	background: none;
	border: 0;
	border-radius: 50%;
	cursor: pointer;
}

.reset.auto {
	visibility: hidden;
}

.reset:hover {
	background: var(--gold);
}

.reset:focus-visible {
	outline: var(--line-thin) solid var(--gold-deep);
}

.reset svg {
	width: 18px;
	height: 18px;
	fill: none;
	stroke: currentColor;
	stroke-width: 2.6;
	stroke-linecap: round;
	stroke-linejoin: round;
}
</style>
