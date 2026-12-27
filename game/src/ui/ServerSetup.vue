<script setup lang="ts">
import { computed, watch } from 'vue';
import { modelIDsMatch } from 'arc-director';
import { LM_STUDIO_MODEL, askServer, llamaServer, lmStudio, type ServerKind } from '../director/inference';

/**
 * How to set up a model server for the minds: LM Studio's steps with pictures of where to click, or the Llama app's.
 * Each step ticks itself once the server shows it done. It asks the server as it opens.
 */
const props = defineProps<{
	route:ServerKind;
}>();

const hasModel = computed(() => lmStudio.models.some((m) => modelIDsMatch(m.id, LM_STUDIO_MODEL.id)));

function check():void {
	void askServer(props.route);
}

watch(() => props.route, check, { immediate: true });
</script>

<template>
	<div class="steps">
		<template v-if="route === 'lmstudio'">
			<ol>
				<li :class="{ done: lmStudio.answering }">
					<b>Download LM Studio</b>
					<span>From <a href="https://lmstudio.ai/download" target="_blank" rel="noopener">lmstudio.ai/download</a>, then install and open it.</span>
				</li>
				<li :class="{ done: hasModel }">
					<b>Download {{ LM_STUDIO_MODEL.label }}</b>
					<span>
						In <i>Model Search</i>, pick <a :href="`https://lmstudio.ai/models/${LM_STUDIO_MODEL.id}`" target="_blank" rel="noopener">{{ LM_STUDIO_MODEL.label }}</a>
						and press <i>Download</i>, or run <code>lms get {{ LM_STUDIO_MODEL.id }}</code>.
					</span>
					<div class="shots">
						<a v-for="shot in ['model-search', 'download']" :key="shot" :href="`/lmstudio/${shot}.webp`" target="_blank" :class="shot">
							<img :src="`/lmstudio/${shot}.webp`" alt="">
						</a>
					</div>
				</li>
				<li :class="{ done: lmStudio.answering }">
					<b>Start the server with CORS on</b>
					<span>
						In <i>Model Server</i>, switch <i>Status</i> to Running, then open <i>Server Settings</i> and turn on
						<i>Enable CORS</i>, or run <code>lms server start --cors</code>.
					</span>
					<div class="shots">
						<a href="/lmstudio/server.webp" target="_blank"><img src="/lmstudio/server.webp" alt=""></a>
					</div>
				</li>
				<li>
					<b>Keep their reasoning short <span class="optional">(optional)</span></b>
					<span>
						NPCs that think long act late. Open the model's settings in LM Studio's <i>Library</i>, then under <i>Inference</i>
						tick <i>Reasoning Budget</i> and set it to 512.
					</span>
					<div class="shots narrow">
						<a href="/lmstudio/budget.webp" target="_blank"><img src="/lmstudio/budget.webp" alt=""></a>
					</div>
				</li>
			</ol>
			<p class="check" aria-live="polite">
				<template v-if="lmStudio.listing">Looking for LM Studio…</template>
				<template v-else-if="lmStudio.answering">LM Studio is answering with {{ lmStudio.models.length }} model{{ lmStudio.models.length === 1 ? '' : 's' }}.</template>
				<template v-else>LM Studio isn't answering on port 1234 yet.</template>
				<button type="button" class="link" :disabled="lmStudio.listing" @click="check">Check again</button>
			</p>
		</template>

		<template v-else>
			<ol>
				<li :class="{ done: llamaServer.answering }">
					<b>Get the Llama app</b>
					<span>
						From <a href="https://llama.app/" target="_blank" rel="noopener">llama.app</a> download the app, install it, and open it.
					</span>
				</li>
			</ol>
			<p class="check" aria-live="polite">
				<template v-if="llamaServer.listing">Looking for the Llama app…</template>
				<template v-else-if="llamaServer.answering">The Llama app is answering with {{ llamaServer.models.length }} model{{ llamaServer.models.length === 1 ? '' : 's' }}.</template>
				<template v-else>The Llama app isn't answering on port 9931 yet.</template>
				<button type="button" class="link" :disabled="llamaServer.listing" @click="check">Check again</button>
			</p>
		</template>
	</div>
</template>

<style scoped>
.steps {
	font-family: var(--font);
	color: var(--ink);
	text-align: left;
}

button {
	font: inherit;
	color: inherit;
	cursor: pointer;
}

button:disabled {
	opacity: 0.5;
	cursor: default;
}

button:focus-visible,
a:focus-visible {
	outline: var(--line-thin) solid var(--gold-deep);
	outline-offset: 2px;
}

.steps ol {
	margin: 0;
	padding: 0;
	list-style: none;
	counter-reset: step;
	display: flex;
	flex-direction: column;
	gap: 14px;
}

/* A gold number, or a tick once the server shows the step is done. */
.steps li {
	counter-increment: step;
	position: relative;
	display: flex;
	flex-direction: column;
	gap: 2px;
	padding-left: 46px;
	font-size: 15px;
	line-height: 1.35;
}

.steps li::before {
	content: counter(step);
	position: absolute;
	left: 0;
	top: 0;
	width: 32px;
	height: 32px;
	display: grid;
	place-items: center;
	font-weight: 700;
	background: var(--gold);
	border: var(--line-thin) solid var(--ink);
	border-radius: 50%;
}

.steps li.done::before {
	content: "✓";
}

.steps li b {
	font-size: 17px;
}

.steps a {
	color: var(--gold-deep);
	font-weight: 700;
}

/* Where to click in LM Studio, ringed and numbered; side by side at one height. Each opens full size. */
.shots {
	display: flex;
	gap: 8px;
	margin-top: 6px;
}

.shots a {
	flex: 1 1 0;
	min-width: 0;
	border: var(--line-thin) solid var(--ink);
	border-radius: var(--radius-small);
	overflow: hidden;
	box-shadow: var(--shadow);
}

/* Grown by aspect ratio, so the two share a height. */
.shots .model-search {
	flex-grow: 1.29;
}

.shots .download {
	flex-grow: 3.49;
}

/* A tall, narrow picture stays small; it opens full size. */
.shots.narrow a {
	flex: 0 0 150px;
}

.optional {
	font-size: 14px;
	font-weight: 400;
	opacity: 0.7;
}

.shots img {
	display: block;
	width: 100%;
}

code {
	font-family: var(--font-mono);
	font-size: 0.9em;
	padding: 0 4px;
	background: var(--parchment-deep);
	border-radius: 4px;
}

.check {
	margin: 16px 0 0;
	font-size: 14px;
	display: flex;
	flex-wrap: wrap;
	align-items: baseline;
	gap: 4px 10px;
}

.link {
	padding: 0;
	background: none;
	border: 0;
	font-weight: 700;
	text-decoration: underline;
}
</style>
