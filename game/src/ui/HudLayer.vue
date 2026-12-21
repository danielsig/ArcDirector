<script setup lang="ts">
import { useTemplateRef, type ComponentPublicInstance } from 'vue';
import { compact } from 'arc-director/utils';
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
import HudScreen from './HudScreen.vue';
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

/** The HUD's own parts at the edges of the screen, which the game's screen panels keep clear of. */
const furnitureParts = ['hearts', 'counts', 'goals', 'inventory', 'touch', 'say', 'agent', 'aiLog', 'minimap', 'quick', 'menu', 'keyHints'].map((name) => useTemplateRef<ComponentPublicInstance>(name));

/** The furniture's elements as they stand now. */
function furniture():Element[] {
	return compact(furnitureParts.map((part) => part.value?.$el)).filter((el):el is Element => el instanceof Element);
}
</script>

<template>
	<div class="hud-layer">
		<HudSpeech :hud="hud" />
		<HudSlates :hud="hud" />
		<HudHearts v-if="live.player === 'participant'" ref="hearts" :hud="hud" />
		<HudGoals ref="goals" :hud="hud" />
		<HudCounts v-if="live.player === 'participant'" ref="counts" :hud="hud" />
		<HudInventory v-if="!hud.agent || live.player !== 'camera'" ref="inventory" :hud="hud" />
		<HudTouch v-if="hud.touch && live.player !== 'camera' && !hud.menuOpen" ref="touch" :hud="hud" />
		<HudMessage :hud="hud" />
		<!-- With the pointer locked, what the middle of the screen aims at; it fills when something is aimed at. -->
		<div v-if="hud.pointerLocked && hud.isOverShoulder && live.player !== 'camera' && !hud.menuOpen" class="aim-dot" :class="{ aimed: hud.cursorName }" />
		<HudModelName :hud="hud" />
		<!-- Before the invitation and the talk, whose buttons Tab reaches from its field. -->
		<HudSay ref="say" :hud="hud" />
		<HudInvitation v-if="hud.sayOpen && hud.starters.length > 0 && !hud.menuOpen" :hud="hud" />
		<HudScreen v-if="!hud.menuOpen" :hud="hud" :furniture="furniture" />
		<HudInspect :hud="hud" />
		<HudAgent v-if="hud.agent && !hud.menuOpen" ref="agent" :hud="hud" />
		<HudChat v-else-if="!hud.agent" :hud="hud" />
		<HudAiLog ref="aiLog" :hud="hud" />
		<HudMinimap ref="minimap" :hud="hud" />
		<HudStage :hud="hud" />
		<HudGuide :hud="hud" :sceneID="sceneID" />
		<HudBoard :hud="hud" />
		<HudControls :hud="hud" />
		<HudQuick ref="quick" :hud="hud" @scenes="emit('scenes')" />
		<HudMenu ref="menu" :hud="hud" @scenes="emit('scenes')" />
		<HudToast :hud="hud" />
		<HudStats :hud="hud" />
		<HudFPS :hud="hud" />
		<HudKeyHints ref="keyHints" :hud="hud" />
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
