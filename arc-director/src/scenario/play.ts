import { Character } from '../character/Character.js';
import { STOCK_TRADE_VERBS, STOCK_VERBS } from '../arc/stock-verbs.js';
import { STOCK_COLLECTIVE_VERBS, STOCK_FORMATION_VERBS } from '../collective/collective-verbs.js';
import { insteadOf, type ArcResult, type StepArg } from '../arc/arc-types.js';
import { parseArcText } from '../arc/arc-parse.js';
import { Meet, type ArcRunner } from '../character/arc-runner.js';
import { ArcDirector } from '../index.js';
import type { CharacterSpec, CollectiveSpec, GamemasterSpec, RunnerCall, RunnerSpec } from '../director/director-types.js';
import type { Verbs } from '../director/Verbs.js';
import type { MemoryDraft } from '../memory/store.js';
import type { KnowledgeEntry } from '../mind/knowledge.js';
import type { TalkStyle } from '../mind/talk.js';
import { RTS_COMMANDER_VERBS } from '../rts/rts.js';
import { STOCK_ECONOMY_VERBS, STOCK_UNIT_VERBS } from '../rts/rts-verbs.js';
import { searchTool, type SearchSpec } from '../search/search.js';
import { settleDeal } from '../world/deal.js';
import type { Sound } from '../perception/hearing.js';
import type { SightField } from '../perception/sight.js';
import type { Offer } from '../world/offers.js';
import type { Recipe } from '../world/RecipesFeature.js';
import type { Outcome, Vec } from '../world/world-types.js';
import { nextTurn, sleep } from '../turn.js';
import { ABILITIES, abilityHelp, FIGHTERS, FIGHT_VERBS } from './combat.js';
import { SceneRTS } from './SceneRTS.js';
import { SceneWorld, type Scene, type SceneRules, type SceneSpot, type SceneVerb } from './scene-world.js';
import { SceneWorldbuilding, type SceneWorldbuildingSpec } from './scene-worldbuilding.js';
import { mapValues, uniq } from '../utils/collections.js';

/**
 * A scene with a goal, played in a real director as a game would: its character's mind thinks, the arc plays out in the
 * scene's {@link SceneWorld}, and the mind thinks again on how that went while the goal is not reached, a few times at
 * most. What it is played for (a test, a benchmark, a demo) is up to whoever plays it.
 */
export interface Scenario extends Scene, SceneRules {
	/** What `me` is, in its persona. */
	role?:string;
	/** What it remembers, as a persona spec's memories. */
	memories?:MemoryDraft[];
	/** How `me` talks unasked, as a character spec's `talk`. */
	talk?:TalkStyle;
	/** What the world knows: `recall` finds these, not the prompt. */
	know?:KnowledgeEntry[];
	/** Lines said just before `me` thinks: to `me`, or `to` another, a relay too (a handset at the speaker's end). */
	heard?:{ from:string; text:string; to?:string }[];
	/** How its last arc ended. */
	last?:ArcResult;
	/** What the others do, every tick while the arc runs. */
	act?:(world:SceneWorld, director:ArcDirector<string>)=>void;
	/** Whether the goal was reached, once the arc ended or time ran out: by the world, or by the director's own (a dial, a quest, the journal). */
	done:(world:SceneWorld, director:ArcDirector<string>)=>boolean;
	/** Thoughts it gets. Default {@link THINKS}. */
	thoughts?:number;
	/**
	 * Seconds from one thought to the next, as a game paces its thoughts: the scene plays on that long after each thought
	 * however soon its orders finish (an economy's hand-outs finish at once), and on to `seconds` after the last.
	 */
	thoughtEvery?:number;
	/** Seconds of play it gets. Default {@link PLAY_SECONDS}. */
	seconds?:number;
	/** A look-ahead tool `me` may call: {@link sceneSearch}. */
	search?:SceneSearch;
	/** The sound each verb makes, by name (`withHearing`): with it, minds hear sounds, and `act` may make others (`HearingFeature.emit`). */
	noise?:{ [name:string]:Sound };
	/** Every sound made, as the scene's mindless fighters may hear it: whom it draws, and where. `heardBy` gives how loud it is at a fighter, 0 unheard. */
	onSound?:(world:SceneWorld, from:string | Vec, sound:Sound, heardBy:(id:string)=>number)=>void;
	/** How wide a look is (`withSight`'s `fieldOfView`); `me` faces north. Default: all around. */
	fieldOfView?:SightField;
	/** How items are made (`withRecipes`): with them, `me` has `make` in its kit. */
	recipes?:{ readonly [item:string]:Recipe };
	/** The tools `me` may call, as a kit's (`Kit.tools`): `[]` for none, as a game whose minds call no tools gives them. Omitted, all. */
	tools?:readonly string[];
	/**
	 * The program `me` runs when it first thinks, as Arc text: enacted at the start and played `seconds` before that
	 * thought, so its prompt shows it still running.
	 */
	running?:{ arc:string; seconds:number };
	/** Features the scene's game turns on, called while it is staged, as a host turns them on (`addRelays`, `withOwnMind`). */
	features?:(director:ArcDirector<string>, world:SceneWorld)=>void;
	/** Stock verbs `me`'s squad's units have beyond their own (`think_for_yourself`). A unit that thinks for itself thinks. */
	squadVerbs?:readonly string[];
	/**
	 * `me` is a gamemaster with no body over this {@link SceneWorldbuilding} on the scene's world, with the stock gamemaster
	 * verbs, and not a character.
	 */
	gamemaster?:SceneGamemaster;
}

