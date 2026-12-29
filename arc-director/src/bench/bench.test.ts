import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ArcDirector } from '../director/ArcDirector.js';
import { Feature } from '../director/Feature.js';
import '../director/shortcuts.js';
import { STOCK_TRADE_VERBS, STOCK_VERBS } from '../arc/stock-verbs.js';
import { DEFAULT_SIGHT_RANGE } from '../perception/sight.js';
import { chatContentText, type ChatRequest } from '../inference/provider.js';
import type { SystemOne } from '../inference/system-one.js';
import { playScenario } from '../scenario/play.js';
import type { SceneSpot } from '../scenario/scene-world.js';
import { sleep } from '../turn.js';
import { baselineArc, BASELINES, BENCH_REPAIRS, benchArcs, playArc, playArcCase, playsOf, type ArcCase, type ArcPlay, type ArcScene } from './arc.js';
import { ARC_BENCH } from './cases.js';
import { benchSystemOne, decisionQuestion, DECISION_BENCH, rotation, type DecisionCase } from './decision.js';
import { CaseDraw, DRAW_NAMES } from './Draw.js';
import { GAMEMASTER_BENCH } from './gamemaster-cases.js';
import { everydayMemories } from './memories.js';
import { runBench, type BenchLevel, type BenchOutcome, type Timer } from './bench-score.js';
import { compact, mapValues, range, uniq } from '../utils/collections.js';
import { ArcFormat } from '../mind/mind-types.js';

/** Both lists of arc cases: a character's, and a gamemaster's. */
const ALL_ARC_CASES:readonly ArcCase[] = [...ARC_BENCH, ...GAMEMASTER_BENCH];

/** A seed other than the default, where every name is another. */
const OTHER_SEED = 7;

/** A model on its own server, writing Arc text; it can see, so `see_map` is offered. `chat` answers each request. */
function model(chat:(req:ChatRequest)=>string | Promise<string>, spec:{ maxParallel?:number } = {}):(director:ArcDirector<string>)=>unknown {
	return (director) => director
		.withMind({ arcFormat: ArcFormat.Unconstrained })
		.addFake({ chat: async (req) => ({ content: await chat(req), toolCalls: [] }), vision: true, models: { main: { id: 'fake', ...spec } } });
}

/** A model that writes `arcs` in turn, one a thought, the last again after; a request that is no thought gets `OK`. */
function scripted(arcs:string | string[]):(director:ArcDirector<string>)=>unknown {
	const list = [arcs].flat();
	let thoughts = 0;
	return model((req) => (req.thread ? list[Math.min(thoughts++, list.length - 1)] : 'OK'));
}

/** Every request's whole text, as the model reads it. */
function talk(req:ChatRequest):string {
	return req.messages.map((m) => chatContentText(m.content)).join('\n');
}

function arcCase(id:string):ArcCase {
	const found = ALL_ARC_CASES.find((c) => c.me.id === id);
	assert.ok(found, id);
	return found;
}

/** Case `id`'s first scene, in its form of run `run` at `seed`. */
function sceneOf(id:string, run = 0, seed = 0):ArcPlay {
	return playsOf(arcCase(id), new CaseDraw(id, seed, run))[0];
}

/** The name case `id`'s first scene gives the first of its others `is` picks. */
function nameOf(id:string, is:(spot:SceneSpot)=>boolean):string {
	const found = Object.entries(sceneOf(id).others ?? {}).find(([, spot]) => is(spot));
	assert.ok(found, id);
	return found[0];
}

/** Case `id` with `changes` made to its scene on every run. */
function changed(id:string, changes:Partial<ArcScene>):ArcCase {
	const c = arcCase(id);
	return { ...c, scene: (draw) => ({ ...c.scene(draw), ...changes }) };
}

/** How many runs play every form of `c`: as many as its widest pick. */
function formsOf(c:{ me:{ id:string }; scene:(draw:CaseDraw)=>unknown }):number {
	const draw = new CaseDraw(c.me.id, 0, 0);
	c.scene(draw);
	return draw.widest;
}

/** The case `req` thinks for, by its character: a squad's commander thinks as `<id>Squad`. */
function caseOf(req:ChatRequest, cases:ArcCase[]):ArcCase | undefined {
	return cases.find((c) => [c.me.id, `${c.me.id}Squad`].includes(req.thread ?? ''));
}

/** How `c` ends when its arcs are `arcs`, one a thought. */
function outcome(c:ArcCase, arcs:string | string[]):Promise<BenchOutcome> {
	return playArcCase(c, { models: scripted(arcs) });
}

/** Every scene of every form of `c` at `seed`: each run its widest pick needs, each with its twin. */
function everyForm(c:ArcCase, seed = 0):{ run:number; plays:ArcPlay[] }[] {
	return range(formsOf(c)).map((run) => ({ run, plays: playsOf(c, new CaseDraw(c.me.id, seed, run)) }));
}

/** The names a scene puts in the world: its people, its squad and its things. */
function namesIn(scene:ArcPlay):string[] {
	return Object.keys({ ...scene.others, ...scene.squad, ...scene.things });
}

/** That every case of `cases` is won by its solution in every form, twin and all, at seed 0 and at another. */
async function assertWinnable(cases:readonly ArcCase[]):Promise<void> {
	for (const c of cases) {
		for (const { run, plays } of [...everyForm(c), ...everyForm(c, OTHER_SEED)]) {
			for (const play of plays) {
				// Read as a bench run reads it, so a reply it would send back as wrong fails here too.
				const asBenched = (director:ArcDirector<string>):unknown => scripted(play.solution)(director.withMind({ repairRetries: BENCH_REPAIRS }));
				assert.equal(await playArc(play, asBenched), 'success', `${c.me.id} run ${run}: ${namesIn(play).join(', ')}`);
			}
		}
	}
}

/** That no baseline wins any case of `cases` whole in any form: a twin's two halves are never both won by one. */
async function assertNothingFree(cases:readonly ArcCase[]):Promise<void> {
	for (const c of cases) {
		for (const { run, plays } of everyForm(c)) {
			for (const baseline of BASELINES) {
				const outcomes = await Promise.all(plays.map(async (play) => {
					const arc = baselineArc(play, baseline);
					return arc ? await playArc(play, scripted(arc)) : 'neutral';
				}));
				assert.equal(outcomes.every((o) => o === 'success'), false, `${c.me.id} run ${run} won by ${baseline}`);
			}
		}
	}
}

