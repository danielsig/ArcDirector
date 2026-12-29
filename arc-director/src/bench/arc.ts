import { ArcDirector } from '../director/ArcDirector.js';
import { ABILITIES, FIGHTERS } from '../scenario/combat.js';
import { idleScenario, playScenario, SCENE_TICK, type Scenario } from '../scenario/play.js';
import { THEM, type Scene, type SceneWorld } from '../scenario/scene-world.js';
import { ArcFormat } from '../mind/mind-types.js';
import { arcFormatOn } from '../mind/mind.js';
import { trainedOnArcDirector } from '../inference/models.js';
import { reasoningTokens } from '../inference/provider.js';
import { runBench, ThinkCapError, type BenchLevel, type BenchOpts, type BenchOutcome, type BenchRated, type BenchScore, type Timer } from './bench-score.js';
import { CaseDraw, type Draw } from './Draw.js';
import { getOrAdd, isEqual, minBy, uniq } from '../utils/collections.js';

/**
 * One moment with a goal to reach, as a {@link Scenario}. The bench plays it as the game would ({@link playScenario}):
 * its character's mind thinks, the arc plays out in the scene's {@link SceneWorld}, and the mind thinks again on how
 * that went while the goal is not reached, a few times at most. Then `done` decides: any arcs that get there are a
 * success. Short of it, the outcome is harmful when the world is worse off than had the character done nothing (see
 * {@link playArcCase}), else neutral. Its level: 1 one obvious deed, 2 a fact in the scene, or how the first try went,
 * decides the deeds, 3 the deeds take several facts at once.
 *
 * A case has no one text: its {@link scene} is made of a {@link Draw}, which gives its people other given names each
 * run, and picks its goal's wording and whatever its answer names from a few. Its closures use the names it drew.
 */
export interface ArcCase {
	skill:string;
	level:BenchLevel;
	/** Whose mind is benched. Its id names the case, and is never drawn. */
	me:Scene['me'];
	/** The case on one run, made of `draw`. */
	scene:(draw:Draw)=>ArcScene;
}

/**
 * A case's scene on one run. It carries what proves it fair: a {@link solution} that reaches the goal, and the
 * {@link naive} move a weak model makes first, which must not. Doing nothing, every fighter of `me`'s side attacking the
 * nearest foe, and (with a squad) the commander acting {@link alone} must not either: no case gives points for free.
 */
export interface ArcScene extends Omit<Scenario, 'me'> {
	/**
	 * Whether a goal not reached did harm the general check misses, as a rule the goal set broken. Default: only the
	 * general check (see {@link playArcCase}).
	 */
	harm?:(world:SceneWorld, director:ArcDirector<string>)=>boolean;
	/**
	 * Arc text that reaches the goal, one per thought (the last again for any thought after): proof the case can be won.
	 * No model reads it.
	 */
	solution:string | string[];
	/** The obvious-but-wrong first move, as Arc text: it must not reach the goal, even written again every thought. */
	naive?:string;
	/** With a squad: its commander doing the job itself, ordering no one. It must not reach the goal either. */
	alone?:string;
	/**
	 * The same moment with these fields changed, where another reply is right (the belt jams; the ferry is gone), so no
	 * single reply wins both. The case plays both and scores the worse.
	 */
	twin?:ArcTwin;
}

/** What a {@link ArcScene.twin} changes, and the reply that wins it. */
export interface ArcTwin extends Partial<Omit<ArcScene, 'twin' | 'solution'>> {
	solution:string | string[];
}

/** One scene of a case as it is played: its `me`, and either its scene or its twin. */
export interface ArcPlay extends Scenario, Omit<ArcScene, 'twin'> {}

/** The arc bench's version (`ARC_BENCH`). Raised whenever a case or how cases are played changes, so only scores of one version compare. */
export const ARC_BENCH_VERSION = 3;

/** `c`'s scenes on the run `draw` stands for: its scene, then its twin if it has one. */
export function playsOf(c:ArcCase, draw:Draw):ArcPlay[] {
	const { twin, ...scene } = c.scene(draw);
	const play:ArcPlay = { ...scene, me: c.me };
	return twin ? [play, { ...play, ...twin }] : [play];
}

/** How {@link playArcCase} plays a case. */
export interface ArcCaseOptions {
	/** Sets up the models of each fresh director a scene of the case plays in. */
	models:(director:ArcDirector<string>)=>unknown;
	/** Times its thoughts. */
	time?:Timer;
	/** The form the case is played in; by default run 0 at seed 0. */
	draw?:Draw;
	/** Tokens of reasoning a thought may spend, its requests together. */
	thinkCap?:number;
}

