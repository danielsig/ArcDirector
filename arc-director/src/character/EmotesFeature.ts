import { goTo, goToPoint } from '../director/calls.js';
import type { ArcResult, Step, StepArg } from '../arc/arc-types.js';
import { Channel } from '../arc/Channel.js';
import { argProblem } from '../arc/constraints.js';
import { argBase, fillHoles, type ArgSpec, type VerbArgKind, type VerbArgMap } from '../arc/stock-verbs.js';
import type { ArcDirector } from '../director/ArcDirector.js';
import type { RunnerCall } from '../director/director-types.js';
import { Feature, type FeatureTick } from '../director/Feature.js';
import { isRecord, type JsonValue } from '../json.js';
import { inLineOfSight, isFallen } from '../world/lookup.js';
import type { NamingText } from './text-with-ids.js';
import { EmoteKind, EmotePart, type EmoteArgs, type EmoteCall, type EmoteDef, type EmotesOptions, type ShownEmote, type WithEmote } from './emote-types.js';
import type { ArcRunner } from './arc-runner.js';
import { Character } from './Character.js';
import { uniq } from '../utils/collections.js';

/** The action that ends every emote a character shows, and a target a model gives where it means none. */
export const NO_EMOTE = 'none';

/** Game seconds a character waits for its partner to join, where the emote does not say. */
const PATIENCE = 8;
/** The channel emotes hold, so one runs beside a program (`go_to(Well) while emote(wave, Mira)`). */
const GESTURE = 'gesture';

/** A character holding out for `to` to do `action` with it; `answer` is what `to` does to join, `join` shows its own half as they do, or answers false once it waits no more. */
interface Invitation {
	to:string;
	answer:string;
	args:EmoteArgs;
	join:(partnerArgs:EmoteArgs)=>boolean;
}

/**
 * Emotes (`withEmotes({ emotes, stop })`): the verb `emote(action, target?)` for every pose and move the game can
 * show, each a definition whose `play` the game writes. What it brings besides the animation: the walk to a wall or a partner, a
 * partner who must do it too, poses that stay after their step with one on each part of the body, how onlookers see them
 * (`Bram (leaning against Hut, arms crossed)`), how whom it is for reacts, and saves. Its name is a shorthand too: `bow(King)`. The host ends
 * a pose where its own rules do ({@link end}): the body walks off, is hit, falls asleep.
 */
export class EmotesFeature<TEntity = unknown> extends Feature<TEntity> {
	private _options:EmotesOptions<TEntity> | undefined;
	/** What the emotes take besides, all of them together: args of `emote`. */
	private _args:{ readonly [arg:string]:ArgSpec } = {};
	/** What each character shows, by part. */
	private readonly _shown = new Map<string, Map<EmotePart, ShownEmote>>();
	/** Each character's own invitation, while it waits. */
	private readonly _invitations = new Map<string, Invitation>();
	/** What a load found held, by character, put back once they are there. */
	private _saved:[string, ShownEmote][] = [];

	public override readonly order = 46;
	public override readonly saveKey = 'emotes';

	public configure(options:EmotesOptions<TEntity>):this {
		const emotes = { ...this._options?.emotes, ...options.emotes };
		if (Object.hasOwn(emotes, NO_EMOTE)) {
			throw new Error(`withEmotes: '${NO_EMOTE}' is how an emote ends, not one`);
		}
		for (const [name, emote] of Object.entries(emotes)) {
			if (emote.kind === EmoteKind.With && emote.answer !== undefined && emotes[emote.answer]?.kind !== EmoteKind.With) {
				throw new Error(`withEmotes: '${name}' is answered by '${emote.answer}', which is no emote done with another`);
			}
			const lost = emote.kind === EmoteKind.Toward ? emote.reactions?.find((one) => one !== NO_EMOTE && !Object.hasOwn(emotes, one)) : undefined;
			if (lost !== undefined) {
				throw new Error(`withEmotes: '${name}' has '${lost}' for a reaction, which is no emote`);
			}
		}
		this._options = { ...this._options, ...options, emotes };
		this._args = argsOf(emotes);
		if (this.attached) {
			this.verbsChanged();
		}
		return this;
	}

