<script setup lang="ts">
import { onMounted, onUnmounted } from 'vue';

/**
 * The model picker's card as a popover over everything: a parchment panel risen in the middle of the screen's foot,
 * over the pill there (`bottom`), or in its middle (`middle`). On the body, so no scrolling box cuts it off. A click
 * outside it, or Escape, closes it.
 */
const props = withDefaults(defineProps<{
	open:boolean;
	place?:'bottom' | 'middle';
	label:string;
}>(), { place: 'bottom' });

const emit = defineEmits<{
	close: [];
}>();

function onKey(ev:KeyboardEvent):void {
	if (props.open && ev.key === 'Escape') {
		emit('close');
	}
}

onMounted(() => {
	document.addEventListener('keydown', onKey);
});
onUnmounted(() => {
	document.removeEventListener('keydown', onKey);
});
</script>

<template>
	<Teleport to="body">
		<div v-if="open" class="shade" :class="place" @click="emit('close')" />
		<Transition name="pop">
			<div v-if="open" class="pop" :class="place" role="dialog" :aria-label="label">
				<slot />
			</div>
		</Transition>
	</Teleport>
</template>

<style scoped>
/* Over everything but the panel: a click outside the panel closes it and reaches nothing else. */
.shade {
	position: fixed;
	inset: 0;
	z-index: 1000;
}

.shade.middle {
	background: rgba(20, 12, 4, 0.35);
}

.pop {
	position: fixed;
	left: 0;
	right: 0;
	z-index: 1000;
	width: min(1000px, 100vw - 32px);
	height: min(642px, 100vh - 62px);
	margin: 0 auto;
	display: flex;
	flex-direction: column;
	padding: 14px;
	font-family: var(--font);
	color: var(--ink);
	background: var(--parchment);
	border: var(--line) solid var(--ink);
	border-radius: var(--radius-panel);
	box-shadow: var(--shadow-panel);
}

.pop.bottom {
	bottom: 46px;
	transform-origin: 50% calc(100% + 14px);
}

.pop.middle {
	top: 0;
	bottom: 0;
	margin: auto;
}

.pop-enter-active {
	transition: opacity var(--slow) var(--ease-out), transform var(--slow) var(--ease-pop);
}

.pop-leave-active {
	transition: opacity var(--quick) var(--ease-out), transform var(--quick) var(--ease-out);
}

.pop-enter-from,
.pop-leave-to {
	opacity: 0;
	transform: translateY(10px) scale(0.94);
}
</style>