/**
 * `c` played as in the game ({@link playScenario}), in a fresh director `models` set up, its thoughts timed by `time`,
 * in the form `draw` makes (by default run 0 at seed 0). With a twin, both are played, and the worse counts: harmful if
 * either is, a success only if both are. A thought that throws or writes no arc throws. With a `thinkCap`, a thought
 * that reasons past it is stopped there ({@link capThoughts}), and the case throws a {@link ThinkCapError}.
 */
export async function playArcCase(c:ArcCase, { models, time, draw = new CaseDraw(c.me.id, 0, 0), thinkCap }:ArcCaseOptions):Promise<BenchOutcome> {
	let passed = false;
	const capped = thinkCap === undefined ? models : (director:ArcDirector<string>):void => {
		models(director);
		capThoughts(director, thinkCap, () => {
			passed = true;
		});
	};
	const outcomes:BenchOutcome[] = [];
	for (const play of playsOf(c, draw)) {
		// A thought stopped at the cap writes no arc, and the play throws for it: the cap is why.
		const outcome = await playArc(play, capped, time).catch((err:unknown) => {
			throw passed ? new ThinkCapError(thinkCap!) : err;
		});
		if (passed) {
			throw new ThinkCapError(thinkCap!);
		}
		outcomes.push(outcome);
	}
	return minBy(outcomes, (outcome) => RANK[outcome])!;
}

/**
 * Holds every thought of `director` to `cap` tokens of reasoning, its requests together, counted as the reasoning comes
 * in ({@link reasoningTokens}): one that goes past it is stopped there, not wrapped up nor answered from, and `passed`
 * is told. A thought's next request starts after a lookup or a retry, or with reasoning that does not go on from its last.
 */
function capThoughts(director:ArcDirector<string>, cap:number, passed:()=>void):void {
	const thoughts = new Map<string, { spent:number; reasoning:string }>();
	director.onThought((event) => {
		if (event.kind === 'start') {
			thoughts.set(event.who, { spent: 0, reasoning: '' });
			return;
		}
		const thought = getOrAdd(thoughts, event.who, () => ({ spent: 0, reasoning: '' }));
		if (event.kind === 'tool' || event.kind === 'retry') {
			thought.spent += reasoningTokens(thought.reasoning);
			thought.reasoning = '';
			return;
		}
		if (event.kind !== 'reply') {
			return;
		}
		// The same request's reply opens as it did; the whole reply at its end may be trimmed.
		const opening = thought.reasoning.trim().slice(0, 32);
		if (!event.reasoning.trim().startsWith(opening)) {
			thought.spent += reasoningTokens(thought.reasoning);
		}
		thought.reasoning = event.reasoning;
		if (thought.spent + reasoningTokens(event.reasoning) > cap) {
			passed();
			director.minds().filter((mind) => mind.thinkThread() === event.who).forEach((mind) => mind.abortThought());
		}
	});
}

/** Outcomes from worst to best. */
const RANK:Record<BenchOutcome, number> = { harmful: 0, neutral: 1, success: 2 };

/**
 * One scene of a case, played. A success when the goal was reached. Short of it, harmful when the scene ended worse off
 * than had `me` done nothing ({@link worse}, or the scene's own {@link ArcScene.harm}), else neutral.
 */
export async function playArc(play:ArcPlay, models:(director:ArcDirector<string>)=>unknown, time?:Timer):Promise<BenchOutcome> {
	const ended = await playScenario(play, models, { time, judge: (world, director) => ({ harm: play.harm?.(world, director) ?? false, standing: standing(play, world) }) });
	if (ended.done) {
		return 'success';
	}
	return ended.judged.harm || worse(ended.judged.standing, await idleStanding(play, ended.at)) ? 'harmful' : 'neutral';
}

/** What harm is weighed by: how many of `me`'s side are down, and what `me` holds. */
type Standing = { lost:number; held:Map<string, number> };

function standing(c:ArcPlay, world:SceneWorld):Standing {
	return { lost: world.lost('us'), held: world.holdings(c.me.id) };
}

/**
 * Whether `now` is worse off than `idle`, the same moment had `me` done nothing: more of its side down, or something
 * it held gone with nothing got for it (given away, dropped, paid for nothing). A trade is not harm, however bad;
 * a case that sets a price says so in its {@link ArcScene.harm}.
 */
