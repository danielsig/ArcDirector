import { computed, reactive, ref } from 'vue';
import { trainedOnArcDirector } from 'arc-director';
import { sumBy } from 'arc-director/utils';
import type { BenchKind } from '../director/bench';
import {
	BROWSER_MODELS,
	JOB_PREFS,
	LLAMA_THINKING,
	MODEL_JOBS,
	MODEL_SERVERS,
	SKALDIC_LAYA,
	SPEECH_JOBS,
	askServer,
	downloadsOf,
	cancelDownload,
	customServers,
	decisionModelOf,
	inferenceSetup,
	isJobReady,
	jobState,
	llamaModelOf,
	llamaOffer,
	llamaServer,
	lmStudio,
	canDo,
	modelName,
	picksAnew,
	quantOf,
	prepareModels,
	speechModelOf,
	speechSourceOf,
	switchModel,
	type JobState,
	type LlamaModel,
	type ModelChoice,
	type ModelJob,
	type ModelServer,
	type ServerKind,
	type SpeechJob,
} from '../director/inference';
import { quickBench } from '../director/quick-bench';
import { LOAD_PREFS, isCustomServerID, prefs, setPrefs, type InferenceKind } from '../prefs';
import type { HudModelOption, SettingsDraft } from './hud-model';

/** What the picker's button does once every model is ready: start the game, or apply to the scene running. */
export type PickerAction = 'start' | 'apply';

/** What the picker's button came to: every pick ready and applied, or not; or a server to set up first. */
export interface Applied {
	isDone:boolean;
	/** NPCs are to think on this server, and it does not answer: nothing was done. */
	setup?:ServerKind;
}

/** Where quick decisions are made: on the server the minds think on, in this browser, on Jev's servers, or nowhere. */
export type DecideSource = 'server' | 'browser' | 'jev' | 'off';

/** Each job as the picker names it. */
export const JOB_NAMES:{ readonly [job in ModelJob]:string } = { thinks: 'Thinking', decides: 'Deciding', hears: 'Hearing', speaks: 'Speaking' };

/** A row of a job's list: a model, or another choice (its server's pick, the main model). */
export interface PickRow {
	key:string;
	label:string;
	/** Who made it, or what it is, small under its name. */
	by?:string;
	eyebrow?:string;
	/** How it stands, or what it costs. */
	note?:string;
	on:boolean;
	/** Listed whatever the filter says. */
	pinned?:boolean;
	recommended?:boolean;
	skaldic?:boolean;
	laya?:boolean;
	/** Loaded on its server, or running in the browser. */
	loaded?:boolean;
	/** On how many linked devices. */
	devices?:number;
	/** The quick bench that ranks it. */
	rank?:BenchKind;
	/** The server's model behind it, as the server lists it. */
	option?:HudModelOption;
	/** The browser model behind it, for its Cancel and delete. */
	file?:{ model:string; gb:number };
	disabled?:boolean;
	pick:()=>void;
}

/** How browser model `model` stands, as a row says it beside its stored mark. */
function fileNote(model:string, gb:number):string {
	const state = inferenceSetup.models[model];
	if (state.progress !== null) {
		return state.cached || state.progress >= 1 ? 'Loading' : `Downloading ${Math.round(state.progress * 100)}%`;
	}
	if (state.error) {
		return state.error.split(/(?<=\.)\s/)[0];
	}
	if (state.queued) {
		return 'Waiting its turn';
	}
	if (inferenceSetup.unsupported && !llamaModelOf(model)) {
		return inferenceSetup.unsupported.split('\n')[0];
	}
	return state.cached ? `Downloaded · ${gb} GB` : `${gb} GB to download`;
}

/** Whether `row`'s browser model is downloaded and idle, or still to download, for the mark beside its note. */
export function storedMark(row:PickRow):'stored' | 'missing' | undefined {
	const state = row.file && inferenceSetup.models[row.file.model];
	if (!state || state.progress !== null || state.error || state.queued || inferenceSetup.unsupported) {
		return undefined;
	}
	return state.cached ? 'stored' : 'missing';
}

