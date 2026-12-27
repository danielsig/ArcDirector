<script setup lang="ts">
import { computed, onMounted, reactive } from 'vue';
import { addCustomServer, askServer, customServers, inferenceSetup, llamaServer, lmStudio, removeCustomServer, type ModelServer, type ServerKind } from '../director/inference';
import { LLAMA_ROOT, LM_STUDIO_ROOT } from '../director/server-roots';
import { SERVER_PROTOCOLS, isCustomServerID, type ServerProtocol } from '../prefs';
import LlamaAppIcon from './LlamaAppIcon.vue';

/**
 * The model picker's servers page: each server the jobs may run on, where it answers, whether it does, and its steps;
 * then the servers the player added, each its own row, and a form to add one.
 */
const emit = defineEmits<{
	/** The steps to set up a model server, asked for. */
	setup: [kind:ServerKind];
}>();

function status(server:ModelServer):string {
	if (server.listing) {
		return 'Asking…';
	}
	if (!server.listed) {
		return 'Not asked yet';
	}
	if (!server.answering) {
		return server.refusesPage ? 'There, but it refuses this page: turn on its CORS' : 'Not answering';
	}
	return `Answering with ${server.models.length} model${server.models.length === 1 ? '' : 's'}`;
}

/** Each protocol a server may speak, as the form names it, and the port it usually answers on. */
const PROTOCOLS:{ readonly [protocol in ServerProtocol]:{ label:string; port:number } } = {
	openai: { label: 'OpenAI-compatible', port: 8080 },
	lmstudio: { label: 'LM Studio', port: 1234 },
	ollama: { label: 'Ollama', port: 11434 },
};

const servers = computed(() => [lmStudio, llamaServer, ...customServers()]);

/** The server the player added as `server`, if it is one. */
function addedAs(server:ModelServer):{ url:string; protocol:ServerProtocol } | undefined {
	return inferenceSetup.customServers.find((s) => s.id === server.kind);
}

function addressOf(server:ModelServer):string {
	return addedAs(server)?.url ?? (server.kind === 'lmstudio' ? LM_STUDIO_ROOT : LLAMA_ROOT);
}

/** The form adding a server, open or not. */
const form = reactive({ open: false, name: '', address: '', port: '', protocol: 'openai' as ServerProtocol, error: '' });

/** A port as the address names it, after its host (`192.168.1.5:8080`, `http://[::1]:8080/v1`). */
const NAMED_PORT = /^(?:\w+:\/\/)?(?:\[[^\]]*\]|[^/:]*):\d+/;