/** What a scenario's gamemaster builds over, and whom it looks from (`GamemasterSpec.vantage`): with no vantage it sees nothing. */
export interface SceneGamemaster extends SceneWorldbuildingSpec, Pick<GamemasterSpec<string>, 'vantage'> {}

/** A scenario's look-ahead tool, made on its world. */
export interface SceneSearch { name:string; add:(director:ArcDirector<string>, world:SceneWorld)=>void }

/** A look-ahead tool `name` for a scenario, its game read off the scenario's world (`searchTool`). */
export function sceneSearch<TState>(name:string, spec:(world:SceneWorld)=>SearchSpec<string, TState>):SceneSearch {
	return { name, add: (director, world) => director.withTools((t) => t.add(name, searchTool(spec(world)))) };
}

/** For a scenario's `act`: `maker` takes the first offer made to them, near enough to trade, that `fair` approves. */
export function acceptOffer(w:SceneWorld, director:ArcDirector<string>, maker:string, fair:(offer:Offer)=>boolean):void {
	const offer = director.offers.all.find((o) => o.to === maker && w.near(maker, o.from, 4) && fair(o));
	const moves = offer && [
		...Object.entries(offer.get).map(([thing, quantity]) => ({ verb: 'offer', thing, from: maker, to: offer.from, quantity })),
		...Object.entries(offer.give).map(([thing, quantity]) => ({ verb: 'offer', thing, from: offer.from, to: maker, quantity })),
	];
	if (offer && moves && settleDeal(director, moves).ok) {
		director.offers.prune((o) => o !== offer);
	}
}

/** For a scenario's `act`: `who` answers each line `to` said them, once, with `reply` of it; `undefined` stays silent. */
export function answerSpeech(w:SceneWorld, director:ArcDirector<string>, who:string, to:string, reply:(text:string)=>string | undefined):void {
	for (const [i, line] of w.said.entries()) {
		const key = `${who} answered ${i}`;
		if (line.speakerID === to && line.heardBy.includes(who) && !w.flags.has(key)) {
			w.flags.add(key);
			const text = reply(line.text);
			if (text) {
				director.getTalk()!.say(who, text, to);
			}
		}
	}
}

/** How far apart two characters may stand and still talk. */
const TALK_RANGE = 12;
/** Seconds of play a scenario gets to reach its goal, over all its thoughts. */
const PLAY_SECONDS = 60;
/** Thoughts a scenario gets: the first, and one more after an arc that fell short. */
const THOUGHTS = 2;
/** Seconds the others get to answer once the arc ends: a trade it offered, a word it said. */
const SETTLE_SECONDS = 3;
/**
 * Seconds a commander's orders get to play out before it thinks again: issuing them ends its arc at once, and a thought
 * then would see nothing new. A battle won sooner needs no other thought.
 */
const ORDERS_SECONDS = 15;
/** Milliseconds between looks at whether a director still asks a model. */
const BUSY_POLL_MS = 5;
/** Seconds a tick. */
export const SCENE_TICK = 0.5;