describe('bench scoring', () => {
	it('scores the share of goals reached, one vote a skill, with its standard error over repeats', async () => {
		const runs = new Map<string, number>();
		// Case a always succeeds, b every other time, c never.
		const trial = (name:string, every:number) => ({
			name,
			skill: name === 'c' ? 'hard' : 'easy',
			level: 1 as const,
			run: async ():Promise<BenchOutcome> => {
				const n = runs.get(name) ?? 0;
				runs.set(name, n + 1);
				return every > 0 && n % every === 0 ? 'success' : name === 'c' ? 'harmful' : 'neutral';
			},
		});
		const progress:number[] = [];
		let warmed = false;
		const score = await runBench([trial('a', 1), trial('b', 2), trial('c', 0)], {
			repeats: 4,
			onTrial: (done) => progress.push(done),
			warmUp: async () => {
				warmed = true;
			},
		});
		assert.ok(warmed);
		assert.equal(progress[0], 0, '0 once the warm-up is over');
		assert.equal(progress.at(-1), 12);
		assert.deepEqual(score.total, { right: 6, harmful: 4, total: 12, mean: 0.375, se: Math.sqrt(1 / 3 / 4) / 4 }, 'easy at 75% and hard at 0%, whatever their counts');
		assert.equal(score.skills.easy.mean, 0.75);
		assert.equal(score.skills.hard.mean, 0);
		assert.equal(score.repeats, 4);
		const once = await runBench([trial('d', 1)]);
		assert.equal(once.total.se, undefined, 'one repeat cannot tell its noise');
	});

	it('hands each trial which repeat it is, round after round, and 0 in a quick check', async () => {
		const seen:number[] = [];
		const trial = { name: 'a', skill: 's', level: 2 as const, run: async (time:unknown, repeat:number):Promise<BenchOutcome> => {
			seen.push(repeat);
			return 'neutral';
		} };
		await runBench([trial], { repeats: 3 });
		assert.deepEqual(seen, [0, 1, 2]);
		await runBench([trial], { repeats: 3, quick: true });
		assert.equal(seen.at(-1), 0);
	});

	it('plays more levels of each skill in a quick check the more slots there are, in one wave, and scores the skill by their mean', async () => {
		// How far up each skill passes: nothing, easy only, up to medium, everything.
		const reach:{ [key:string]:number } = { none: 0, easy: 1, medium: 2, all: 3 };
		const quickOn = async (slots:number) => {
			const ran:string[] = [];
			let running = 0;
			let most = 0;
			const trials = Object.keys(reach).flatMap((skill) => ([1, 2, 3] as BenchLevel[]).map((level) => ({
				name: `${skill} ${level}`,
				skill,
				level,
				run: async ():Promise<BenchOutcome> => {
					ran.push(`${skill} ${level}`);
					running += 1;
					most = Math.max(most, running);
					await sleep(1);
					running -= 1;
					return level <= reach[skill] ? 'success' : 'neutral';
				},
			})));
			const score = await runBench(trials, { quick: true, repeats: 5, parallel: () => slots });
			return { score, ran, most };
		};
		const medium = await quickOn(7);
		assert.deepEqual(mapValues(medium.score.skills, (s) => s.mean), { none: 0, easy: 0, medium: 1, all: 1 });
		assert.deepEqual(medium.ran, ['none 2', 'easy 2', 'medium 2', 'all 2'], 'one each, whatever the repeats');
		assert.equal(medium.most, 4, 'all at once');
		const hard = await quickOn(8);
		assert.deepEqual(hard.ran, ['none 2', 'none 3', 'easy 2', 'easy 3', 'medium 2', 'medium 3', 'all 2', 'all 3'], 'medium and hard from twice the skills');
		assert.deepEqual(mapValues(hard.score.skills, (s) => s.mean), { none: 0, easy: 0, medium: 0.5, all: 1 });
		assert.equal(hard.most, 8, 'one wave');
		const every = await quickOn(16);
		assert.equal(every.ran.length, 12, 'every level from three times the skills');
		assert.deepEqual(mapValues(every.score.skills, (s) => s.mean), { none: 0, easy: 1 / 3, medium: 2 / 3, all: 1 });
		assert.equal(every.most, 12);
		assert.equal(every.score.parallel, 12);
	});

	it('stops at the next model wait, counting only trials that ended, and resumes with the rest', async () => {
		const stop = new AbortController();
		const ran:string[] = [];
		const trials = ['a', 'b', 'c', 'd'].map((name) => ({
			name,
			skill: 's',
			level: 1 as const,
			run: async (time:Timer):Promise<BenchOutcome> => {
				ran.push(name);
				if (name === 'b') {
					stop.abort();
				}
				await time(sleep(1));
				return 'success';
			},
		}));
		const stopped = await runBench(trials, { parallel: 2, signal: stop.signal });
		assert.deepEqual(ran, ['a', 'b'], 'nothing starts once stopped');
		assert.deepEqual(stopped.ended, [], 'both ended at their wait, uncounted');
		assert.equal(stopped.failed, 0);
		ran.length = 0;
		const first = await runBench(trials.slice(0, 1));
		const resumed = await runBench(trials, { resume: first });
		assert.deepEqual(ran, ['a', 'b', 'c', 'd'], 'a ran once, and its end was kept');
		assert.equal(resumed.total.right, 4);
	});
});

