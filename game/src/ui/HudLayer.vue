<script setup lang="ts">
import type { HudModel } from './hud-model';
import HudHearts from './HudHearts.vue';
import HudGoals from './HudGoals.vue';
import HudInspect from './HudInspect.vue';
import HudCounts from './HudCounts.vue';
import HudMinimap from './HudMinimap.vue';
import HudStage from './HudStage.vue';
import HudMessage from './HudMessage.vue';
import HudModelName from './HudModelName.vue';
import HudInventory from './HudInventory.vue';
import HudTouch from './HudTouch.vue';
import HudSpeech from './HudSpeech.vue';
import HudSlates from './HudSlates.vue';
import HudAgent from './HudAgent.vue';
import HudChat from './HudChat.vue';
import HudAiLog from './HudAiLog.vue';
import HudSay from './HudSay.vue';
import HudMenu from './HudMenu.vue';
import HudQuick from './HudQuick.vue';
import HudBoard from './HudBoard.vue';
import HudControls from './HudControls.vue';
import HudGuide from './HudGuide.vue';
import HudInvitation from './HudInvitation.vue';
import HudToast from './HudToast.vue';
import HudStats from './HudStats.vue';
import HudFPS from './HudFPS.vue';
import HudKeyHints from './HudKeyHints.vue';
import { usePrefs } from './use-prefs';

defineProps<{
	hud:HudModel;
	sceneID:string;
}>();

const emit = defineEmits<{
	scenes: [];
}>();

const live = usePrefs();
</script>

<template>
	<div class="hud-layer">
		<HudSpeech :hud="hud" />
		<HudSlates :hud="hud" />
		<HudHearts v-if="live.player === 'participant'" :hud="hud" />
		<HudGoals :hud="hud" />
		<HudInspect :hud="hud" />
		<HudCounts v-if="live.player === 'participant'" :hud="hud" />
		<HudInventory v-if="!hud.agent || live.player !== 'camera'" :hud="hud" />
		<HudTouch v-if="hud.touch && live.player !== 'camera' && !hud.menuOpen" :hud="hud" />
		<HudMessage :hud="hud" />
		<!-- With the pointer locked, what the middle of the screen aims at; it fills when something is aimed at. -->
		<div v-if="hud.pointerLocked && hud.isOverShoulder && live.player !== 'camera' && !hud.menuOpen" class="aim-dot" :class="{ aimed: hud.cursorName }" />
		<HudModelName :hud="hud" />
		<!-- Before the invitation and the talk, whose buttons Tab reaches from its field. -->
		<HudSay :hud="hud" />
		<HudInvitation v-if="hud.sayOpen && hud.starters.length > 0 && !hud.menuOpen" :hud="hud" />
		<HudAgent v-if="hud.agent && !hud.menuOpen" :hud="hud" />
		<HudChat v-else-if="!hud.agent" :hud="hud" />
		<HudAiLog :hud="hud" />
		<HudMinimap :hud="hud" />
		<HudStage :hud="hud" />
		<HudGuide :hud="hud" :sceneID="sceneID" />
		<HudBoard :hud="hud" />
		<HudControls :hud="hud" />
		<HudQuick :hud="hud" @scenes="emit('scenes')" />
		<HudMenu :hud="hud" @scenes="emit('scenes')" />
		<HudToast :hud="hud" />
		<HudStats :hud="hud" />
		<HudFPS :hud="hud" />
		<HudKeyHints :hud="hud" />
	</div>
</template>

<style scoped>
.hud-layer {
	position: absolute;
	inset: 0;
	z-index: 5;
	pointer-events: none;
}

.aim-dot {
	position: absolute;
	left: 50%;
	top: 50%;
	width: 6px;
	height: 6px;
	margin: -4px 0 0 -4px;
	border: 1px solid rgba(255, 255, 255, 0.85);
	border-radius: 50%;
	box-shadow: 0 0 2px rgba(0, 0, 0, 0.8);
}

.aim-dot.aimed {
	background: rgba(255, 236, 180, 0.95);
}
</style>