/** The verbs a fighter of `spot`'s kind can use: its abilities. */
function abilitiesOf(spot:Pick<SceneSpot, 'as'>):string[] {
	return spot.as ? [...FIGHTERS[spot.as].abilities] : [];
}

/** The RTS commander's verbs for an economy, and for fighters: a side without workers or buildings, or without fighters, is not offered them. */
const RTS_ECONOMY:readonly string[] = [...STOCK_ECONOMY_VERBS, 'tribute', 'keep_training', 'supply_ahead', 'share_workers'];
const RTS_TACTICS:readonly string[] = ['keep_distance', 'pull_back', 'spread_out'];

/** What a squad's commander knows of how its squad fights when nobody tells it to. */
const SQUAD_IDLE = 'When you or your units have nothing to do or are only waiting, you all strike back at any foe in reach on your own, without moving. An order or reaction takes over from that.';

/** The collective `s`'s character commands, when it has a squad. */
function squadOf(s:Scenario):string {
	return `${s.me.id}Squad`;
}

/**
 * `s` staged in `director`: its world, sight, map, knowledge and characters. Only `me` thinks, and only when asked.
 * With a squad, `me` commands it: the squad is a collective, and `me` its commander and voice. In an RTS each unit's
 * kind gives its verbs, and the commander has the stock RTS commander's.
 */
function stage(director:ArcDirector<string>, s:Scenario, world:SceneWorld):ArcDirector<string> {
	s.search?.add(director, world);
	// Waiting is idle too: nothing to do until then.
	world.idle = (id) => {
		const character = director.character(id);
		return !character?.busy || character.verb === 'wait';
	};
	const verbs = [...STOCK_VERBS, ...STOCK_TRADE_VERBS, ...s.recipes ? ['make'] : [], ...Object.keys(s.verbs ?? {})];
	// Its own, even as a commander, whose squad speaks as it.
	const identity = s.role || s.me.as ? { role: s.role ?? s.me.as } : undefined;
	const persona = {
		mind: { skipStart: true, rethinkingThreshold: 0, skipMajor: true, skipStrategic: true },
		goals: [{ text: s.goal }],
		memories: Object.values(s.squad ?? {}).some((spot) => spot.as) ? [...s.memories ?? [], { text: SQUAD_IDLE, pinned: true }] : s.memories,
	};
	for (const [id, spot] of Object.entries(s.others ?? {})) {
		director.addCharacter(id, { offers: spot.offers, ...spot.hasMind ? { mind: {} } : {} });
	}
	s.features?.(director, world);
	if (s.gamemaster) {
		stageGamemaster(director, s, world, s.gamemaster, persona);
	}
	return director
		.if(s.rts, (d) => d.withRTS(new SceneRTS(world, squadOf(s), s.rts)))
		.if(s.noise, (d) => d.withHearing({ noise: s.noise, onSound: (from, sound, heardBy) => s.onSound?.(world, from, sound, heardBy) }))
		.onAbortArc((id) => world.abort(id))
		.withVerbs((v) => sceneVerbs(v, s, world).addStock())
		.if(s.recipes, (d) => d.withRecipes(s.recipes!))
		.withMind({ currency: 'gold' })
		// `me` thinks only when asked; a unit thinks while it thinks for itself.
		.withPriorityMindQueue({ mayThink: ({ mindID }) => isOnItsOwn(director, mindID) })
		.withWorld(world)
		.withSight({ look: (id) => world.sight(id), fieldOfView: s.fieldOfView })
		.withTalk({
			inRange: (a, b) => world.distance(a, b) <= TALK_RANGE,
			others: (id) => world.characters.filter((other) => other !== id),
			onSpoke: (line) => world.said.push(line),
			// A line that came over a relay (`addRelays`) is said again where it was heard, to whoever made it out.
			onHeard: (id, { via, clarity, ...line }) => via && clarity === 'clear' && world.said.push({ ...line, via, heardBy: [id] }),
		})
		// The whole scene, whatever the zoom: twice its span, as everyone may have walked.
		.withMap({ draw: world.map(), near: 2 * world.span, far: 2 * world.span })
		.withKnowledge({ pages: s.know ?? [] })
		.withDefaultKit({ verbs })
		.if(!s.squad && !s.gamemaster,
			d => d.addCharacter(s.me.id, { ...persona, identity, talk: s.talk, kit: { verbs: [...verbs, ...abilitiesOf(s.me)], ...s.tools ? { tools: s.tools } : {} } })
		)
		.if(s.squad,
			d => d.withVerbs((v) => v.addStockCollective()).addCollective(squadOf(s), { ...squadSpec(s, world, verbs, identity), ...persona })
		);
}