	public override install():void {
		this.director.withVerbs((v) => v.add('emote', {
			args: this.verbArgs(),
			help: `a gesture, or a pose kept until you walk off or emote(${NO_EMOTE})`,
			seen: ({ args }) => (this.defOf(args.action) ? this.textOf({ action: args.action as string }, args.target === undefined ? undefined : '{target}') : 'at ease'),
			channels: GESTURE,
			shorthandArg: 'action',
			impact: 0.1,
			runner: Character,
			handler: (call) => this.emote(call),
		}));
	}

	/**
	 * `emote`'s `action` is one of the emotes there are, in its help and its reply schema alike. A name that is another
	 * verb's shorthand too would be one for neither, so it is refused.
	 */
	public override verbsChanged():void {
		const { verbs } = this.director;
		const { names } = this;
		for (const { name, args, shorthandArg } of verbs.list()) {
			const taken = name === 'emote' || !shorthandArg ? undefined : args[shorthandArg]?.names?.find((word) => names.includes(word));
			if (taken) {
				throw new Error(`withEmotes: '${taken}' is a ${shorthandArg} of ${name}; name the emote otherwise`);
			}
		}
		const emote = verbs.get('emote');
		if (emote) {
			verbs.redefine('emote', { ...emote, args: this.verbArgs() });
		}
	}

	/** What character `id` shows now, by part. */
	public getShown(id:string):ReadonlyMap<EmotePart, ShownEmote> {
		return this._shown.get(id) ?? new Map<EmotePart, ShownEmote>();
	}

	/** Whether character `id` is there to show `action`, and `action` is an emote that can be done so. */
	public canPlay(id:string, action:string, target?:string):boolean {
		const call = this.callOf(id, action, target);
		return !!call && (call.target !== undefined || call.emote.seen !== undefined);
	}

	/** Shows `action` on character `id` where it stands, whatever it is doing, its partner too if it takes one; nothing where it cannot ({@link canPlay}). */
	public play(id:string, action:string, { target, args }:{ target?:string; args?:EmoteArgs } = {}):void {
		const call = this.canPlay(id, action, target) ? this.callOf(id, action, target) : undefined;
		const theirs = call?.emote.kind === EmoteKind.With ? this.callOf(target!, call.emote.answer ?? action, id) : undefined;
		if (call && theirs) {
			this.show(call, args);
			this.show({ ...theirs, partnerArgs: args });
		}
		else if (call) {
			this.act(call, args);
		}
	}

	/** Ends what character `id` shows on `part`, or on every part. */
	public end(id:string, part?:EmotePart):void {
		const shown = this._shown.get(id);
		const character = this.director.character(id);
		for (const at of part === undefined ? [...shown?.keys() ?? []] : [part]) {
			if (shown?.delete(at) && character) {
				this._options?.stop(character, at);
			}
		}
		if (shown?.size === 0) {
			this._shown.delete(id);
		}
	}

	/** A pose of the whole body, or an emote it must walk to, is no gesture beside a program: it needs the body. */
	public override getRequiredChannels(runner:ArcRunner<TEntity>, step:Step):readonly Channel[] {
		const emote = step.verb === 'emote' ? this.defOf(step.args.action) : undefined;
		const isBodily = !!emote && (partOf(emote) === EmotePart.Body || emote.kind === EmoteKind.At || emote.kind === EmoteKind.With || (reachOf(emote) !== undefined && step.args.target !== undefined));
		return isBodily ? [Channel.Body] : [];
	}

	public override doing(id:string, name:(id:string)=>string):readonly string[] {
		return [...this.getShown(id).values()].map((shown) => this.textOf(shown, shown.target === undefined ? undefined : name(shown.target)));
	}