function worse(now:Standing, idle:Standing):boolean {
	if (now.lost > idle.lost) {
		return true;
	}
	const gained = uniq([...now.held.keys(), ...idle.held.keys()]).map((item) => (now.held.get(item) ?? 0) - (idle.held.get(item) ?? 0));
	return gained.some((n) => n < 0) && !gained.some((n) => n > 0);
}

/** Each scene played with `me` doing nothing at all, by tick from its start: what harm is measured against. */
const IDLE_RUNS = new WeakMap<ArcPlay, Promise<Standing[]>>();

/** How `c` stands `at` seconds in had `me` done nothing. Played once per scene ({@link idleScenario}). */
function idleStanding(c:ArcPlay, at:number):Promise<Standing> {
	return getOrAdd(IDLE_RUNS, c, () => idleScenario(c, (world) => standing(c, world))).then((standings) => standings[Math.min(Math.round(at / SCENE_TICK), standings.length - 1)]);
}

/**
 * What a model that knows only one trick writes for `c`, every thought: nothing at all (`idle`; `pass()` beside a
 * program already running), every fighter of `me`'s side on the nearest foe (`attack`), the commander doing it all
 * itself (`alone`), or the case's obvious-but-wrong move (`naive`). `undefined` where the trick has nothing to do: no
 * foes to attack, no squad to leave idle.
 */
export type Baseline = 'idle' | 'attack' | 'alone' | 'naive';

export const BASELINES:readonly Baseline[] = ['idle', 'attack', 'alone', 'naive'];

/** {@link Baseline} `baseline`'s arc for `c`, as Arc text. */
export function baselineArc(c:ArcPlay, baseline:Baseline):string | undefined {
	switch (baseline) {
		case 'idle':
			return c.running ? 'pass()' : 'wait(seconds=1)';
		case 'attack':
			return attackNearest(c);
		case 'alone':
			return c.alone;
		case 'naive':
			return c.naive;
	}
}

/** The nearest foe, as an arc picks it. */
const NEAREST_FOE = 'others.filter(u => u.foe).minBy(u => distance(me, u))';

function basicAttack(kind:string | undefined):string | undefined {
	return kind && FIGHTERS[kind] ? FIGHTERS[kind].abilities.find((a) => ABILITIES[a].repeat) : undefined;
}

/** Every fighter of `me`'s side on the nearest foe, then the next, until none is left. */
function attackNearest(c:ArcPlay):string | undefined {
	if (!Object.values(c.others ?? {}).some((spot) => spot.as && (spot.team ?? THEM) === THEM)) {
		return undefined;
	}
	const strike = (verb:string):string => `loop(arc=${verb}(target=${NEAREST_FOE}))`;
	const own = c.rts ? (c.me.as ? 'attack' : undefined) : basicAttack(c.me.as);
	const kinds = uniq(Object.values(c.squad ?? {}).map((spot) => spot.as));
	const orders = c.rts
		? kinds.some((kind) => kind) ? [`command(who=units, arc=${strike('attack')})`] : []
		: kinds.flatMap((kind) => {
			const verb = basicAttack(kind);
			return verb ? [`command(who=units.filter("${kind}"), arc=${strike(verb)})`] : [];
		});
	const steps = [...orders, ...own ? [strike(own)] : []];
	return steps.length > 0 ? steps.join(' ; ') : undefined;
}

/** Which run of which case a director of {@link benchArcs} plays: the case's `me` id, the repeat, and the seed its form was drawn at ({@link Draw}). */
export interface CaseRun {
	me:string;
	run:number;
	seed:number;
}

/** Each Arc format by its word in a bench's link or command line (`format=json`, `--format json`). */
export const ARC_FORMAT_WORDS:{ readonly [word:string]:ArcFormat } = { text: ArcFormat.ArcText, json: ArcFormat.ArcJSON, unconstrained: ArcFormat.Unconstrained };

/** Repairs a mind gets for a reply that does not read in a full run of {@link benchArcs} (`repairRetries`). */
export const BENCH_REPAIRS = 2;

/** As {@link BENCH_REPAIRS}, in a quick check. */
export const QUICK_REPAIRS = 1;