/** Whether `id` is one of a collective's characters thinking for itself (`think_for_yourself`, `withOwnMind`). */
function isOnItsOwn(director:ArcDirector<string>, id:string):boolean {
	const character = director.character(id);
	return !!character?.collective && character.thinksForItself;
}

/**
 * `me` as a gamemaster over `spec` built on `world`: no body there, the stock gamemaster verbs, its dials, no guard, and
 * everyone in the scene known to it by name.
 */
function stageGamemaster(director:ArcDirector<string>, s:Scenario, world:SceneWorld, spec:SceneGamemaster, persona:RunnerSpec<string>):void {
	world.remove(s.me.id);
	const craft = new SceneWorldbuilding(world, spec);
	director
		.withVerbs((v) => v.addStockGamemaster())
		.withWorldbuilding(craft)
		.withDials((dials) => craft.addDials(dials))
		// Judged by the world it leaves, as every scenario is, and not by a judge's verdict.
		.addGuard({ id: 'Guard', on: [] })
		.addGamemaster(s.me.id, { ...persona, vantage: spec.vantage, knows: mapValues(s.others ?? {}, () => true as const) });
}

/** The runner whose mind `s` plays: its gamemaster, or `me`, a character or its squad's commander. */
function meOf(director:ArcDirector<string>, s:Scenario):ArcRunner<string> {
	return (s.gamemaster ? director.gamemaster(s.me.id) : director.character(s.me.id))!;
}

/** `s`'s own verbs in `v`: the abilities `me` and its squad have (only those, so no arc is offered one none has), and the scene's. */
function sceneVerbs(v:Verbs<string>, s:Scenario, world:SceneWorld):Verbs<string> {
	for (const name of new Set([s.me, ...Object.values(s.squad ?? {})].flatMap(abilitiesOf))) {
		v.add(name, { ...FIGHT_VERBS[name], help: abilityHelp(ABILITIES[name]), runner: Character, handler: (call) => world.useAbility(call) });
	}
	for (const [name, verb] of Object.entries(s.verbs ?? {})) {
		const { args, help, seen } = verb;
		if ('run' in verb) {
			v.add(name, { args, help, seen, runner: Character, handler: (call) => runSceneVerb(world, name, verb.run, call) });
		}
		else {
			v.addAlias(name, { args, help, seen, arc: verb.arc, watch: verb.watch, who: verb.who });
		}
	}
	return v;
}

/** A scene verb's `run`, as a step: one that ends at once stays in step; one that waits ends with its promise, or stopped. */
function runSceneVerb(world:SceneWorld, name:string, run:Extract<SceneVerb, { run:unknown }>['run'], call:RunnerCall<string, Character<string>>):ArcResult | Promise<ArcResult> {
	const result = (done:string | Outcome):ArcResult => (typeof done === 'string' ? { status: 'ok', verb: name, reason: done } : { status: done.ok ? 'ok' : 'failed', verb: name, reason: done.reason });
	const who = call.runner.id;
	const stop = new AbortController();
	const done = run(world, { who, args: call.args as { [arg:string]:StepArg }, signal: stop.signal });
	if (!(done instanceof Promise)) {
		return result(done);
	}
	return new Promise<ArcResult>((resolve) => {
		const forget = world.onAbort(who, () => {
			forget();
			stop.abort();
			resolve({ status: 'stopped', verb: name });
		});
		void done.then((out) => {
			forget();
			resolve(result(out));
		});
	});
}