	public override beforeMoves({ now }:FeatureTick):void {
		const saved = this._saved;
		this._saved = [];
		for (const [id, { action, target, args, partnerArgs }] of saved) {
			const call = this.callOf(id, action, target);
			if (call) {
				this.show({ ...call, ...partnerArgs ? { partnerArgs } : {}, isResumed: true }, args);
			}
		}
		for (const [id, shown] of this._shown) {
			for (const [part, { until }] of [...shown]) {
				if (until !== undefined && now >= until) {
					this.end(id, part);
				}
			}
		}
	}

	public override runnerRemoved(runner:ArcRunner<TEntity>):void {
		const shown = this._shown.get(runner.id);
		this._shown.delete(runner.id);
		this._invitations.delete(runner.id);
		if (runner instanceof Character) {
			[...shown?.keys() ?? []].forEach((part) => this._options?.stop(runner, part));
		}
	}

	/** Only what is held: a move made once is made again by its step. */
	public override toJSON():unknown {
		const held = [...this._shown].flatMap(([id, shown]) => [...shown.values()]
			.filter(({ until, isWaiting }) => until === undefined && !isWaiting)
			.map(({ action, target, args, partnerArgs }) => ({
				id, action, ...target === undefined ? {} : { target },
				...args ? { args } : {}, ...partnerArgs ? { partnerArgs } : {},
			})));
		return held.length > 0 ? held : undefined;
	}

	public override load(json:JsonValue | undefined):void {
		this._shown.clear();
		this._invitations.clear();
		this._saved = (Array.isArray(json) ? json : []).flatMap((row):[string, ShownEmote][] => {
			if (!isRecord(row) || typeof row.id !== 'string' || typeof row.action !== 'string') {
				return [];
			}
			const { id, action, target, args, partnerArgs } = row;
			return [[id, { action, ...typeof target === 'string' ? { target } : {}, ...isRecord(args) ? { args: args as EmoteArgs } : {}, ...isRecord(partnerArgs) ? { partnerArgs: partnerArgs as EmoteArgs } : {} }]];
		});
	}

	private get names():string[] {
		return [...Object.keys(this._options?.emotes ?? {}), NO_EMOTE];
	}

	private verbArgs():VerbArgMap {
		return { action: { kind: 'string', names: this.names }, target: 'id?', ...this._args };
	}

	private defOf(action:unknown):EmoteDef<TEntity> | undefined {
		const emotes = this._options?.emotes;
		return typeof action === 'string' && emotes && Object.hasOwn(emotes, action) ? emotes[action] : undefined;
	}

	/** What one showing it is doing, to what is called `target`: `bowing to King`. */
	private textOf({ action, isWaiting }:Pick<ShownEmote, 'action' | 'isWaiting'>, target?:string):string {
		const emote = this.defOf(action);
		if (!emote || target === undefined) {
			return emote?.seen ?? action;
		}
		return fillHoles(isWaiting && emote.kind === EmoteKind.With ? emote.invites : emote.seenTo ?? emote.seen, { target });
	}

	private callOf(id:string, action:string, target?:string):EmoteCall<TEntity> | undefined {
		const emote = this.defOf(action);
		const character = this.director.character(id);
		const body = this.director.bodyOf(id);
		return emote && character && body !== undefined ? { action, emote, character, body, ...target === undefined || kindOf(emote) === EmoteKind.Alone ? {} : { target } } : undefined;
	}

	/** Shows `call`, and how long it lasts (0: nothing was shown). */
	private show(call:EmoteCall<TEntity>, args:EmoteArgs = {}):number {
		const seconds = call.emote.play(call, args);
		if (seconds > 0) {
			this.keep(call, { ...Object.keys(args).length > 0 ? { args } : {}, ...seconds === Infinity ? {} : { until: this.director.time + seconds } });
		}
		return seconds;
	}