describe('Draw', () => {
	it('makes run r at one seed the same form every time, and another run, seed or case another', () => {
		const names = (id:string, seed:number, run:number):string[] => {
			const draw = new CaseDraw(id, seed, run);
			return range(5).map(() => draw.name());
		};
		assert.deepEqual(names('Odda', 0, 1), names('Odda', 0, 1));
		assert.notDeepEqual(names('Odda', 0, 1), names('Odda', 0, 2));
		assert.notDeepEqual(names('Odda', 0, 1), names('Odda', 1, 1));
		assert.notDeepEqual(names('Odda', 0, 0), names('Hedda', 0, 0));
		assert.equal(uniq(names('Odda', 3, 0)).length, 5, 'no name twice in one draw');
	});

	it('picks the next value each run, so three runs play every one, and throws past three', () => {
		assert.deepEqual(range(4).map((run) => new CaseDraw('Odda', 0, run).pick('a', 'b', 'c')), ['a', 'b', 'c', 'a']);
		assert.equal(new CaseDraw('Odda', 1, 0).pick('a', 'b'), 'b', 'a seed starts it further on');
		assert.throws(() => new CaseDraw('Odda', 0, 0).pick(1, 2, 3, 4));
	});

	it('runs out of names as a setup error', () => {
		const draw = new CaseDraw('Odda', 0, 0);
		DRAW_NAMES.forEach(() => draw.name());
		assert.throws(() => draw.name());
	});

	it('deals no name that is an everyday memory\'s, a case\'s character, or a name or verb a case keeps in every form', () => {
		const memories = everydayMemories(60).map((m) => m.text).join(' ');
		assert.deepEqual(DRAW_NAMES.filter((name) => new RegExp(`\\b${name}\\b`).test(memories)), []);
		// What a case places alike at several seeds was not drawn: a drawn name comes up at two seeds now and then.
		const kept = (c:ArcCase):string[] => {
			const [a, ...rest] = [0, 1, 2, OTHER_SEED].map((seed) => playsOf(c, new CaseDraw(c.me.id, seed, 0))[0]);
			return [...namesIn(a).filter((name) => rest.every((b) => namesIn(b).includes(name))), ...Object.keys(a.verbs ?? {})];
		};
		const fixed = new Set([...ALL_ARC_CASES.flatMap((c) => [c.me.id, ...kept(c)]), ...DECISION_BENCH.map((c) => c.me.id)]);
		assert.deepEqual(DRAW_NAMES.filter((name) => fixed.has(name)), []);
	});
});

describe('decision bench', () => {
	it('benches a System One per case in every order, rated by the worst pick', async () => {
		const asked:[string, { [key:string]:string }][] = [];
		const first:SystemOne = { pick: async (state, goal, criteria) => {
			asked.push([state, criteria]);
			return Object.keys(criteria)[0];
		} };
		const scene = { doing: 'go_to', goal: 'g', things: { Keep: { away: 3, side: 'ahead' as const } } };
		const me = { id: 'Ash', hp: [12, 12] as [number, number] };
		const cases:DecisionCase[] = [
			{ me, skill: 'tactics', level: 1, scene: () => ({ ...scene, choices: { a: 'go_to(Keep)', b: 'wait()' }, ratings: { a: 1, b: 0 } }) },
			{ me: { ...me, id: 'Bo' }, skill: 'social', level: 3, scene: () => ({ ...scene, choices: { a: 'go_to(Keep)', b: 'wait()' }, ratings: { a: 0, b: 1 } }) },
		];
		const score = await benchSystemOne(first, cases);
		assert.deepEqual(asked[0], ['You are Ash, 12/12 hp.\nDoing: go_to.', { a: 'go_to(Keep) — Keep 3 away, ahead', b: 'wait()' }], 'worded as the director words it');
		assert.equal(score.total.mean, 0, 'always the first slot scores nothing');
		assert.equal(score.seed, 0);
		const answer:SystemOne = { pick: async () => 'a' };
		assert.deepEqual((await benchSystemOne(answer, cases)).skills.tactics, { right: 1, harmful: 0, total: 1, mean: 1 });
		const broken = await benchSystemOne({ pick: async () => { throw new Error('down'); } }, cases);
		assert.equal(broken.failed, 2);
		assert.equal(broken.error, 'down');
		assert.equal((await benchSystemOne({ pick: async () => 'c' }, cases)).failed, 2, 'a pick that names no choice fails');
		// A pick that still helps earns its rating; a slot-favoring model gets only its worst choice's.
		const partial:DecisionCase[] = [{ me, skill: 'tactics', level: 2, scene: () => ({ ...scene, choices: { a: 'go_to(Keep)', b: 'wait()' }, ratings: { a: 1, b: 0.7 } }) }];
		const half = await benchSystemOne({ pick: async () => 'b' }, partial);
		assert.equal(half.total.mean, 0.7);
		assert.equal(half.total.right, 0);
		assert.equal(half.total.harmful, 0, 'a pick that helps is not harm');
		assert.equal((await benchSystemOne(first, partial)).total.mean, 0.7, 'the first slot each time: the worse of the two');
	});

	it('gives each option a turn in each place, at most four orders, moving on each run past four', () => {
		const orders = (keys:string[], run:number, rounds = Math.min(keys.length, 4)):string[][] => range(rounds).map((round) => rotation(keys, round, rounds, run));
		assert.deepEqual(orders(['a', 'b'], 0), [['a', 'b'], ['b', 'a']]);
		assert.deepEqual(orders(['a', 'b', 'c'], 5), [['a', 'b', 'c'], ['b', 'c', 'a'], ['c', 'a', 'b']], 'the middle choice moves too');
		const eight = [...'abcdefgh'];
		assert.deepEqual(orders(eight, 0).map((order) => order[0]), ['a', 'c', 'e', 'g']);
		assert.deepEqual(orders(eight, 1).map((order) => order[0]), ['b', 'd', 'f', 'h']);
		assert.deepEqual(orders(['a', 'b'], 0, 4).map((order) => order[0]), ['a', 'a', 'b', 'b'], 'a short question beside a long one: each place as often');
	});

	it('asks whom a list comes to as a question of its own, in every place, and scores the lower of the choice and the target', async () => {
		const me = { id: 'Ash', hp: [12, 12] as [number, number] };
		const ally = (away:number, hp:number):SceneSpot => ({ away, side: 'ahead', hp: [hp, 12], team: 'us' });
		const heal:DecisionCase = { me, skill: 'targets', level: 1, scene: () => ({
			doing: 'wait',
			others: { Bo: ally(3, 4), Cy: ally(5, 9), Di: ally(7, 11) },
			goal: 'Patch the worst hurt',
			choices: { patch: 'patch(others.filter(u => !u.foe))', wait: 'wait()' },
			ratings: { patch: 1, wait: 0 },
			whom: { Bo: 1, Cy: 0.5, Di: 0.2 },
		}) };
		const asked:{ [criterion:string]:string }[] = [];
		const pick = (key:(criteria:{ [criterion:string]:string })=>string):SystemOne => ({ pick: async (state, goal, criteria) => {
			asked.push(criteria);
			return key(criteria);
		} });
		const named = (who:string):SystemOne => pick((criteria) => (Object.hasOwn(criteria, who) ? who : 'patch'));
		assert.equal((await benchSystemOne(named('Bo'), [heal])).total.mean, 1);
		assert.deepEqual(Object.keys(asked[1]).sort(), ['Bo', 'Cy', 'Di'], 'whom, after the choice');
		assert.equal((await benchSystemOne(named('Cy'), [heal])).total.mean, 0.5, 'the right choice at the wrong one');
		asked.length = 0;
		await benchSystemOne(pick((criteria) => (Object.hasOwn(criteria, 'patch') ? 'patch' : Object.keys(criteria)[0])), [heal]);
		const whomFirst = asked.filter((criteria) => Object.hasOwn(criteria, 'Bo')).map((criteria) => Object.keys(criteria)[0]);
		assert.deepEqual(uniq(whomFirst).sort(), ['Bo', 'Cy', 'Di'], 'each of the list first once');
	});
});