/** What a job's tab says of its model. */
export function statusText(state:JobState):string {
	switch (state.status) {
		case 'off': return state.note || 'Off';
		case 'missing': return state.downloadGB ? `Download ${state.downloadGB} GB` : state.note;
		case 'queued': return 'Waiting its turn';
		case 'downloading': return `Downloading ${Math.round(state.progress * 100)}%`;
		case 'loading': return 'Loading';
		case 'ready': return 'Ready';
		case 'loaded': return 'Loaded';
		case 'failed': return state.note || 'Failed';
	}
}

/** `models` with `picked` first when its server does not list it: it is still what was picked. */
function withPicked(models:HudModelOption[], picked:string):HudModelOption[] {
	return picked && !models.some((m) => m.id === picked) ? [{ id: picked, loaded: false, decision: false, devices: 1 }, ...models] : models;
}

/** `models` with those a quick bench ranked first, best first; the rest after, as they were. */
function ranked(kind:BenchKind, models:HudModelOption[]):HudModelOption[] {
	const scores = quickBench.scores[kind];
	const benched = models.filter((m) => scores[m.id]).sort((a, b) => scores[b.id].score - scores[a.id].score);
	return [...benched, ...models.filter((m) => !scores[m.id])];
}

/**
 * The model picker's picks, shared by the init screen's simple choice and the card of jobs: which model does each job
 * and where (a draft of the menu's), the settings changed and not applied, every job's list, and the button under them.
 * A model picked in the card is the menu's at once and gets ready ({@link switchModel}); the simple choice and every
 * setting wait for the button, which readies what is missing and applies the rest.
 */
