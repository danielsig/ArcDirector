<script setup lang="ts">
import { computed } from 'vue';
import type { HudModel } from './hud-model';

const props = defineProps<{
	hud:HudModel;
}>();

/** Pixels across the stage's ground. */
const SIDE = 200;
/** Each knight's mark, by its id; any other a pale one. */
const COLORS:{ readonly [id:string]:string } = { Red: '#e0574f', Blue: '#4f8de0' };

const stage = computed(() => props.hud.stage);

/** Where a point of the stage's ground is in the picture. */
const at = computed(() => {
	const view = stage.value;
	if (!view) {
		return (): { x:number; y:number } => ({ x: 0, y: 0 });
	}
	const span = Math.max(1, view.to.x - view.from.x, view.to.z - view.from.z);
	return (x:number, z:number) => ({ x: ((x - view.from.x) / span) * SIDE, y: ((z - view.from.z) / span) * SIDE });
});
</script>

<template>
	<div v-if="stage" class="hud-stage" aria-label="simulation">
		<div class="title">
			Trial{{ stage.item ? `: Red with ${stage.item}` : '' }} · {{ Math.round(stage.seconds) }} s
		</div>
		<svg :width="SIDE" :height="SIDE" :viewBox="`0 0 ${SIDE} ${SIDE}`">
			<rect :width="SIDE" :height="SIDE" class="ground" />
			<g v-for="knight in stage.knights" :key="knight.id" :transform="`translate(${at(knight.x, knight.z).x} ${at(knight.x, knight.z).y})`">
				<circle r="6" :fill="COLORS[knight.id] ?? '#ccc'" :opacity="knight.hp > 0 ? 1 : 0.35" />
				<rect x="-12" y="-14" width="24" height="3" class="bar" />
				<rect x="-12" y="-14" :width="24 * knight.hp / Math.max(1, knight.maxHP)" height="3" class="hp" />
				<text y="18" text-anchor="middle">{{ knight.id }} {{ knight.hp }}/{{ knight.maxHP }}{{ knight.doing ? ` · ${knight.doing}` : '' }}</text>
			</g>
		</svg>
		<ol class="sounds">
			<li v-for="(sound, i) in stage.sounds" :key="i" :class="{ home: !sound.isStage }">
				{{ sound.at.toFixed(1) }} s {{ sound.name }} <span class="from">{{ sound.isStage ? 'arena' : 'here' }}</span>
			</li>
		</ol>
	</div>
</template>

<style scoped>
.hud-stage {
	position: absolute;
	left: 16px;
	bottom: 16px;
	padding: 8px;
	background: rgba(14, 16, 22, 0.82);
	border-radius: 8px;
	color: #e8e4d8;
	font: 12px/1.3 system-ui, sans-serif;
	pointer-events: none;
}
.title {
	margin-bottom: 6px;
	font-weight: 600;
}
.ground {
	fill: #4f6b3a;
}
.bar {
	fill: #222;
}
.hp {
	fill: #6fd06a;
}
text {
	fill: #fff;
	font-size: 10px;
	paint-order: stroke;
	stroke: #000;
	stroke-width: 2px;
}
.sounds {
	margin: 6px 0 0;
	padding: 0;
	list-style: none;
	max-height: 160px;
	overflow: hidden;
}
.sounds .home {
	color: #f0c060;
}
.from {
	opacity: 0.6;
}
</style>