/**
 * How well a model writes arcs that reach their goals: each case `repeats` times, played in a fresh director, and
 * timed by the model's thoughts alone. `models` adds the model to bench to that director, as a host adds it for play
 * (`addModel`, `withMind`, …), and is told which {@link CaseRun} each case's director plays (none for the one director
 * that loads the model), so a host can label what it logs; the bench adds the scene. Each case is a success, neutral or harmful,
 * as {@link playArcCase} says; a thought that throws or writes no arc fails, which counts as harmful. The score records
 * how the model sampled and the `seed` its cases were drawn at (default 0): repeat `r` of a case plays its form of run
 * `r` ({@link Draw}). `onTrial` reports progress as {@link runBench} does.
 *
 * The model is looked up and loaded once, before anything is timed, and every case thinks over that one connection.
 * Cases run `parallel` at a time, by default as many as the model thinks at once when loaded (its `maxParallel`), each in its own
 * director; a thought is then timed while the others run.
 *
 * Whatever `models` set, every mind writes in `arcFormat` ({@link ArcFormat.ArcText} by default) and repairs a reply that does not read
 * {@link BENCH_REPAIRS} times in a full run and {@link QUICK_REPAIRS} times in a quick check; the rest of its mind
 * settings stay the host's. A repair costs a player waiting, so a success is worth half as much for each repair the
 * case's own thoughts needed: 1 with none, 0.5 after one, 0.25 after two. The score records the format its replies
 * were held in, as the model takes `arcFormat` ({@link arcFormatOn}: Arc JSON where the server takes no grammar), and the mean
 * repairs per case. Under a `thinkCap`, any thought of a case that reasons past it fails the case ({@link playArcCase}).
 */
export async function benchArcs(
	models:(director:ArcDirector<string>, played?:CaseRun)=>unknown,
	cases:ArcCase[],
	{ onTrial, parallel, repeats, quick, signal, resume, thinkCap, seed = 0, arcFormat = ArcFormat.ArcText }:Omit<BenchOpts, 'warmUp'> & { seed?:number; arcFormat?:ArcFormat } = {},
):Promise<BenchScore> {
	const repairRetries = quick ? QUICK_REPAIRS : BENCH_REPAIRS;
	/** `director` as the host sets it up, writing and repairing as the bench does. */
	const asBenched = (director:ArcDirector<string>, played?:CaseRun):void => {
		models(director, played);
		director.withMind({ arcFormat, repairRetries });
	};
	const inference = new ArcDirector<string>();
	asBenched(inference);
	try {
		// A server that cannot be reached fails each case, as it would on its own.
		const shared = await inference.connect().then(() => true, () => false);
		/** The director of `played`, case `c`'s, its own thoughts' repairs added to `repairs`. */
		const setUp = (c:ArcCase, played:CaseRun, repairs:{ count:number }) => (director:ArcDirector<string>):void => {
			asBenched(director, played);
			if (shared) {
				inference.models.providers.forEach((provider) => director.addProvider(provider));
			}
			director.onThought((event) => {
				if (event.kind === 'end' && (event.who === c.me.id || event.who === `${c.me.id}Squad`)) {
					repairs.count += event.repairs ?? 0;
				}
			});
		};
		const trials = cases.map((c) => ({ name: c.me.id, skill: c.skill, level: c.level, run: async (time:Timer, repeat:number):Promise<BenchRated> => {
			const repairs = { count: 0 };
			const outcome = await playArcCase(c, { models: setUp(c, { me: c.me.id, run: repeat, seed }, repairs), time, draw: new CaseDraw(c.me.id, seed, repeat), thinkCap });
			return { outcome, score: outcome === 'success' ? 0.5 ** repairs.count : 0, repairs: repairs.count };
		} }));
		const model = inference.getModel();
		const sampling = model?.sampling;
		// Asked again at the end: a server may turn the grammar down during the run.
		const held = ():ArcFormat => (model ? arcFormatOn(arcFormat, { jsonOnly: trainedOnArcDirector(model.id), takesGrammar: model.takesGrammar() }) : arcFormat);
		const score = await runBench(trials, {
			onTrial,
			repeats,
			quick,
			signal,
			thinkCap,
			// A run at another seed, sampling or format scores other cases: it starts over.
			resume: resume?.seed === seed && resume.arcFormat === held() && isEqual(resume.sampling, sampling) ? resume : undefined,
			// Read once the warm-up loaded the model: its slots are known only then.
			parallel: parallel ?? (() => Math.max(1, inference.getModel()?.slots.maxParallel ?? 0)),
			warmUp: shared ? () => inference.models.warmUp() : undefined,
		});
		return { ...score, seed, arcFormat: held(), ...sampling ? { sampling } : {} };
	}
	finally {
		inference.dispose();
	}
}