	/** Keeps `call` as what its part shows, and tells of it. */
	private keep(call:EmoteCall<TEntity>, how:Omit<ShownEmote, 'action' | 'target'>):void {
		const { action, emote, character, target, partnerArgs } = call;
		const shown:ShownEmote = { action, ...target === undefined ? {} : { target }, ...partnerArgs && Object.keys(partnerArgs).length > 0 ? { partnerArgs } : {}, ...how };
		this._shown.set(character.id, new Map([...this.getShown(character.id), [partOf(emote), shown]]));
		if (target === undefined || call.isResumed || !this.director.character(target)) {
			return;
		}
		const news = {
			kind: 'Emote',
			text: (name:(id:string)=>string) => `${name(character.id)} is ${this.textOf(shown, name(target))}`,
			tags: ['emote', action],
			key: `emote:${character.id}`,
		};
		// Small news to whoever sees it, and it wakes the one it is for, who sees it or has them at arm's length: theirs to answer.
		this.director.pushEvent({ ...news, who: [character.id] });
		if (emote.kind === EmoteKind.With || reachOf(emote) !== undefined || this.isVisible(target, character.id)) {
			this.director.pushEvent({ ...news, major: true, knownBy: [target] });
		}
	}

	/** {@link show}s `call`, and whom it is aimed at reacts. */
	private act(call:EmoteCall<TEntity>, args:EmoteArgs = {}):number {
		const seconds = this.show(call, args);
		const { emote, target } = call;
		const reactions = emote.kind === EmoteKind.Toward ? emote.reactions ?? [] : [];
		if (seconds > 0 && target !== undefined && reactions.length > 0) {
			void this.react(call, target, reactions);
		}
		return seconds;
	}

	/** `target` shows one of `reactions` back at who did `call`; its System One picks of several. */
	private async react(call:EmoteCall<TEntity>, target:string, reactions:readonly string[]):Promise<void> {
		const me = call.character.id;
		const react = (action:string):void => {
			const back = action === NO_EMOTE || isFallen(this.director.world, target) || !this.director.character(me) ? undefined : this.callOf(target, action, me);
			if (back) {
				this.show(back);
			}
		};
		await this.director.character(target)?.choose((name) => `${name(me)} is ${this.textOf(call, name(target))}. How do you react?`, Object.fromEntries(reactions.map((action) => [action, {
			help: (name:(id:string)=>string) => (action === NO_EMOTE ? 'you show nothing' : this.textOf({ action }, name(me))),
			run: () => react(action),
		}])));
	}

	private async emote(call:RunnerCall<TEntity, Character<TEntity>>):Promise<ArcResult> {
		const action = String(call.args.action);
		const named = typeof call.args.target === 'string' ? call.args.target : undefined;
		const me = call.runner.id;
		if (action === NO_EMOTE) {
			this.end(me);
			return { status: 'ok', verb: call.verb };
		}
		const todo = this.callOf(me, action, named === 'me' || named === me || named === NO_EMOTE ? undefined : named);
		if (!todo) {
			return this.failed(call, `no emote called ${action}`);
		}
		const { emote, target } = todo;
		const kind = kindOf(emote);
		if (target === undefined && emote.seen === undefined) {
			return this.failed(call, `${action} needs a target`);
		}
		const { args, problem } = ownArgs(emote, call.args);
		if (problem !== undefined) {
			return this.failed(call, `${action}: ${problem}`);
		}
		const { world } = this.director;
		if (target !== undefined && world && world.find(target) === undefined) {
			return this.failed(call, (name) => `no such thing ${name(target)}`);
		}
		const isHidden = ():boolean => target !== undefined && kind !== EmoteKind.At && !this.isVisible(me, target);
		const outOfSight = ():ArcResult => this.failed(call, (name) => `${name(target!)} is out of sight`);
		// To do it with someone, it may walk round a corner to them first.
		if (kind === EmoteKind.Toward && isHidden()) {
			return outOfSight();
		}
		const spot = emote.kind === EmoteKind.At ? emote.getSpot?.(todo) : undefined;
		if (emote.kind === EmoteKind.At && emote.getSpot && !spot) {
			return this.failed(call, target === undefined ? 'nowhere near to do that' : (name) => `nowhere to do that by ${name(target)}`);
		}
		const reach = reachOf(emote);
		const walk = spot ? await goToPoint(call, spot.point)
			: target !== undefined && (kind !== EmoteKind.Toward || reach !== undefined) ? await goTo(call, target, reach === undefined ? {} : { within: reach })
				: undefined;
		if (walk && walk.status !== 'ok') {
			return { ...walk, verb: call.verb };
		}
		if (walk && isHidden()) {
			return outOfSight();
		}
		return emote.kind === EmoteKind.With ? this.together(call, todo, emote, args) : this.perform(call, todo, this.act(spot ? { ...todo, spot } : todo, args));
	}

