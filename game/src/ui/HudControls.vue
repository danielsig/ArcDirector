<script setup lang="ts">
import { inject } from 'vue';
import type { JsonValue } from 'arc-director';
import { spaced } from '../spaced';
import type { HudModel } from './hud-model';
import { sessionKey } from './session-key';
import HudDialog from './HudDialog.vue';
import HudPanel from './HudPanel.vue';

const props = defineProps<{
	hud:HudModel;
}>();

const session = inject(sessionKey);

function operate(control:string, to?:JsonValue):void {
	const panel = props.hud.controls;
	if (panel) {
		session?.value?.operate(panel.thing, control, to);
	}
}
</script>

<template>
	<HudDialog :open="!!hud.controls" :title="spaced(hud.controls?.thing ?? '')" :width="440" @close="hud.controls = null">
		<!-- Keyed by the thing, so a slider dragged on one thing's panel is not carried to the next. -->
		<HudPanel :key="hud.controls?.thing" :rows="hud.controls?.rows ?? []" @operate="operate" />
	</HudDialog>
</template>
