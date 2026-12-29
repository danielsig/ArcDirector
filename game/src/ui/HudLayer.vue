<script setup lang="ts">
import { inject, useTemplateRef, type ComponentPublicInstance } from 'vue';
import { compact } from 'arc-director/utils';
import { MINIMAP_SIZE, type HudModel } from './hud-model';
import { sessionKey } from './session-key';
import HudSkyDial from './HudSkyDial.vue';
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
import HudMic from './HudMic.vue';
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
import HudCornerStats from './HudCornerStats.vue';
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
const session = inject(sessionKey);
/** The day's dial stands left of the minimap, its middle level with the minimap's. */
const DIAL_GAP = 26;
/** The hotbar keeps clear of the minimap and the day's dial at the foot: their reach from the right edge, its own 16px from the left, and a gap. */
const clearRight = (day:boolean):string => `calc(${16 + MINIMAP_SIZE + 16 + 8}px${day ? ` + ${DIAL_GAP}px + var(--dial-width)` : ''})`;

/** The HUD's own parts at the edges of the screen, which the game's screen panels keep clear of. */
const furnitureParts = ['hearts', 'counts', 'goals', 'inventory', 'touch', 'say', 'agent', 'aiLog', 'minimap', 'dial', 'quick', 'menu', 'keyHints'].map((name) => useTemplateRef<ComponentPublicInstance>(name));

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
		<HudInventory v-if="!hud.agent || live.player !== 'camera'" ref="inventory" :hud="hud" :style="{ '--clear-right': clearRight(!!hud.day) }" />
		<HudTouch v-if="hud.touch && live.player !== 'camera' && !hud.menuOpen" ref="touch" :hud="hud" />
		<HudMessage :hud="hud" />
		<!-- With the pointer locked, what the middle of the screen aims at; it fills when something is aimed at. -->
		<div v-if="hud.pointerLocked && hud.isOverShoulder && live.player !== 'camera' && !hud.menuOpen" class="aim-dot" :class="{ aimed: hud.cursorName }" />
		<HudModelName :hud="hud" />
		<!-- Before the invitation and the talk, whose buttons Tab reaches from its field. -->
		<HudSay ref="say" :hud="hud" />
		<HudMic :hud="hud" />
		<HudInvitation v-if="hud.sayOpen && hud.starters.length > 0 && !hud.menuOpen" :hud="hud" />
		<HudScreen v-if="!hud.menuOpen" :hud="hud" :furniture="furniture" />
		<HudInspect :hud="hud" />
		<HudAgent v-if="hud.agent && !hud.menuOpen" ref="agent" :hud="hud" />
		<HudChat v-else-if="!hud.agent" :hud="hud" />
		<HudAiLog ref="aiLog" :hud="hud" />
		<HudMinimap ref="minimap" :hud="hud" />
		<div v-if="hud.day" class="day-dial" :style="{ right: `${16 + MINIMAP_SIZE + DIAL_GAP}px`, bottom: `${16 + MINIMAP_SIZE / 2}px` }">
			<HudSkyDial
				ref="dial"
				:hour="hud.day.hour"
				:isRunning="hud.day.isRunning"
				:readonly="!hud.canSetHour"
				@set="(hour) => session?.setHour(hour)"
				@toggle="session?.toggleDay()"
			/>
		</div>
		<HudStage :hud="hud" />
		<HudGuide :hud="hud" :sceneID="sceneID" />
		<HudBoard :hud="hud" />
		<HudControls :hud="hud" />
		<HudQuick ref="quick" :hud="hud" @scenes="emit('scenes')" />
		<HudMenu ref="menu" :hud="hud" @scenes="emit('scenes')" />
		<HudToast :hud="hud" />
		<HudStats :hud="hud" />
		<HudCornerStats :hud="hud" />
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

/* The buttons along the top, smaller and closer, so the back and restart buttons stay clear of the row at the right. */
@media (max-width: 460px) {
	.hud-layer {
		--btn: 44px;
		--menu-btn: 88px;
		--btn-gap: 6px;
	}
}

/* Placed beside the minimap (which stands 16px in from the corner); its middle on the minimap's. */
.day-dial {
	position: absolute;
	transform: translateY(50%);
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