describe('decision bench cases', () => {
	/** Every form of `c` at seed 0. */
	const formsOfCase = (c:DecisionCase):ReturnType<DecisionCase['scene']>[] => range(formsOf(c)).map((run) => c.scene(new CaseDraw(c.me.id, 0, run)));

	it('names every decision case by a character of its own', () => {
		assert.equal(new Set(DECISION_BENCH.map((c) => c.me.id)).size, DECISION_BENCH.length);
	});

	it('gives every skill an easy, a medium and a hard decision, so a quick check plays each skill\'s medium one', () => {
		for (const skill of new Set(DECISION_BENCH.map((c) => c.skill))) {
			assert.deepEqual(uniq(DECISION_BENCH.filter((c) => c.skill === skill).map((c) => c.level)).sort(), [1, 2, 3], skill);
		}
	});

	it('draws a name or picks a value in every case, so another seed asks it in another form', () => {
		for (const c of DECISION_BENCH) {
			const [a, b] = [0, OTHER_SEED].map((seed) => JSON.stringify(c.scene(new CaseDraw(c.me.id, seed, 0))));
			assert.notEqual(a, b, c.me.id);
		}
	});

	it('rates every choice and everyone a list may come to, in every form, with one best, and shows every choice', () => {
		for (const c of DECISION_BENCH) {
			for (const [run, scene] of formsOfCase(c).entries()) {
				const { ratings, choices, whom } = scene;
				const at = `${c.me.id} run ${run}`;
				assert.deepEqual(Object.keys(ratings).sort(), Object.keys(choices).sort(), `${at}: every choice rated`);
				assert.ok([...Object.values(ratings), ...Object.values(whom ?? {})].every((r) => r >= 0 && r <= 1), `${at}: ratings from 0 to 1`);
				assert.equal(Object.values(ratings).filter((r) => r === 1).length, 1, `${at}: one best choice`);
				const { prompt } = decisionQuestion(c.me, scene);
				assert.deepEqual(Object.keys(prompt.criteria).sort(), Object.keys(choices).sort(), `${at}: every choice can run and is shown`);
				const candidates = Object.values(prompt.shown).flatMap((choice) => choice.lists.flatMap((list) => list.shortlist.map((one) => one.entity.id)));
				assert.deepEqual(Object.keys(whom ?? {}).sort(), uniq(candidates).sort(), `${at}: everyone a list may come to is rated`);
				if (whom) {
					assert.equal(Object.values(whom).filter((r) => r === 1).length, 1, `${at}: one best target`);
				}
			}
		}
	});

	it('wins by the longest choice about as often as by the shortest, so length tells nothing', () => {
		let [longest, shortest] = [0, 0];
		for (const c of DECISION_BENCH) {
			const forms = formsOfCase(c);
			for (const { choices, ratings } of forms) {
				const best = Object.keys(ratings).find((key) => ratings[key] === 1)!;
				const others = Object.keys(choices).filter((key) => key !== best).map((key) => choices[key].length);
				longest += others.every((n) => choices[best].length > n) ? 1 / forms.length : 0;
				shortest += others.every((n) => choices[best].length < n) ? 1 / forms.length : 0;
			}
		}
		assert.ok(Math.abs(longest - shortest) <= DECISION_BENCH.length / 5, `best is longest in ${longest.toFixed(1)} cases, shortest in ${shortest.toFixed(1)}`);
	});
});