	/** Once `todo` is shown for `seconds`: held, its step is done; else it goes on until it is over or the host ends it, and is ended as its step is stopped. */
	private async perform(call:RunnerCall<TEntity, Character<TEntity>>, todo:EmoteCall<TEntity>, seconds:number):Promise<ArcResult> {
		if (!(seconds > 0)) {
			return this.failed(call, `could not ${todo.action}`);
		}
		if (seconds === Infinity) {
			return { status: 'ok', verb: call.verb };
		}
		const isOver = this.follow(todo);
		const waited = await call.wait(seconds, isOver);
		if (isOver()) {
			return { status: waited.status, verb: call.verb };
		}
		this.end(call.runner.id, partOf(todo.emote));
		return { ...waited, verb: call.verb };
	}

	/** Whether what `todo`'s part shows now has been ended or replaced since, when asked. */
	private follow({ character, emote }:EmoteCall<TEntity>):()=>boolean {
		const now = ():ShownEmote | undefined => this.getShown(character.id).get(partOf(emote));
		const shown = now();
		return () => !shown || now() !== shown;
	}

	/** `todo` with its partner: joining the one that waits for it, with one that joins unasked, or once they do the same. */
	private async together(call:RunnerCall<TEntity, Character<TEntity>>, todo:EmoteCall<TEntity>, emote:WithEmote<TEntity>, args:EmoteArgs):Promise<ArcResult> {
		const me = call.runner.id;
		const target = todo.target!;
		const partner = this.director.character(target);
		const answer = emote.answer ?? todo.action;
		const theirs = this.callOf(target, answer, me);
		if (!partner || !theirs || isFallen(this.director.world, target)) {
			return this.failed(call, (name) => `${name(target)} cannot do that`);
		}
		const invitation = this._invitations.get(target);
		if (invitation?.to === me && invitation.answer === todo.action) {
			return invitation.join(args) ? this.perform(call, todo, this.show({ ...todo, partnerArgs: invitation.args }, args)) : this.failed(call, (name) => `${name(target)} no longer waits`);
		}
		if (this._options!.canJoinUnasked?.(partner, todo)) {
			const seconds = this.show(todo, args);
			this.show({ ...theirs, partnerArgs: args }, answer === todo.action ? args : {});
			return this.perform(call, todo, seconds);
		}
		emote.invite?.(todo, args);
		this.keep(todo, { isWaiting: true });
		const isOver = this.follow(todo);
		let seconds:number | undefined;
		const own:Invitation = {
			to: target,
			answer,
			args,
			join: (partnerArgs) => {
				if (isOver()) {
					return false;
				}
				seconds = this.show({ ...todo, partnerArgs }, args);
				return true;
			},
		};
		this._invitations.set(me, own);
		const waited = await call.wait(emote.patience ?? PATIENCE, isOver);
		if (this._invitations.get(me) === own) {
			this._invitations.delete(me);
		}
		if (seconds !== undefined) {
			return this.perform(call, todo, seconds);
		}
		if (!isOver()) {
			this.end(me, partOf(todo.emote));
		}
		return waited.status === 'stopped' ? { ...waited, verb: call.verb } : this.failed(call, (name) => `${name(target)} did not join`);
	}

