<script setup lang="ts">
import { DEMO_LANGUAGES } from '../director/speech-voices';
import { usePref } from './use-prefs';

/** The language characters speak and the player is heard in. */
const language = usePref('language');
</script>

<template>
	<select
		v-model="language"
		aria-label="Language"
		title="The language characters speak and your microphone is heard in. Multilingual: each answers in the language spoken to them"
	>
		<option v-for="name in DEMO_LANGUAGES" :key="name" :value="name">{{ name }}</option>
	</select>
</template>