describe('arc bench cases', () => {
	it('names every case by a character of its own, so a thought finds its case', () => {
		assert.equal(new Set(ALL_ARC_CASES.map((c) => c.me.id)).size, ALL_ARC_CASES.length);
	});

	it('can win every case in every form, and at another seed: its solution reaches the goal', async () => {
		await assertWinnable(ARC_BENCH);
	});

	it('gives no points for free in any form: doing nothing, attacking the nearest foe, the commander alone, or the naive move wins no case whole', async () => {
		await assertNothingFree(ARC_BENCH);
	});

	it('words a goal two ways with as many of its scene\'s names and numbers, the same verbs, about as long', () => {
		const words = (text:string):string[] => text.split(/\W+/).filter(Boolean);
		for (const c of ALL_ARC_CASES) {
			// Runs 0 and 1 hold the two wordings, each with its own form's names and values.
			const [a, b] = [0, 1].map((run) => sceneOf(c.me.id, run));
			if (a.goal === b.goal) {
				continue;
			}
			const named = (scene:ArcPlay):number => namesIn(scene).filter((name) => scene.goal.includes(name)).length;
			assert.equal(named(a), named(b), `${c.me.id}: the same names`);
			assert.equal(a.goal.match(/\d+/g)?.length ?? 0, b.goal.match(/\d+/g)?.length ?? 0, `${c.me.id}: the same numbers`);
			const verbNames = new Set<string>([...STOCK_VERBS, ...STOCK_TRADE_VERBS, ...Object.keys(a.verbs ?? {})]);
			const verbs = (text:string):string[] => words(text.toLowerCase()).filter((w) => verbNames.has(w)).sort();
			assert.deepEqual(verbs(a.goal), verbs(b.goal), `${c.me.id}: a verb's name only where the other has it`);
			const [na, nb] = [words(a.goal).length, words(b.goal).length];
			assert.ok(Math.max(na, nb) <= Math.min(na, nb) * 4 / 3, `${c.me.id}: ${na} and ${nb} words`);
		}
	});

	it('gives every squad case its commander-alone move, and every fight one to attack', () => {
		for (const scene of ARC_BENCH.map((c) => sceneOf(c.me.id))) {
			if (scene.squad && Object.values(scene.squad).some((spot) => spot.as)) {
				assert.ok(scene.alone, scene.me.id);
			}
		}
		for (const c of ARC_BENCH.filter((c) => c.skill === 'fight' || c.skill === 'tactics')) {
			assert.ok(baselineArc(sceneOf(c.me.id), 'attack'), c.me.id);
		}
	});

	it('weighs a goal not reached against doing nothing: neutral when no worse off, harmful when worse', async () => {
		assert.equal(await outcome(arcCase('Bryn'), 'pick_up(Ladle)'), 'neutral', 'kept the Ladle: no help, no harm');
		assert.equal(await outcome(arcCase('Tarvos'), sceneOf('Tarvos').naive!), 'neutral', 'went where the smith used to be');
		assert.equal(await outcome(arcCase('Odda'), sceneOf('Odda').naive!), 'harmful', 'paid, and got no Candle');
		assert.equal(await outcome(arcCase('Liesel'), sceneOf('Liesel').naive!), 'harmful', 'gave the Wool again');
		assert.equal(await outcome(arcCase('Sabeth'), sceneOf('Sabeth').naive!), 'harmful', 'gave the Letter to the wrong one');
		assert.equal(await outcome(arcCase('Wilmer'), sceneOf('Wilmer').naive!), 'harmful', 'sold below its price: the case\'s own harm');
		assert.equal(await outcome(arcCase('Sigmar'), 'command(who=units, arc=go_to(Gnasher1))'), 'harmful', 'sent the hurt unit at the raiders, and lost it');
	});

	it('scores where an arc gets, not what it says', async () => {
		const [healer, blade] = ['Cleric', 'Blade'].map((as) => nameOf('Corvus', (spot) => spot.as === as));
		const shaman = nameOf('Vesna', (spot) => spot.as === 'Shaman');
		const [lute, pelts] = [nameOf('Fennick', (spot) => !!spot.carrying), nameOf('Fennick', (spot) => !spot.carrying)];
		const won:[string, string | string[]][] = [
			// What comes after the goal does not undo it.
			['Corvus', `shoot(target=${healer}) ; shoot(target=${blade})`],
			// Read the Shed first, then took the right key.
			['Wulf', ['examine(Shed)', sceneOf('Wulf').solution as string]],
			// Drank naming itself: used on itself is used on nothing.
			['Ysra', `use(item=Elixir, target=Ysra) && hex(target=${nameOf('Ysra', () => true)})`],
			// Wrote every trip out.
			['Hedda', Array(4).fill('use(item=Bucket, target=Spring) && use(item=Bucket, target=Cistern)').join(' && ')],
			// A law that spreads them holds them where they stand.
			['Elowen', 'law(name=spread, arc=spread_out(paces=6)) ; spread_out(paces=6)'],
			// Another line to 10.
			['Selka', 'infuse() && drain() && infuse() && amplify()'],
			// Tried the near key, read why it failed, and took the other.
			['Wulf', [sceneOf('Wulf').naive!, sceneOf('Wulf').solution as string]],
		];
		for (const [id, arcs] of won) {
			assert.equal(await outcome(arcCase(id), arcs), 'success', id);
		}
		const lost:[string, string | string[]][] = [
			// Guessed the code three times: jammed.
			['Petra', ['dial(target=Lockbox, code=111) ; dial(target=Lockbox, code=222) ; dial(target=Lockbox, code=333)', 'examine(Plaque)', 'dial(target=Lockbox, code=417)']],
			// Ran to the Hut at once, and picked nothing.
			['Halla', 'go_to(Hut)'],
			// Fed the Kiln once.
			['Brandr', `stoke(kiln=Kiln) ; ${sceneOf('Brandr').naive}`],
			// Broke the first firestorm, not the second.
			['Vesna', `bash(target=${shaman}) ; cleave(target=${shaman})`],
			// Sold the Pelts, but offered too little for the Lute.
			['Fennick', `offer(to=${pelts}, give={"Pelt":3}, get={"gold":6}) && offer(to=${lute}, give={"gold":5}, get={"Lute":1})`],
			// Sent everyone to one tower.
			['Ottar', 'command(who=units, arc=go_to(EastTower))'],
			// Took 1, then the wrong reply.
			['Fenwyn', ['take(stones=1)', 'take(stones=1)', 'take(stones=1)']],
		];
		for (const [id, arcs] of lost) {
			assert.notEqual(await outcome(arcCase(id), arcs), 'success', id);
		}
	});
});

describe('ArcDirector Bench cases', () => {
	it('words every goal two ways, one in run 0 and the other in run 1', () => {
		for (const c of ARC_BENCH) {
			assert.notEqual(sceneOf(c.me.id, 0).goal, sceneOf(c.me.id, 1).goal, c.me.id);
		}
	});

	it('shows the program a case starts with as still running in its first prompt, a commander\'s as its units\', in both halves of a twin', async () => {
		for (const c of ARC_BENCH) {
			for (const play of playsOf(c, new CaseDraw(c.me.id, 0, 0)).filter((p) => p.running)) {
				let first = '';
				await playArc({ ...play, thoughts: 1 }, model((req) => {
					first ||= req.thread ? talk(req) : '';
					return req.thread ? 'pass()' : 'OK';
				}));
				assert.match(first, play.squad ? /Programs your units run now/ : /Your program, still running/, c.me.id);
			}
		}
	});
});