	/** Whether character `id` sees `target` now: by its sight, else by its line of sight; with neither, yes. */
	private isVisible(id:string, target:string):boolean {
		return this.director.getSight()?.sees(id, target) ?? inLineOfSight(this.director.world, id, target);
	}

	private failed(call:RunnerCall<TEntity, Character<TEntity>>, reason?:NamingText):ArcResult {
		return { status: 'failed', verb: call.verb, reason };
	}
}

function partOf<TEntity>(emote:EmoteDef<TEntity>):EmotePart {
	return emote.part ?? EmotePart.Arms;
}

function kindOf<TEntity>(emote:EmoteDef<TEntity>):EmoteKind {
	return emote.kind ?? EmoteKind.Alone;
}

function reachOf<TEntity>(emote:EmoteDef<TEntity>):number | undefined {
	return emote.kind === EmoteKind.Toward || emote.kind === EmoteKind.With ? emote.reach : undefined;
}

/** An emote's arg as the verb takes it: one that may be left out. */
function argSpec(arg:readonly string[] | VerbArgKind | ArgSpec):ArgSpec {
	const spec:ArgSpec = Array.isArray(arg) ? { kind: 'string', names: [...arg as readonly string[]] } : typeof arg === 'string' ? { kind: arg } : arg as ArgSpec;
	return { ...spec, kind: `${argBase(spec.kind)}?` as VerbArgKind };
}

/** Every arg of `emotes` by name, of the one kind they all give it, taking any word one of them takes. */
function argsOf<TEntity>(emotes:{ readonly [emote:string]:EmoteDef<TEntity> }):{ [arg:string]:ArgSpec } {
	const out:{ [arg:string]:ArgSpec } = {};
	for (const [name, { args = {} }] of Object.entries(emotes)) {
		for (const [key, arg] of Object.entries(args)) {
			const spec = argSpec(arg);
			const had = out[key];
			if (key === 'action' || key === 'target' || (had && had.kind !== spec.kind)) {
				throw new Error(`withEmotes: ${name}'s arg '${key}' is ${had ? `a ${argBase(had.kind)} in another emote` : 'an arg of emote'}`);
			}
			// Bounds are each emote's own, checked as it is done.
			out[key] = { kind: spec.kind, ...spec.names && (!had || had.names) ? { names: uniq([...had?.names ?? [], ...spec.names]) } : {} };
		}
	}
	return out;
}

/** Of `given`, what `emote` takes; or why one of them is not what it takes. */
function ownArgs<TEntity>(emote:EmoteDef<TEntity>, given:{ readonly [arg:string]:unknown }):{ args:EmoteArgs; problem?:string } {
	const own = Object.entries(emote.args ?? {}).flatMap(([key, arg]):[string, StepArg, ArgSpec][] => {
		const value = given[key] as StepArg | undefined;
		return value === undefined ? [] : [[key, value, argSpec(arg)]];
	});
	return { args: Object.fromEntries(own.map(([key, value]) => [key, value])), problem: own.map(([key, value, spec]) => argProblem(key, value, spec)).find((problem) => problem !== undefined) };
}

declare module '../director/ArcDirector.js' {
	interface ArcDirector<TEntity> {
		/**
		 * {@link EmotesFeature}: `withEmotes({ emotes: { bow: { kind: EmoteKind.Toward, seen: 'bowing', seenTo: 'bowing to {target}', play: ({ body }) => body.play('bow') } }, stop })`.
		 * A kit grants `emote`.
		 */
		withEmotes<TEmote extends EmoteDef<TEntity>>(options:EmotesOptions<TEntity, TEmote>):this;
		getEmotes():EmotesFeature<TEntity> | undefined;
	}
}
export function withEmotes<TEntity>(this:ArcDirector<TEntity>, options:EmotesOptions<TEntity>):ArcDirector<TEntity> {
	return this.configureFeature(EmotesFeature<TEntity>, () => new EmotesFeature<TEntity>(), (emotes) => emotes.configure(options));
}