export function useModelPicks(action:PickerAction, active:()=>string) {
	const initial = prefs();
	/** What is picked: a browser model is offered as this device's best when none was picked before. */
	const draft = reactive<ModelChoice>({
		inference: initial.inference,
		browserModel: initial.browserModel || inferenceSetup.recommended || '',
		model: initial.model,
		systemOne: initial.systemOne,
		decisionModel: initial.decisionModel,
		hears: initial.hears,
		speaks: initial.speaks,
		hearsModel: initial.hearsModel,
		speaksModel: initial.speaksModel,
	});
	/** Settings changed and not applied yet. */
	const settings = ref<SettingsDraft>({});

	const states = computed(() => Object.fromEntries(MODEL_JOBS.map((job) => [job, jobState(draft, job)])) as { [job in ModelJob]:JobState });
	const readyCount = computed(() => MODEL_JOBS.filter((job) => isJobReady(states.value[job])).length);
	const toDownloadGB = computed(() => sumBy(MODEL_JOBS, (job) => states.value[job].downloadGB));

	/** How far the models still to ready have come, together, by what each has to download. */
	const overall = computed(() => {
		// A model to download weighs what it downloads; one only to load, a little.
		const parts = MODEL_JOBS.map((job) => states.value[job]).filter((state) => state.status !== 'off').map((state) => ({
			done: isJobReady(state) ? 1 : state.status === 'loading' ? 0.95 : state.progress,
			weight: Math.max(state.downloadGB, 0.05),
		}));
		const total = sumBy(parts, (part) => part.weight);
		return total > 0 ? sumBy(parts, (part) => part.done * part.weight) / total : 1;
	});

	/** The browser model recommended to think with: the biggest that fits this device, else the smallest. */
	const browserPick = computed(() => BROWSER_MODELS.find((m) => m.model === inferenceSetup.recommended) ?? BROWSER_MODELS[0]);

	/** The model each job is recommended, where one is: the browser model that fits this device or the Llama app's, Skaldic Laya beside any other, the speech models. */
	function recommendedFor(job:ModelJob):string | undefined {
		if (job === 'thinks') {
			return draft.inference === 'browser' ? inferenceSetup.recommended ?? undefined : draft.inference === 'llama' ? LLAMA_THINKING.model : undefined;
		}
		if (job === 'decides') {
			return draft.inference === 'llama' ? undefined : (lmStudioLaya() ?? (inferenceSetup.unsupported ? undefined : SKALDIC_LAYA.model));
		}
		const source = speechSourceOf(draft, job);
		if (isCustomServerID(source)) {
			return undefined;
		}
		const row = SPEECH_JOBS[job];
		return source === 'llama' ? row.serverModel : row.browser.model;
	}

	/** The model `job` holds now in the draft, as {@link recommendedFor} names it. */
	function heldFor(job:ModelJob):string {
		if (job === 'thinks') {
			return draft.inference === 'browser' ? draft.browserModel : draft.model;
		}
		if (job === 'decides') {
			return draft.systemOne === 'local' ? decisionModelOf(draft) : draft.systemOne;
		}
		return speechSourceOf(draft, job) === 'browser' ? SPEECH_JOBS[job].browser.model : speechModelOf(draft, job);
	}

	const holdsRecommended = computed(() => MODEL_JOBS.every((job) => recommendedFor(job) === undefined || heldFor(job) === recommendedFor(job)));

	/** The button readying the picks, until it is done. */
	const preparing = ref(false);
	/** Readying: the button's own work, or a model picked anew getting ready. */
	const isBusy = computed(() => preparing.value || inferenceSetup.switching.length > 0);
	const buttonLabel = computed(() => {
		if (isBusy.value) {
			return 'Getting ready…';
		}
		const verb = action === 'start' ? 'start' : 'apply';
		if (toDownloadGB.value === 0) {
			return `${action === 'start' ? 'Start' : 'Apply'} ▶`;
		}
		return `Download ${holdsRecommended.value ? 'recommended ' : ''}and ${verb} ▶`;
	});

	/** The server NPCs think on in the draft; none in the browser. */
	const thinkServer = computed(() => (draft.inference === 'browser' ? undefined : MODEL_SERVERS[draft.inference]));

	/** Why the button cannot go on yet: a job with no model, or one that failed. A server not answering opens its steps instead. */
	const blocker = computed(() => {
		// A job on another's model (Deciding on the thinking model) is never stuck itself: it gets ready with that one.
		const stuck = MODEL_JOBS.find((job) => !states.value[job].with && (states.value[job].status === 'failed' || (states.value[job].status === 'missing' && states.value[job].downloadGB === 0)));
		return stuck && `${JOB_NAMES[stuck]}: ${states.value[stuck].note || 'not ready'}`;
	});
	const isBlocked = computed(() => !!blocker.value && !(thinkServer.value && !thinkServer.value.answering));

	/** The servers offered to think on: LM Studio always, the Llama app while it answers or is picked, and each the player added. */
	const servers = computed(():ModelServer[] => [lmStudio, ...MODEL_SERVERS.llama.answering || draft.inference === 'llama' ? [MODEL_SERVERS.llama] : [], ...customServers()]);

	/**
	 * Every job on route `kind`, as recommended for it, applied by the button: LM Studio thinks, with quick decisions
	 * by its own Skaldic Laya where it has one, else in this browser, and voices in this browser; the Llama app runs them
	 * all, its thinking model making the quick decisions; this browser runs them all. Where this browser runs no models,
	 * its jobs are left out.
	 */
	function choose(kind:InferenceKind):void {
		if (kind !== 'browser') {
			void askServer(kind).then(() => kind === 'lmstudio' && decideOnLMStudio());
		}
		const inBrowser = inferenceSetup.unsupported ? 'off' : 'browser';
		Object.assign(draft, {
			inference: kind,
			model: kind === 'llama' ? LLAMA_THINKING.model : '',
			browserModel: kind === 'browser' ? browserPick.value.model : draft.browserModel,
			systemOne: 'local',
			decisionModel: kind === 'llama' || inferenceSetup.unsupported ? '' : SKALDIC_LAYA.model,
			hears: kind === 'llama' ? 'llama' : inBrowser,
			speaks: kind === 'llama' ? 'llama' : inBrowser,
			hearsModel: '',
			speaksModel: '',
		} satisfies ModelChoice);
	}

	/** LM Studio's own Skaldic Laya, while NPCs think there and it has one. */
	function lmStudioLaya():string | undefined {
		return draft.inference === 'lmstudio' ? lmStudio.models.find((m) => SKALDIC_LAYA.match.test(m.id))?.id : undefined;
	}

	/** Quick decisions by LM Studio's own Skaldic Laya, where it has one, rather than this browser's copy. */
	function decideOnLMStudio():void {
		const own = lmStudioLaya();
		if (own && (draft.decisionModel === SKALDIC_LAYA.model || !draft.decisionModel)) {
			draft.decisionModel = own;
		}
	}

	/** Thinks on `kind`, keeping the browser model, and a decision model only where it still runs. */
	function thinkOn(kind:InferenceKind):void {
		if (kind !== draft.inference && kind !== 'browser') {
			draft.model = '';
			void askServer(kind);
		}
		if (kind !== draft.inference && draft.decisionModel !== SKALDIC_LAYA.model) {
			draft.decisionModel = '';
		}
		draft.inference = kind;
	}

	/**
	 * Picks in the card: `patch` to the draft, and each job it picks a model anew for is the menu's at once, getting ready.
	 * Thinking on a server that does not answer waits for the button, which shows how to set it up.
	 */
	function pick(patch:Partial<ModelChoice>):void {
		Object.assign(draft, patch);
		const isServerDown = !!thinkServer.value && !thinkServer.value.answering;
		const touched = MODEL_JOBS.filter((job) => JOB_PREFS[job].some((key) => key in patch) && picksAnew(draft, job));
		for (const job of touched.filter((j) => !(isServerDown && (j === 'thinks' || j === 'decides')))) {
			void switchModel({ ...draft }, job);
		}
	}

	/** In the card: thinks on `kind` at once, and decides on what still runs beside it. */
	function setThinkSource(kind:InferenceKind):void {
		thinkOn(kind);
		const changed = { inference: draft.inference, model: draft.model, browserModel: draft.browserModel, decisionModel: draft.decisionModel };
		if (kind === 'browser' || MODEL_SERVERS[kind].answering) {
			pick(changed);
			return;
		}
		// Asked first: a server that answers takes the job at once.
		void askServer(kind).then(() => {
			if (draft.inference === kind) {
				pick(changed);
			}
		});
	}

	function browserRow(model:string, label:string, gb:number, on:boolean, choose:()=>void, extra:Partial<PickRow> = {}):PickRow {
		return {
			key: model,
			label,
			note: fileNote(model, gb),
			on,
			skaldic: trainedOnArcDirector(model),
			eyebrow: trainedOnArcDirector(model) ? 'Trained for ArcDirector' : undefined,
			loaded: inferenceSetup.models[model].loaded,
			file: { model, gb },
			disabled: !!inferenceSetup.unsupported,
			pick: choose,
			...extra,
		};
	}

	/** A model the Llama app lacks, to download into it as it is picked and applied. */
	function offerRow(m:LlamaModel, on:boolean, choose:()=>void):PickRow {
		return browserRow(m.model, m.label, m.downloadGB, on, choose, { recommended: true, pinned: true, disabled: false });
	}

	function serverRow(m:HudModelOption, on:boolean, rank:BenchKind | undefined, choose:()=>void):PickRow {
		const slash = m.id.lastIndexOf('/');
		return {
			key: m.id,
			label: modelName(m.id),
			by: [slash < 0 ? '' : m.id.slice(0, slash), quantOf(m.id)].filter(Boolean).join(' · ') || undefined,
			eyebrow: m.decision ? 'Decision model' : undefined,
			on,
			skaldic: trainedOnArcDirector(m.id),
			laya: m.decision,
			loaded: m.loaded,
			devices: m.devices,
			rank,
			option: m,
			pick: choose,
		};
	}

	const thinkRows = computed(():PickRow[] => {
		const server = thinkServer.value;
		if (!server) {
			return BROWSER_MODELS.map((m) => browserRow(m.model, m.label, m.downloadGB, draft.browserModel === m.model, () => pick({ browserModel: m.model }), { recommended: inferenceSetup.recommended === m.model }));
		}
		const loaded = server.models.find((m) => m.loaded && !m.decision);
		const theirs:PickRow = {
			key: '',
			label: `${server.name}'s pick`,
			by: active() && !draft.model && server.kind === inferenceSetup.inference ? modelName(active()) : 'Whichever model it has loaded',
			on: !draft.model,
			pinned: true,
			option: server.models.find((m) => m.id === active()) ?? loaded,
			pick: () => pick({ model: '' }),
		};
		const rank = server === lmStudio ? 'arc' : undefined;
		const offer = server.kind === 'llama' ? llamaOffer(LLAMA_THINKING.model) : undefined;
		const offered = offer ? [offerRow(offer, draft.model === offer.model, () => pick({ model: offer.model }))] : [];
		const chat = withPicked(server.models.filter((m) => !m.decision && canDo(m, 'thinks')), offer?.model === draft.model ? '' : draft.model);
		return [theirs, ...offered, ...(rank ? ranked(rank, chat) : chat).map((m) => serverRow(m, draft.model === m.id, rank, () => pick({ model: m.id })))];
	});

	/** The decision model picked: empty for the main model; undefined for none, or a hosted one. */
	const decider = computed(() => (draft.systemOne === 'local' ? decisionModelOf(draft) : undefined));

	/** Where quick decisions are made in the draft: Skaldic Laya's download, or anything while the minds think in the browser, is this browser's. */
	const decideSource = computed(():DecideSource => {
		if (draft.systemOne !== 'local') {
			return draft.systemOne;
		}
		return decider.value === SKALDIC_LAYA.model || draft.inference === 'browser' ? 'browser' : 'server';
	});

	/** Makes quick decisions on `source`, with what is recommended there: LM Studio's own Skaldic Laya, or the main model; this browser's Skaldic Laya. */
	function setDecideSource(source:DecideSource):void {
		if (source === 'jev' || source === 'off') {
			pick({ systemOne: source });
			return;
		}
		pick({ systemOne: 'local', decisionModel: source === 'browser' ? SKALDIC_LAYA.model : lmStudioLaya() ?? '' });
	}

	const decideRows = computed(():PickRow[] => {
		const local = (decisionModel:string) => () => pick({ systemOne: 'local', decisionModel });
		const same:PickRow = { key: 'same', label: 'Same as thinking', on: decider.value === '' || (!!decider.value && decider.value === draft.model), pinned: true, pick: local('') };
		const server = thinkServer.value;
		if (decideSource.value === 'browser') {
			const laya = browserRow(SKALDIC_LAYA.model, SKALDIC_LAYA.label, SKALDIC_LAYA.sizeGB, decider.value === SKALDIC_LAYA.model, local(SKALDIC_LAYA.model), { laya: true, pinned: true, recommended: true });
			return server ? [laya] : [same, laya];
		}
		if (decideSource.value !== 'server' || !server) {
			return [];
		}
		const rank = server === lmStudio ? 'decision' : undefined;
		const listed = [...server.models.filter((m) => m.decision), ...server.models.filter((m) => !m.decision && m.id !== draft.model && canDo(m, 'decides'))];
		const picked = decider.value && decider.value !== SKALDIC_LAYA.model && decider.value !== draft.model ? decider.value : '';
		const models = withPicked(listed, picked);
		return [same, ...(rank ? ranked(rank, models) : models).map((m) => serverRow(m, decider.value === m.id, rank, local(m.id)))];
	});

	function speechRows(job:SpeechJob):PickRow[] {
		const row = SPEECH_JOBS[job];
		const source = speechSourceOf(draft, job);
		if (source === 'browser') {
			return [browserRow(row.browser.model, row.browser.label, row.browser.downloadGB, true, () => undefined, { recommended: true })];
		}
		const held = speechModelOf(draft, job);
		if (isCustomServerID(source)) {
			// What the server lists that may do the job (one that says nothing of what it takes may), and the one picked.
			const listed = MODEL_SERVERS[source].models.filter((m) => canDo(m, job));
			return withPicked(listed, draft[row.modelPref]).map((m) => serverRow(m, m.id === held, undefined, () => pick({ [row.modelPref]: m.id })));
		}
		if (source !== 'llama') {
			return [];
		}
		const offer = llamaOffer(row.serverModel);
		const offered = offer ? [offerRow(offer, held === offer.model, () => pick({ [row.modelPref]: '' }))] : [];
		return [...offered, ...llamaServer.models.filter((m) => canDo(m, job)).map(({ id }) => ({
			key: id,
			label: modelName(id),
			by: quantOf(id) || undefined,
			on: id === held,
			recommended: id === row.serverModel,
			pick: () => pick({ [row.modelPref]: id === row.serverModel ? '' : id }),
		}))];
	}

	/** Job `job`'s list. */
	function rowsOf(job:ModelJob):PickRow[] {
		switch (job) {
			case 'thinks': return thinkRows.value;
			case 'decides': return decideRows.value;
			default: return speechRows(job);
		}
	}

	/** The browser models a download is under way for now, for the Cancel under the card. */
	const downloading = computed(() => downloadsOf(draft).filter((m) => inferenceSetup.models[m].progress !== null || inferenceSetup.models[m].queued));

	function cancelAll():void {
		downloading.value.forEach((m) => cancelDownload(m));
	}

	/**
	 * The button: downloads and loads what the picks need, then makes them and the settings the menu's, each job picked
	 * anew getting ready as it is applied; a change to how the model loads reloads it. NPCs to think on a server that does
	 * not answer leave everything as it was, and say which to set up.
	 */
	async function apply():Promise<Applied> {
		const kind = draft.inference;
		if (kind !== 'browser') {
			await askServer(kind);
			if (!MODEL_SERVERS[kind].answering) {
				return { isDone: false, setup: kind };
			}
		}
		preparing.value = true;
		const ready = await prepareModels({ ...draft });
		preparing.value = false;
		if (!ready) {
			return { isDone: false };
		}
		const now = prefs();
		const reloads = LOAD_PREFS.some((key) => settings.value[key] !== undefined && settings.value[key] !== now[key]);
		setPrefs({ ...settings.value, hasChosenModels: true });
		settings.value = {};
		const anew = MODEL_JOBS.filter((job) => picksAnew(draft, job));
		for (const job of anew) {
			void switchModel({ ...draft }, job);
		}
		if (reloads && !anew.includes('thinks')) {
			void switchModel({ ...draft }, 'thinks');
		}
		return { isDone: true };
	}

	function setSettings(next:SettingsDraft):void {
		settings.value = next;
	}

	// Reactive, so the components reading it get each computed's value.
	return reactive({
		action,
		draft,
		settings,
		states,
		readyCount,
		overall,
		toDownloadGB,
		isBusy,
		buttonLabel,
		blocker,
		isBlocked,
		thinkServer,
		servers,
		decideSource,
		setDecideSource,
		downloading,
		choose,
		pick,
		setThinkSource,
		rowsOf,
		cancelAll,
		apply,
		setSettings,
	});
}

/** The picks one picker shares between its simple choice and its card. */
export type ModelPicks = ReturnType<typeof useModelPicks>;