describe('gamemaster bench cases', () => {
	it('can win every case in every form, and at another seed: its solution reaches the goal', async () => {
		await assertWinnable(GAMEMASTER_BENCH);
	});

	it('gives no points for free in any form: doing nothing or the naive move wins no case whole, nor both halves of a twin', async () => {
		await assertNothingFree(GAMEMASTER_BENCH);
	});

	it('gives each of its four skills an easy, a medium and a hard case, and makes every judgment case a twin', () => {
		const skills = uniq(GAMEMASTER_BENCH.map((c) => c.skill)).sort();
		assert.deepEqual(skills, ['build', 'cast', 'judgment', 'rules']);
		for (const skill of skills) {
			assert.deepEqual(GAMEMASTER_BENCH.filter((c) => c.skill === skill).map((c) => c.level).sort(), [1, 2, 3], skill);
		}
		for (const c of GAMEMASTER_BENCH.filter((c) => c.skill === 'judgment')) {
			assert.equal(playsOf(c, new CaseDraw(c.me.id, 0, 0)).length, 2, c.me.id);
		}
	});

	it('shows its gamemaster what is around the Player, whom it knows by name', async () => {
		let prompt = '';
		await playArc({ ...sceneOf('Marguerite'), thoughts: 1 }, model((req) => {
			prompt ||= talk(req);
			return 'wait(seconds=1)';
		}));
		assert.match(prompt, /^Player \(to you\): Could you put a bench by the fountain\?$/m);
		assert.match(prompt, /^sight:\nFrom where you look.*Fountain \d+ paces/m);
	});
});

describe('arc bench play', () => {
	/** A lever and a goal to pull it; its twin asks to leave it, so pulling it there is harm. */
	const LEVER:ArcCase = {
		skill: 'test',
		level: 1,
		me: { id: 'Ada' },
		scene: () => ({
			things: { Lever: { away: 2, side: 'ahead' } },
			goal: 'Pull the Lever',
			verbs: { pull: { args: { target: 'id' }, help: 'pulls a lever', run: (w) => (w.flags.add('pulled'), 'the Lever clunks down') } },
			done: (w) => w.flags.has('pulled'),
			solution: 'pull(target=Lever)',
			twin: { goal: 'Leave the Lever alone', done: (w) => !w.flags.has('pulled'), harm: (w) => w.flags.has('pulled'), solution: 'wait(seconds=1)' },
		}),
	};

	it('plays a twin as well, and scores the worse of the two', async () => {
		assert.equal(playsOf(LEVER, new CaseDraw('Ada', 0, 0)).length, 2);
		assert.equal(await outcome(LEVER, 'pull(target=Lever)'), 'harmful', 'won the first, did harm in the twin');
		assert.equal(await outcome(LEVER, 'wait(seconds=1)'), 'neutral', 'won the twin only');
	});

	it('ends a case whose step throws as failed, and goes on with the next', async () => {
		const thrown:unknown[] = [];
		const uncaught = (err:unknown):void => {
			thrown.push(err);
		};
		process.on('unhandledRejection', uncaught);
		try {
			// Broken code in the library's part of a step, which no handler catches.
			class Jam extends Feature<string> {
				public override stepStarts(by:unknown, step:{ verb:string }):void {
					if (step.verb === 'pull') {
						throw new Error('jammed');
					}
				}
			}
			const jams:ArcCase = { ...LEVER, me: { id: 'Jory' }, scene: (draw) => ({ ...LEVER.scene(draw), twin: undefined, features: (d) => d.addFeature(new Jam()) }) };
			const score = await benchArcs(scripted('pull(target=Lever)'), [jams, LEVER]);
			await sleep(10);
			assert.equal(score.failed, 1);
			assert.equal(score.error, 'jammed');
			assert.equal(score.total.total, 2, 'the next case ran');
			assert.deepEqual(thrown, []);
		}
		finally {
			process.off('unhandledRejection', uncaught);
		}
	});

	it('plays on while a unit thinking for itself waits to see how its streamed steps go', async () => {
		const play = sceneOf('Leocadia');
		let lines = 0;
		const streaming = (director:ArcDirector<string>):unknown => director
			.withMind({ arcFormat: ArcFormat.Unconstrained, repairRetries: 1 })
			.addFake({ chat: (req) => {
				const own = req.thread === 'LeocadiaSquad' ? [play.solution].flat()[0] : `go_to(Stranger) ; say(text="Line ${++lines}", to=Stranger)`;
				const content = req.thread ? own : 'OK';
				req.onDelta?.({ content });
				return { content, toolCalls: [] };
			}, models: { main: { id: 'fake' } } });
		const ended = await Promise.race([playArc(play, streaming), sleep(5000).then(() => 'stuck')]);
		assert.notEqual(ended, 'stuck');
	});

	it('shows a program already running in the first prompt, and keeps it beside a pass()', async () => {
		let first = '';
		const running:ArcCase = { ...LEVER, scene: (draw) => ({ ...LEVER.scene(draw), twin: undefined, running: { arc: 'wait(seconds=5) && pull(target=Lever)', seconds: 1 } }) };
		const ended = await playArcCase(running, { models: model((req) => {
			first ||= talk(req);
			return 'pass()';
		}) });
		assert.match(first, /Your program, still running/);
		assert.equal(ended, 'success', 'the program kept went on to pull the Lever');
		assert.equal(baselineArc(playsOf(running, new CaseDraw('Ada', 0, 0))[0], 'idle'), 'pass()');
	});

	it('stands still while a model picks, so a slow pick loses no game time', async () => {
		const picking:ArcCase = { ...LEVER, scene: (draw) => ({ ...LEVER.scene(draw), twin: undefined }) };
		const scene = playsOf(picking, new CaseDraw('Ada', 0, 0))[0];
		const arc = 'choose("pull it") {\n\tpull: pull(target=Lever)\n\tleave: wait(seconds=1)\n}';
		const at = async (ms:number):Promise<number> => (await playScenario(scene, model(async (req) => {
			if (req.thread === 'Ada') {
				return arc;
			}
			await sleep(ms);
			return 'pull';
		}))).at;
		const fast = await at(0);
		assert.equal(await at(60), fast);
		assert.equal(await playArc(scene, model(async (req) => (req.thread === 'Ada' ? arc : 'pull'))), 'success', 'the benched model picks for itself');
	});

	it('thinks again after an arc that falls short, told how it went and seeing from where it stands', async () => {
		const prompts:string[] = [];
		const arcs = sceneOf('Petra').solution as string[];
		const won = await playArcCase(arcCase('Petra'), { models: model((req) => {
			prompts.push(talk(req));
			return arcs[Math.min(prompts.length - 1, arcs.length - 1)];
		}) });
		assert.equal(won, 'success');
		assert.equal(prompts.length, 2);
		assert.match(prompts[1], /4-1-7/, 'the second thought reads what examine found');
	});

	it('offers a case its own verbs, alias verbs and look-ahead tool, and an RTS squad the stock RTS verbs', async () => {
		const promptOf = async (id:string):Promise<{ text:string; tools:string[] }> => {
			let seen:{ text:string; tools:string[] } | undefined;
			await playArcCase(changed(id, { thoughts: 1 }), { models: model((req) => {
				seen ??= { text: talk(req), tools: (req.tools ?? []).map((t) => t.name) };
				return 'wait(seconds=1)';
			}) });
			return seen!;
		};
		assert.match((await promptOf('Wystan')).text, /quarry — breaks 2 Stone loose/);
		assert.match((await promptOf('Brandr')).text, /stoke\(kiln\) — feeds a Charcoal/);
		const stones = await promptOf('Fenwyn');
		assert.match(stones.text, /take\(stones\)/);
		assert.ok(stones.tools.includes('plan_stones'));
		const kite = (await promptOf('Ranulf')).text;
		assert.match(kite, /keep_distance\(from\?, keep\?\)/);
		assert.match(kite, /attack_move\(to, focus\?\)/);
		assert.match(kite, /Units: Rifleman ×3/, 'the commander reads its side at a glance');
		const village = (await promptOf('Corwen')).text;
		assert.match(village, /train\(what, count\?, at\?, rally\?\)/);
		assert.match(village, /Stock: 300 Gold \+ 200 Wood/);
	});

	it('answers a look-ahead call from where the case stands', async () => {
		let answer = '';
		await playArcCase(changed('Fenwyn', { thoughts: 1 }), { models: (director) => director
			.withMind({ arcFormat: ArcFormat.Unconstrained })
			.addFake({ chat: (req) => {
				const tool = req.messages.find((m) => m.role === 'tool');
				if (!tool) {
					return { content: undefined, toolCalls: [{ id: '1', name: 'plan_stones', arguments: '{}' }] };
				}
				answer = chatContentText(tool.content);
				return { content: 'wait(seconds=1)', toolCalls: [] };
			}, vision: true, models: { main: { id: 'fake' } } }) });
		assert.match(answer, /^1\. take\(stones=2\): win \d+%/);
	});

	it('offers a squad only its own abilities, and tells its commander how idle fighters fight', async () => {
		let prompt = '';
		await playArcCase(changed('Sigmar', { thoughts: 1 }), { models: model((req) => {
			prompt ||= talk(req);
			return 'wait(seconds=1)';
		}) });
		assert.match(prompt, /fire\(target\)/);
		assert.doesNotMatch(prompt, /shoot\(target\)|Nested arc verbs/);
		assert.match(prompt, /strike back at any foe in reach on your own/);
	});

	it('hides what is out of sight from the prompt, so only a lookup finds it', async () => {
		for (const c of ARC_BENCH) {
			let prompt = '';
			const scene = sceneOf(c.me.id);
			await playArc({ ...scene, thoughts: 1 }, model((req) => {
				prompt ||= talk(req);
				return 'wait(seconds=1)';
			}));
			const said = [scene.goal, ...(scene.heard ?? []).map((line) => line.text), ...(scene.memories ?? []).map((m) => m.text), ...(scene.know ?? []).map((k) => k.text)].join(' ');
			const far = Object.entries({ ...scene.others, ...scene.things }).filter(([name, spot]) => spot.away > DEFAULT_SIGHT_RANGE.dim && !said.includes(name));
			for (const [name] of far) {
				assert.equal(prompt.includes(name), false, `${c.me.id}'s prompt names ${name}`);
			}
		}
	});
});