/** The server at `address` (with or without its scheme or port) as a URL, on `port` when the address names none; undefined when it does not read as one. */
function serverURL(address:string, port:string):string | undefined {
	const text = /^\w+:\/\//.test(address) ? address : `http://${address}`;
	if (!/^\d+$/.test(port) || !URL.canParse(text)) {
		return undefined;
	}
	const url = new URL(text);
	if (!NAMED_PORT.test(address)) {
		url.port = port;
	}
	return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

function add():void {
	const address = form.address.trim();
	if (!address) {
		return;
	}
	const url = serverURL(address, form.port.trim() || String(PROTOCOLS[form.protocol].port));
	if (!url) {
		form.error = 'That is not an address and port a server answers on';
		return;
	}
	addCustomServer({ name: form.name.trim(), protocol: form.protocol, url });
	Object.assign(form, { open: false, name: '', address: '', port: '', error: '' });
}

onMounted(() => {
	customServers().forEach((server) => void askServer(server.kind));
});
</script>

<template>
	<div class="server-list">
		<section v-for="server in servers" :key="server.kind" class="server">
			<img v-if="server.kind === 'lmstudio' || addedAs(server)?.protocol === 'lmstudio'" src="/lmstudio/logo.png" alt="">
			<LlamaAppIcon v-else-if="server.kind === 'llama'" class="llama" />
			<svg v-else viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4h14v6H5zM5 14h14v6H5zM8 7h.01M8 17h.01" /></svg>
			<span class="text">
				<b>{{ server.name }}<small v-if="addedAs(server)"> · {{ PROTOCOLS[addedAs(server)!.protocol].label }}</small></b>
				<code>{{ addressOf(server) }}</code>
				<span class="status" :class="{ lit: server.answering }" aria-live="polite"><i />{{ status(server) }}</span>
			</span>
			<span class="actions">
				<button type="button" class="act" :disabled="server.listing" @click="askServer(server.kind)">Check again</button>
				<button v-if="isCustomServerID(server.kind)" type="button" class="act" @click="removeCustomServer(server.kind)">Remove</button>
				<button v-else type="button" class="act primary" @click="emit('setup', server.kind)">Set it up ›</button>
			</span>
		</section>
		<form v-if="form.open" class="server add-form" @submit.prevent="add">
			<label><span>Name</span><input v-model="form.name" type="text" placeholder="Optional" spellcheck="false"></label>
			<label class="wide"><span>Address</span><input v-model="form.address" type="text" placeholder="192.168.1.20" spellcheck="false" required></label>
			<label class="port"><span>Port</span><input v-model="form.port" type="text" inputmode="numeric" :placeholder="String(PROTOCOLS[form.protocol].port)"></label>
			<label><span>Kind</span>
				<select v-model="form.protocol">
					<option v-for="p in SERVER_PROTOCOLS" :key="p" :value="p">{{ PROTOCOLS[p].label }}</option>
				</select>
			</label>
			<p v-if="form.error" class="form-error" role="alert">{{ form.error }}</p>
			<span class="actions">
				<button type="button" class="act" @click="Object.assign(form, { open: false, error: '' })">Cancel</button>
				<button type="submit" class="act primary">Add</button>
			</span>
		</form>
		<button v-else type="button" class="add" @click="form.open = true">
			<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="14" height="6" rx="1.5" /><rect x="3" y="13" width="9" height="6" rx="1.5" /><path d="M6.5 7h.01M6.5 16h.01M18 13v8M14 17h8" /></svg>
			Add a server
		</button>
	</div>
</template>

<style scoped>
.server-list {
	display: flex;
	flex-direction: column;
	gap: 10px;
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

button:focus-visible {
	outline: var(--line-thin) solid var(--gold-deep);
	outline-offset: 2px;
}

/* A server: its mark, name, address and light, and what can be done about it. */
.server {
	display: flex;
	align-items: center;
	gap: 14px;
	padding: 12px 16px;
	border: var(--line-thin) solid var(--ink-soft);
	border-radius: var(--radius);
}

.server > img,
.server > svg {
	flex: 0 0 auto;
	width: 44px;
	height: 44px;
	border-radius: 11px;
}

.server > svg {
	padding: 8px;
	fill: none;
	stroke: var(--ink);
	stroke-width: 1.8;
	background: color-mix(in srgb, var(--gold) 40%, var(--parchment));
}

.server > svg.llama {
	stroke: #f4ead2;
	stroke-width: 1.6;
	stroke-linecap: round;
	stroke-linejoin: round;
	background: #24201c;
}

.text {
	flex: 1 1 auto;
	min-width: 0;
	display: flex;
	flex-direction: column;
	align-items: flex-start;
	gap: 3px;
}

.text b {
	font-size: 17px;
}

code {
	font-family: var(--font-mono);
	font-size: 13px;
	padding: 0 5px;
	background: var(--parchment-deep);
	border-radius: 4px;
}

/* Answering: a green light; not: a hollow one. */
.status {
	display: flex;
	align-items: center;
	gap: 6px;
	font-size: 13px;
	opacity: 0.85;
}

.status i {
	width: 9px;
	height: 9px;
	border: 1.5px solid var(--ink);
	border-radius: 50%;
	opacity: 0.6;
}

.status.lit i {
	background: #5fd35a;
	border-color: #5fd35a;
	opacity: 1;
}

.text small {
	font-size: 13px;
	font-weight: 400;
	opacity: 0.75;
}

/* Adding a server: its fields in a row, wrapping where room is short. */
.add-form {
	flex-wrap: wrap;
	align-items: flex-end;
}

.add-form label {
	flex: 1 1 120px;
	display: flex;
	flex-direction: column;
	gap: 3px;
	font-size: 13px;
	font-weight: 700;
}

.add-form label.wide {
	flex-basis: 180px;
}

.add-form label.port {
	flex: 0 1 90px;
}

.add-form .form-error {
	flex: 1 1 100%;
	margin: 0;
	font-size: 14px;
	color: var(--health);
}

.add-form input,
.add-form select {
	padding: 4px 8px;
	font: inherit;
	font-weight: 400;
	font-size: 14px;
	color: var(--ink);
	background: var(--parchment);
	border: var(--line-thin) solid var(--ink-soft);
	border-radius: var(--radius-small);
}

.add {
	align-self: stretch;
	display: flex;
	align-items: center;
	justify-content: center;
	gap: 10px;
	padding: 12px 16px;
	font-size: 16px;
	font-weight: 700;
	color: var(--ink);
	background: none;
	border: var(--line-thin) dashed var(--ink-soft);
	border-radius: var(--radius);
	transition: background var(--quick) var(--ease-out), border-color var(--quick) var(--ease-out);
}

.add svg {
	width: 26px;
	height: 26px;
	fill: none;
	stroke: currentColor;
	stroke-width: 1.8;
	stroke-linecap: round;
	stroke-linejoin: round;
}

.add:hover {
	background: var(--parchment-deep);
	border-color: var(--ink);
}

.add:focus-visible {
	outline: var(--line-thin) solid var(--gold-deep);
	outline-offset: 2px;
}

.actions {
	flex: 0 0 auto;
	display: flex;
	gap: 8px;
}

.act {
	padding: 5px 14px;
	font-size: 14px;
	font-weight: 700;
	background: var(--parchment);
	border: var(--line-thin) solid var(--ink);
	border-radius: var(--radius-small);
}

.act:hover:not(:disabled) {
	background: var(--parchment-deep);
}

.act.primary {
	background: var(--gold);
}

@container card (max-width: 700px) {
	.server {
		flex-wrap: wrap;
	}
}
</style>