/** `s`'s squad as a collective: `me` its commander and voice, running the orders its mind gives. */
function squadSpec(s:Scenario, world:SceneWorld, verbs:string[], identity:CharacterSpec['identity']):CollectiveSpec<string> {
	const squad = s.squad ?? {};
	// The scenario's verbs its squad runs too, and the stock ones it grants them.
	const unitVerbs = [...Object.entries(s.verbs ?? {}).filter(([, verb]) => verb.units).map(([name]) => name), ...s.squadVerbs ?? []];
	const unit = (spot:Pick<SceneSpot, 'as' | 'kind' | 'tags'>) => {
		const kind = spot.kind ?? spot.as;
		return {
			tags: [...kind ? [kind] : [], ...spot.tags ?? []],
			// In an RTS a unit's kind gives its verbs.
			...s.rts ? {} : { kit: { verbs: [...STOCK_VERBS, ...STOCK_FORMATION_VERBS, ...abilitiesOf(spot), ...unitVerbs] } },
		};
	};
	// The commander runs the orders its mind gives, so its own kit is its collective's; in an RTS a fighter fights as a unit too.
	const fights = [s.me, ...Object.values(squad)].some((spot) => spot.as);
	const builds = Object.values(squad).some((spot) => spot.kind);
	// A scene nothing in which raises a cap on units has nothing to build ahead of.
	const capped = Object.values(world.kinds).some((k) => (k.provides ?? 0) > 0);
	const rts = RTS_COMMANDER_VERBS.filter((v) => (fights || !RTS_TACTICS.includes(v)) && (builds || !RTS_ECONOMY.includes(v)) && (capped || v !== 'supply_ahead'));
	const command = { verbs: uniq([
		...verbs,
		...STOCK_COLLECTIVE_VERBS,
		...s.squadVerbs ?? [],
		...s.rts ? [...rts, ...s.me.as ? STOCK_UNIT_VERBS.filter((v) => v !== 'unload') : []] : [],
		...abilitiesOf(s.me),
	]) };
	return {
		kit: command,
		characters: { [s.me.id]: { ...unit(s.me), kit: command, identity }, ...Object.fromEntries(Object.entries(squad).map(([id, spot]) => [id, unit(spot)])) },
		commander: s.me.id,
	};
}

/**
 * `run` on `s` set up in a fresh director `models` set up: staged and started, its last arc ingested and what it
 * heard said. Its model is the System One of every runner, as in a game with one model. The director is disposed after.
 */
async function inScene<T>(
	s:Scenario,
	models:(director:ArcDirector<string>)=>unknown,
	run:(world:SceneWorld, director:ArcDirector<string>)=>Promise<T>,
):Promise<T> {
	const world = new SceneWorld(s, s);
	const director = new ArcDirector<string>();
	models(director);
	stage(director, s, world);
	try {
		await director.connect();
		const own = director.models.live();
		if (own) {
			director.models.withDefaultSystemOne(own.name);
		}
		if (s.last) {
			meOf(director, s).mind!.ingestResult(s.last);
		}
		for (const { from, text, to } of s.heard ?? []) {
			director.getTalk()!.say(from, text, to ?? s.me.id);
		}
		return await run(world, director);
	}
	finally {
		director.dispose();
	}
}

/** How a played scenario ended: whether its goal was reached, at what second, and what `judge` read off its world then. */
export interface ScenarioEnd<T> { done:boolean; at:number; judged:T }

/** Times what a model does while a scene plays: a thought, or the scene standing still while any model is asked. */
type Timed = <R>(work:Promise<R>)=>Promise<R>;

/**
 * `s` played as in the game, in a fresh director `models` set up: `me` thinks (each thought passed through `time`, as a
 * timer would), its arc plays out, and while the goal is not reached it thinks again on how that went, up to its
 * {@link Scenario.thoughts} in its {@link Scenario.seconds}. Its program, a {@link Scenario.running} one too, takes
 * each reply as the game's does: kept beside a `pass()`, replaced by an `instead`. The scene stands still while any
 * model is asked (a pick, a unit thinking for itself), and that wait is passed through `time` too. `judge` reads the
 * world and the director as they ended, before the director goes (its arcs end with it, and a unit sheltering in a
 * building comes out). A thought that throws or writes no arc throws, and so does a step of `me`'s program that throws.
 */