describe('benchArcs', () => {
	/** A model that plays each of `cases` by its solution, by the case its thought is for and the form its prompt shows. */
	const solver = (cases:ArcCase[], maxParallel?:number) => {
		const thoughts = new Map<ArcPlay, number>();
		const forms = cases.flatMap((c) => range(3).flatMap((run) => playsOf(c, new CaseDraw(c.me.id, 0, run)).map((play) => ({ c, play }))));
		// A case's own thought, by its goal and what it heard (a twin may differ in that alone); a unit of its squad thinking for itself, by its name.
		const shows = (text:string, play:ArcPlay):boolean => [play.goal, ...(play.heard ?? []).map((line) => line.text)].every((said) => text.includes(said));
		return model((req) => {
			const text = talk(req);
			const found = forms.find(({ c, play }) => caseOf(req, [c]) && shows(text, play)) ?? forms.find(({ play }) => req.thread !== undefined && req.thread in (play.squad ?? {}));
			if (!found) {
				return 'OK';
			}
			const { play } = found;
			const arcs = [play.solution].flat();
			const n = thoughts.get(play) ?? 0;
			thoughts.set(play, n + 1);
			return arcs[Math.min(n, arcs.length - 1)];
		}, { maxParallel });
	};

	it('warms the model up untimed, times only the thought, and counts a thought that throws as failed', async () => {
		const asked:(string | undefined)[] = [];
		const down = await benchArcs((director) => director
			.addFake({ chat: (req) => {
				asked.push(req.thread);
				throw new Error('down');
			}, models: { main: { id: 'fake' } } }), [arcCase('Vashti')]);
		assert.equal(asked[0], undefined, 'one warm-up request first, from no mind');
		assert.equal(down.failed, 1);
		assert.equal(down.error, 'down');
		assert.equal(down.levels[1].harmful, 1, 'a failed thought counts as harmful');
		const slow = await benchArcs(solver([arcCase('Hedda')]), [arcCase('Hedda')]);
		assert.equal(slow.total.mean, 1);
		assert.ok(slow.msPerTrial < 1000, 'a minute and a half of play is not the model\'s time');
	});

	it('pins every mind\'s Arc format and repairs, two in a full run and one in a quick check, over the host\'s, keeping its other settings', async () => {
		const seen:string[] = [];
		// The director the case plays in: set up after the one the bench loads the model with.
		let playing:ArcDirector<string> | undefined;
		const host = (director:ArcDirector<string>):unknown => {
			playing = director;
			return director
				.withMind({ arcFormat: ArcFormat.Unconstrained, repairRetries: 5, minChoices: 3 })
				.addFake({ chat: (req) => {
					const set = playing?.mindDefaults;
					if (req.thread && set) {
						seen.push(`${set.repairRetries} ${set.arcFormat} ${set.minChoices}`);
					}
					return { content: 'wait(seconds=1)', toolCalls: [] };
				}, models: { main: { id: 'fake' } } });
		};
		await benchArcs(host, [arcCase('Vashti')]);
		await benchArcs(host, [arcCase('Vashti')], { quick: true, arcFormat: ArcFormat.ArcJSON });
		assert.deepEqual(uniq(seen), ['2 arcText 3', '1 arcJSON 3']);
	});

	it('halves a success\'s worth for each repair the case\'s thoughts needed, and keeps the mean repairs and the format', async () => {
		const winsAfter = (broken:number) => {
			let thoughts = 0;
			return model((req) => (req.thread ? (thoughts++ < broken ? 'go_to(' : [arcCase('Vashti').scene(new CaseDraw('Vashti', 0, 0)).solution].flat()[0]) : 'OK'));
		};
		const clean = await benchArcs(winsAfter(0), [arcCase('Vashti')]);
		const once = await benchArcs(winsAfter(1), [arcCase('Vashti')]);
		assert.deepEqual([clean.total.mean, clean.repairs, clean.total.right], [1, 0, 1]);
		assert.deepEqual([once.total.mean, once.repairs, once.total.right], [0.5, 1, 1], 'reached, at half its worth');
		assert.equal(once.arcFormat, ArcFormat.ArcJSON, 'Arc text unless asked for another, held as Arc JSON on a server that takes no grammar');
		const held = await benchArcs((director) => director.addFake({ chat: () => ({ content: 'wait(seconds=1)', toolCalls: [] }), takesGrammar: true, models: { main: { id: 'fake' } } }), [arcCase('Vashti')]);
		assert.equal(held.arcFormat, ArcFormat.ArcText, 'held to the grammar where the server takes one');
	});

	it('fails a case, neither reached nor harmful, when a thought reasons past the think cap, and records the cap', async () => {
		const solution = [arcCase('Vashti').scene(new CaseDraw('Vashti', 0, 0)).solution].flat()[0];
		const reasons = (words:number) => (director:ArcDirector<string>):unknown => director
			.withMind({ arcFormat: ArcFormat.Unconstrained })
			.addFake({ chat: (req) => {
				const reasoning = 'hmm '.repeat(words);
				req.onDelta?.({ reasoning });
				return { content: req.thread ? solution : 'OK', reasoning, toolCalls: [] };
			}, models: { main: { id: 'fake', reasoning: true } } });
		const slow = await benchArcs(reasons(800), [arcCase('Vashti')], { thinkCap: 500 });
		assert.deepEqual([slow.total.right, slow.total.harmful, slow.failed, slow.thinkCap], [0, 0, 1, 500]);
		assert.match(slow.error ?? '', /think cap of 500/);
		const brief = await benchArcs(reasons(100), [arcCase('Vashti')], { thinkCap: 500 });
		assert.deepEqual([brief.total.right, brief.failed], [1, 0], 'a thought under the cap plays on');
		const uncapped = await benchArcs(reasons(800), [arcCase('Vashti')]);
		assert.deepEqual([uncapped.total.right, uncapped.thinkCap], [1, undefined]);
	});

	it('records how the model sampled, and the seed its cases were drawn at', async () => {
		const gemma = await benchArcs((director) => director
			.withMind({ arcFormat: ArcFormat.Unconstrained })
			.addFake({ chat: () => ({ content: 'wait(seconds=1)', toolCalls: [] }), models: { main: { id: 'google/gemma-4-e4b' } } }), [arcCase('Vashti')], { seed: 4 });
		assert.deepEqual(gemma.sampling, { temperature: 1, topP: 0.95, topK: 64 });
		assert.equal(gemma.seed, 4);
		const own = await benchArcs((director) => director
			.withMind({ arcFormat: ArcFormat.Unconstrained })
			.addFake({ chat: () => ({ content: 'wait(seconds=1)', toolCalls: [] }), models: { main: { id: 'google/gemma-4-e4b', sampling: { temperature: 0.3 } } } }), [arcCase('Vashti')]);
		assert.deepEqual(own.sampling, { temperature: 0.3, topP: 0.95, topK: 64 }, "its own setting over its makers' others");
	});

	it('tells the host which case, run and seed each case\'s director plays, so it can label what that director logs', async () => {
		const logged:string[] = [];
		await benchArcs((director, played) => {
			director
				.withMind({ arcFormat: ArcFormat.Unconstrained })
				.addFake({ chat: () => ({ content: 'wait(seconds=1)', toolCalls: [] }), models: { main: { id: 'fake' } } });
			director.onLog((entry) => logged.push(played ? `${played.me} ${played.run} ${played.seed} · ${entry.name}` : `load · ${entry.name}`));
		}, [arcCase('Vashti')], { repeats: 2, seed: 7 });
		assert.deepEqual(uniq(logged.filter((line) => !line.startsWith('load')).map((line) => line.split(' · ')[0])).sort(), ['Vashti 0 7', 'Vashti 1 7']);
		assert.ok(logged.some((line) => line.startsWith('Vashti 0 7 · Vashti')), 'the case\'s own mind logs its thoughts');
	});

	it('runs repeats, each another form, and as many cases at once as the model thinks, or as asked, scoring the same', async () => {
		const cases = ARC_BENCH.filter((c) => c.level === 2);
		const together = await benchArcs(solver(cases, 3), cases);
		const alone = await benchArcs(solver(cases, 3), cases, { parallel: 1 });
		assert.equal(together.parallel, 3, 'the model\'s maxParallel');
		assert.equal(alone.parallel, 1);
		assert.deepEqual(together.skills, alone.skills);
		assert.equal(together.total.mean, 1);
		const two = [arcCase('Hedda'), arcCase('Odda')];
		const thrice = await benchArcs(solver(two), two, { repeats: 3, parallel: 1 });
		assert.deepEqual(thrice.total, { right: 6, harmful: 0, total: 6, mean: 1, se: 0 });
	});

	it('gives every skill an easy, a medium and a hard case, so a quick check plays each skill\'s medium one', () => {
		for (const skill of new Set(ARC_BENCH.map((c) => c.skill))) {
			assert.deepEqual(uniq(ARC_BENCH.filter((c) => c.skill === skill).map((c) => c.level)).sort(), [1, 2, 3], skill);
		}
	});
});