export async function playScenario<T = undefined>(
	s:Scenario,
	models:(director:ArcDirector<string>)=>unknown,
	{ time = (work) => work, judge }:{ time?:Timed; judge?:(world:SceneWorld, director:ArcDirector<string>)=>T } = {},
):Promise<ScenarioEnd<T>> {
	return inScene(s, models, async (world, director) => {
		const mind = meOf(director, s).mind!;
		const seconds = s.seconds ?? PLAY_SECONDS;
		const isDone = ():boolean => s.done(world, director);
		const ended = ():ScenarioEnd<T> => ({ done: isDone(), at: world.time, judged: judge?.(world, director) as T });
		// A step that throws is a fault of the scene or the library, never a move: play stops, and the scenario throws it.
		let fault:{ err:unknown } | undefined;
		const failOn = (run:Promise<ArcResult>):Promise<ArcResult> => {
			run.catch((err:unknown) => {
				fault ??= { err };
			});
			return run;
		};
		const playOn = async (run:Promise<ArcResult>, until:number, over?:()=>boolean):Promise<void> => {
			await play(director, s, world, time, failOn(run), until, () => !!fault || !!over?.());
			if (fault) {
				throw fault.err;
			}
		};
		if (s.running) {
			void failOn(mind.voice.enact(parseArcText(s.running.arc, mind.voice.activeVerbs())));
			await playOn(new Promise(() => undefined), s.running.seconds);
		}
		for (let thoughts = 0; thoughts < (s.thoughts ?? THOUGHTS) && world.time < seconds && !world.hasFallen(s.me.id); thoughts++) {
			const thought = world.time;
			const arc = await time(mind.thinkNow({ now: world.time, enact: false }));
			if (!arc) {
				throw new Error('the thought wrote no arc');
			}
			// Its voice runs it, as in play: the character, or the commander for its squad.
			const instead = insteadOf(arc);
			await playOn(mind.voice.enact(instead ?? arc, undefined, undefined, instead ? Meet.Replace : Meet.Append), seconds);
			if (s.squad) {
				const since = world.time;
				await playOn(new Promise(() => undefined), seconds, () => isDone() || world.time >= since + ORDERS_SECONDS);
			}
			if (s.thoughtEvery) {
				await playOn(new Promise(() => undefined), seconds, () => isDone() || world.time >= thought + s.thoughtEvery!);
			}
			if (isDone()) {
				return ended();
			}
		}
		if (s.squad || s.thoughtEvery || s.running) {
			// A battle goes on once its commander has said all it will: its units fight on by their orders. A program kept goes on too.
			await playOn(new Promise(() => undefined), seconds, isDone);
		}
		return ended();
	});
}

/**
 * `s` played with `me` doing nothing at all, without a model or waits, to its {@link Scenario.seconds}: what `look`
 * reads off the world at the start and after every tick ({@link SCENE_TICK}).
 */
export function idleScenario<T>(s:Scenario, look:(world:SceneWorld)=>T):Promise<T[]> {
	return inScene(s, (director) => director.addFake(), async (world, director) => {
		const seen = [look(world)];
		while (world.time < (s.seconds ?? PLAY_SECONDS)) {
			tick(director, s, world);
			seen.push(look(world));
		}
		return seen;
	});
}

/**
 * Ticks `world` and `director` until `run` ends and the others had {@link SETTLE_SECONDS} to answer, play time is up
 * at `seconds`, or `over` says the scene is decided. While the director asks any model, it stands still, and `time`
 * times the wait.
 */
async function play(director:ArcDirector<string>, s:Scenario, world:SceneWorld, time:Timed, run:Promise<ArcResult>, seconds:number, over = () => false):Promise<void> {
	let end = seconds;
	void run.catch(() => undefined).finally(() => {
		end = Math.min(end, world.time + SETTLE_SECONDS);
	});
	while (world.time < end && !over()) {
		if (director.models.isBusy) {
			await time(whileBusy(director));
		}
		tick(director, s, world);
		// The steps this tick woke run before the next.
		await nextTurn();
	}
}

/** Resolves once `director` asks no model. */
async function whileBusy(director:ArcDirector<string>):Promise<void> {
	while (director.models.isBusy) {
		await sleep(BUSY_POLL_MS);
	}
}

/** One tick of play: the world steps, the others act, and the director runs what is due. */
function tick(director:ArcDirector<string>, s:Scenario, world:SceneWorld):void {
	world.step(SCENE_TICK);
	s.act?.(world, director);
	director.tick(SCENE_TICK);
}
