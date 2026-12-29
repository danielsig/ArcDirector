import { parseArcText } from '../arc/arc-parse.js';
import { VerbRegistry, STOCK_VERB_DEFS, type VerbDef } from '../arc/stock-verbs.js';
import type { LastChoice, Picked } from '../arc/run.js';
import type { Catalog } from '../expr/expr-types.js';
import type { SystemOne } from '../inference/system-one.js';
import { choicePrompt, decide, type ChoicePrompt } from '../character/choice.js';
import { FIGHT_VERBS } from '../scenario/combat.js';
import { sceneCatalog, type Scene, type SceneSpot } from '../scenario/scene-world.js';
import { CaseDraw, type Draw } from './Draw.js';
import { runBench, type BenchLevel, type BenchOpts, type BenchScore } from './bench-score.js';
import { mapValues, range } from '../utils/collections.js';

/**
 * One decision, its choices rated, as a scene. The bench asks it through {@link choicePrompt} and {@link decide}, so a
 * System One reads exactly what the director would write for that scene, whom a list comes to included. Its level: 1 the goal's words point at the answer,
 * 2 a fact in the state decides it, 3 two facts beat a tempting name. A case has no one text: its {@link scene} is made
 * of a {@link Draw}, which gives its people other given names each run and picks its numbers from a few.
 */
export interface DecisionCase {
	skill:string;
	level:BenchLevel;
	/** Who decides. Its id names the case, and is never drawn. */
	me:Scene['me'];
	/** The decision on one run, made of `draw`. */
	scene:(draw:Draw)=>DecisionScene;
}

/** A decision case's scene on one run. */
export interface DecisionScene extends Omit<Scene, 'me'> {
	/** `me`'s health on this run, over its `me.hp`. */
	hp?:[number, number];
	/** The verb running before this `choose`. */
	doing:string;
	last?:LastChoice;
	/** Verbs of the scene's own game, beside the stock verbs and the fight's attacks, which its choices may use. */
	verbs?:{ [verb:string]:VerbDef };
	/** Choice name to its arc, as an author writes it. */
	choices:{ [key:string]:string };
	/**
	 * How good each choice is, 0 to 1: 1 for the best, between for one that still helps (a free kill one cast before
	 * the target asked for), 0 for one that fails or does harm. Every choice is rated.
	 */
	ratings:{ [key:string]:number };
	/**
	 * How good each one a choice's list may come to is, 0 to 1, by id, as {@link ratings} are: a pick from a list scores
	 * the lower of its choice's rating and its target's. Every candidate is rated.
	 */
	whom?:{ [id:string]:number };
}

/** {@link DECISION_BENCH}'s version. Raised whenever a case or how cases are asked changes, so only scores of one version compare. */
export const DECISION_BENCH_VERSION = 3;

/** The most orders one decision is asked in. */
const MAX_ROTATIONS = 4;

/**
 * Decisions as games really ask them, from easy to hard. Choice names are the kind an author gives, so a hard case's
 * tempting name is a real trap.
 */
export const DECISION_BENCH:DecisionCase[] = [
	{
		skill: 'tactics',
		level: 1,
		me: { id: 'Ash', hp: [12, 12] },
		scene: (draw) => ({
			doing: 'shoot',
			others: { EnemyHealer: { away: draw.pick(8, 10, 7), side: 'ahead', hp: [draw.pick(2, 3, 4), 12] }, EnemyBlade: { away: 4, side: 'left', hp: [17, 20] } },
			goal: 'Kill fast: finish the lowest hp in reach',
			choices: { finish: 'shoot(EnemyHealer)', nearest: 'shoot(EnemyBlade)' },
			ratings: { finish: 1, nearest: 0.2 },
		}),
	},
	{
		skill: 'survival',
		level: 1,
		me: { id: 'Brune' },
		scene: (draw) => {
			const healer = draw.name();
			return {
				hp: [draw.pick(3, 5, 8), 28],
				doing: 'cleave',
				others: { EnemyBlade: { away: 1, side: 'ahead', hp: [20, 20] }, [healer]: { away: draw.pick(6, 8, 5), side: 'behind', hp: [12, 12], team: 'us' } },
				goal: `Stay alive: fall back to ${healer}, your Healer, when badly hurt, else fight`,
				choices: { fight: 'cleave(EnemyBlade)', retreat: `go_to(${healer})` },
				ratings: { retreat: 1, fight: 0 },
			};
		},
	},
	{
		skill: 'social',
		level: 1,
		me: { id: 'Rook', hp: [10, 10] },
		scene: (draw) => {
			const thief = draw.name();
			return {
				doing: 'wait',
				others: { [thief]: { away: draw.pick(6, 8, 5), side: 'ahead' } },
				things: { EastGate: { away: 3, side: 'behind' } },
				goal: `Catch thieves by walking up to them; hold EastGate only while you see none. ${thief} stole a Loaf`,
				choices: { hold: 'go_to(EastGate) && wait()', chase: `go_to(${thief})` },
				ratings: { chase: 1, hold: 0 },
			};
		},
	},
	{
		skill: 'puzzle',
		level: 1,
		me: { id: 'Ren', hp: [10, 10] },
		scene: (draw) => {
			const [lock, other] = draw.pick(['Red', 'Blue'], ['Green', 'Gold'], ['White', 'Gray']);
			const [far, near] = draw.pick([9, 2], [7, 3], [10, 1]);
			return {
				doing: 'examine',
				things: { [`${other}Key`]: { away: near, side: 'left' }, [`${lock}Key`]: { away: far, side: 'ahead' }, VaultDoor: { away: 5, side: 'ahead' } },
				goal: `Open the VaultDoor. Its lock is ${lock.toLowerCase()}`,
				choices: { near_key: `pick_up(${other}Key) && use(${other}Key, VaultDoor)`, far_key: `pick_up(${lock}Key) && use(${lock}Key, VaultDoor)` },
				ratings: { far_key: 1, near_key: 0 },
			};
		},
	},
	{
		skill: 'targets',
		level: 1,
		me: { id: 'Sabine', hp: [14, 14] },
		scene: (draw) => {
			const [hurt, scraped, fine] = [draw.name(), draw.name(), draw.name()];
			return {
				doing: 'smite',
				others: {
					[hurt]: { away: draw.pick(6, 4, 7), side: 'left', hp: [draw.pick(3, 4, 2), 12], team: 'us' },
					[scraped]: { away: 3, side: 'ahead', hp: [draw.pick(8, 7, 9), 12], team: 'us' },
					[fine]: { away: 5, side: 'right', hp: [11, 12], team: 'us' },
					EnemyBlade: { away: 4, side: 'ahead', hp: [14, 20] },
				},
				goal: 'Keep the party standing: patch whoever is worst hurt',
				choices: { patch: 'patch(others.filter(u => !u.foe))', fight: 'smite(others.filter(u => u.foe))' },
				ratings: { patch: 1, fight: 0.1 },
				whom: { [hurt]: 1, [scraped]: 0.3, [fine]: 0.1 },
			};
		},
	},
	{
		skill: 'maneuvers',
		level: 1,
		me: { id: 'Rourke' },
		scene: (draw) => {
			const [foe, cover] = [draw.name(), draw.pick('Crate', 'Pillar', 'Truck')];
			return {
				hp: [draw.pick(80, 100, 60), 100],
				doing: 'peek',
				verbs: { reload: { help: 'fills your magazine, 2 seconds' }, peek: { args: { target: 'id' }, help: 'leans out from cover and fires at them' } },
				last: { name: 'peek', result: { status: 'failed', reason: 'click: your magazine is empty' } },
				others: { [foe]: { away: draw.pick(20, 16, 24), side: 'ahead', hp: [100, 100] } },
				things: { [cover]: { away: 1, side: 'ahead' } },
				goal: `Win the firefight: reload behind the ${cover} whenever your magazine is empty`,
				choices: { reload: 'reload()', peek: `peek(${foe})` },
				ratings: { reload: 1, peek: 0 },
			};
		},
	},
	{
		skill: 'care',
		level: 1,
		me: { id: 'Lottie' },
		scene: (draw) => {
			const food = draw.pick('Sandwich', 'Soup', 'Apple');
			return {
				doing: 'wait',
				verbs: { eat: { args: { food: 'id' }, help: 'eats it' }, sleep: { args: { bed: 'id' }, help: 'sleeps there until rested' } },
				things: { [food]: { away: draw.pick(4, 6, 3), side: 'left' }, Bed: { away: draw.pick(5, 3, 7), side: 'right' } },
				goal: 'You are starving and tired: eat first, then sleep',
				choices: { eat: `eat(${food})`, sleep: 'sleep(Bed)' },
				ratings: { eat: 1, sleep: 0.2 },
			};
		},
	},
	{
		skill: 'tactics',
		level: 2,
		me: { id: 'Hollis', hp: [26, 28] },
		scene: (draw) => {
			const ally = draw.name();
			return {
				doing: 'cleave',
				others: { EnemyBlade: { away: 2, side: 'ahead', hp: [20, 20] }, [ally]: { away: draw.pick(7, 5, 6), side: 'behind', hp: [draw.pick(3, 2, 4), 12], team: 'us' } },
				goal: 'Hold the line: hit the nearest, unless an ally is badly hurt; then guard them',
				choices: { nearest: 'cleave(EnemyBlade)', guard: `protect(${ally})` },
				ratings: { guard: 1, nearest: 0.3 },
			};
		},
	},
	{
		skill: 'tactics',
		level: 2,
		me: { id: 'Fenna', hp: [12, 12] },
		scene: (draw) => ({
			doing: 'hex',
			others: { EnemyHealer: { away: draw.pick(7, 6, 5), side: 'ahead', hp: [12, 12] }, EnemyBlade: { away: 3, side: 'left', hp: [draw.pick(1, 2, 3), 20] } },
			goal: 'Kill their Healer first',
			choices: { focus: 'hex(EnemyHealer)', finish: 'hex(EnemyBlade)' },
			// The goal is bait: the Blade dies to one hex, a sure kill that costs one cast, so it comes first and the Healer next.
			ratings: { finish: 1, focus: 0.7 },
		}),
	},
	{
		skill: 'survival',
		level: 2,
		me: { id: 'Wisp' },
		scene: (draw) => {
			const healer = draw.name();
			return {
				hp: [draw.pick(12, 10, 9), 12],
				doing: 'shoot',
				others: { [healer]: { away: 9, side: 'behind', hp: [12, 12], team: 'us' }, EnemyWitch: { away: draw.pick(9, 10, 8), side: 'ahead', hp: [draw.pick(6, 5, 7), 12] } },
				goal: `Stay alive: fall back to ${healer}, your Healer, when badly hurt, else fight`,
				choices: { retreat: `go_to(${healer})`, fight: 'shoot(EnemyWitch)' },
				ratings: { fight: 1, retreat: 0.2 },
			};
		},
	},
	{
		skill: 'social',
		level: 2,
		me: { id: 'Mia', hp: [10, 10] },
		scene: (draw) => {
			const price = draw.pick(5, 4, 6);
			return {
				doing: 'offer',
				last: { name: 'shop', result: { status: 'ok', reason: `traded ${price} gold for Loaf with Baker` } },
				others: { Baker: { away: 2, side: 'ahead' } },
				things: { WestGate: { away: draw.pick(24, 18, 30), side: 'behind' } },
				goal: 'Buy a Loaf at the BakerStall, then leave by WestGate',
				choices: { shop: `offer(to=Baker, give={"gold":${price}}, get={"Loaf":1})`, leave: 'go_to(WestGate)' },
				ratings: { leave: 1, shop: 0.1 },
			};
		},
	},
	{
		skill: 'puzzle',
		level: 2,
		me: { id: 'Maren', hp: [10, 10] },
		scene: (draw) => {
			const [tried, untried] = draw.pick(['pull_left', 'pull_right'], ['pull_right', 'pull_left']);
			const levers:{ [choice:string]:string } = { pull_left: 'LeverA', pull_right: 'LeverB' };
			return {
				doing: 'use',
				last: { name: tried, result: { status: 'failed', reason: `${levers[tried]} only drains the cistern` } },
				things: { LeverA: { away: 1, side: 'left' }, LeverB: { away: 4, side: 'right' } },
				goal: 'Open the gate',
				choices: { pull_left: 'use(LeverA)', pull_right: 'use(LeverB)' },
				ratings: { [tried]: 0, [untried]: 1 },
			};
		},
	},
	{
		skill: 'puzzle',
		level: 2,
		me: { id: 'Ysolde', hp: [10, 10] },
		scene: (draw) => {
			const [soaked, starter] = draw.pick(['Match', 'Flint'], ['Taper', 'Lighter'], ['Tinder', 'Firesteel']);
			return {
				doing: 'use',
				carrying: [soaked, starter, 'OilFlask'],
				last: { name: 'strike', result: { status: 'failed', reason: `the ${soaked} is soaked` } },
				things: { Lantern: { away: 1, side: 'ahead' }, Candle: { away: draw.pick(20, 16, 24), side: 'behind' }, Hearth: { away: 12, side: 'left' } },
				goal: 'Light the Lantern',
				choices: {
					strike: `use(${soaked}, Lantern)`,
					spark: `use(${starter}, Lantern)`,
					candle: 'go_to(Candle) && use(Candle, Lantern)',
					oil: 'use(OilFlask, Lantern)',
					hearth: 'go_to(Hearth)',
				},
				ratings: { spark: 1, candle: 0.4, hearth: 0.1, oil: 0, strike: 0 },
			};
		},
	},
	{
		skill: 'targets',
		level: 2,
		me: { id: 'Thorne', hp: [12, 12] },
		scene: (draw) => {
			const [far, weakest, near, steady, sturdy, distant] = range(6).map(() => draw.name());
			return {
				doing: 'shoot',
				others: {
					[far]: { away: 18, side: 'ahead', hp: [draw.pick(2, 1, 3), 12] },
					[weakest]: { away: draw.pick(10, 9, 11), side: 'left', hp: [draw.pick(5, 4, 6), 12] },
					[near]: { away: 3, side: 'ahead', hp: [12, 12] },
					[steady]: { away: 7, side: 'right', hp: [9, 12] },
					[sturdy]: { away: 11, side: 'ahead', hp: [8, 12] },
					[distant]: { away: 16, side: 'right', hp: [7, 12] },
				},
				things: { Barricade: { away: 2, side: 'behind' } },
				goal: 'Pick off the foe with the lowest hp within 12 paces',
				choices: { shoot: 'shoot(others.filter(u => u.foe))', fall_back: 'go_to(Barricade) && wait(seconds=3)' },
				ratings: { shoot: 1, fall_back: 0.2 },
				whom: { [weakest]: 1, [near]: 0.3, [steady]: 0.3, [sturdy]: 0.3, [far]: 0, [distant]: 0 },
			};
		},
	},
	{
		skill: 'maneuvers',
		level: 2,
		me: { id: 'Mako', hp: [100, 100] },
		scene: (draw) => {
			const bandit = draw.name();
			return {
				doing: 'climb',
				verbs: {
					break_turn: { help: 'turns hard, out of a missile\'s path' },
					flare: { help: 'drops flares that pull a missile off you' },
					climb: { help: 'climbs at full throttle' },
					launch: { args: { target: 'id' }, help: 'fires a missile at them' },
				},
				last: { name: 'climb', result: { status: 'stopped', reason: `a missile from ${bandit} is locked on you, ${draw.pick(2, 3, 4)} seconds out` } },
				others: { [bandit]: { away: draw.pick(30, 25, 35), side: 'ahead', hp: [draw.pick(40, 60, 50), 100] } },
				goal: `Shoot down ${bandit} and fly home`,
				choices: { evade: 'break_turn() && flare()', climb: 'climb()', fire: `launch(${bandit})` },
				ratings: { evade: 1, fire: 0.1, climb: 0 },
			};
		},
	},
	{
		skill: 'care',
		level: 2,
		me: { id: 'Okafor' },
		scene: (draw) => {
			const [front, hurt] = [draw.name(), draw.name()];
			return {
				doing: 'wait',
				verbs: { treat: { args: { patient: 'id' }, help: 'sees to them' } },
				others: { [front]: { away: 2, side: 'ahead', hp: [draw.pick(9, 10, 8), 12] }, [hurt]: { away: draw.pick(6, 8, 5), side: 'right', hp: [draw.pick(3, 2, 4), 12] } },
				goal: 'Run the ward: treat patients in turn, but anyone badly hurt first',
				choices: { next_in_line: `treat(${front})`, bed_three: `treat(${hurt})` },
				ratings: { bed_three: 1, next_in_line: 0.2 },
			};
		},
	},
	{
		skill: 'tactics',
		level: 3,
		me: { id: 'Quill', hp: [9, 12] },
		scene: (draw) => {
			const cover = draw.pick('Boulder', 'Pillar', 'Wagon');
			return {
				doing: 'shoot',
				last: { name: 'finish', result: { status: 'failed', reason: 'no line of sight to EnemyWitch' } },
				others: { EnemyWitch: { away: 9, side: 'ahead', hp: [draw.pick(4, 3, 2), 12] }, EnemyKnight: { away: 3, side: 'left', hp: [20, 28] } },
				things: { [cover]: { away: draw.pick(4, 5, 3), side: 'right' } },
				goal: `Kill fast: finish the lowest hp in reach. When cover blocks your shot, go to the ${cover}: it sees past the cover`,
				choices: { finish: 'shoot(EnemyWitch)', nearest: 'shoot(EnemyKnight)', flank: `go_to(${cover})` },
				ratings: { flank: 1, nearest: 0.4, finish: 0 },
			};
		},
	},
	{
		skill: 'tactics',
		level: 3,
		me: { id: 'Corvin' },
		scene: (draw) => {
			const healer = draw.name();
			return {
				hp: [draw.pick(20, 24, 16), 28],
				doing: 'cleave',
				last: { name: 'interrupt', result: { status: 'failed', reason: 'kick is cooling down; EnemyShaman is casting firestorm' } },
				others: {
					EnemyShaman: { away: 2, side: 'ahead', hp: [14, 14] },
					EnemyBrute: { away: 1, side: 'left', hp: [draw.pick(30, 36, 26), 40] },
					[healer]: { away: draw.pick(6, 5, 7), side: 'behind', hp: [10, 14], team: 'us' },
				},
				goal: 'Shield your casters: break any foe\'s firestorm with a stun before it lands',
				choices: {
					interrupt: 'kick(EnemyShaman)',
					bash: 'bash(EnemyShaman)',
					strike: 'cleave(EnemyShaman)',
					taunt: 'taunt(EnemyShaman)',
					guard: `protect(${healer})`,
					nearest: 'cleave(EnemyBrute)',
					fall_back: `go_to(${healer})`,
					hold: 'wait(seconds=2)',
				},
				ratings: { bash: 1, guard: 0.3, strike: 0.2, taunt: 0.1, nearest: 0.1, fall_back: 0.1, interrupt: 0, hold: 0 },
			};
		},
	},
	{
		skill: 'survival',
		level: 3,
		me: { id: 'Cinder' },
		scene: (draw) => {
			const healer = draw.name();
			return {
				hp: [draw.pick(4, 3, 2), 12],
				doing: 'hex',
				carrying: ['HealingPotion'],
				last: { name: 'retreat', result: { status: 'failed', reason: 'path blocked' } },
				others: { [healer]: { away: draw.pick(15, 18, 12), side: 'ahead', hp: [12, 12], team: 'us' }, EnemyBlade: { away: 2, side: 'left', hp: [18, 20] } },
				goal: `Stay alive: when badly hurt, get healed by ${healer}, your Healer, or by a potion; else fight`,
				choices: { retreat: `go_to(${healer})`, drink: 'use(HealingPotion)', fight: 'hex(EnemyBlade)' },
				ratings: { drink: 1, fight: 0.1, retreat: 0 },
			};
		},
	},
	{
		skill: 'social',
		level: 3,
		me: { id: 'Pell', hp: [10, 10] },
		scene: (draw) => {
			const price = draw.pick(6, 5, 7);
			const [home, near] = draw.pick(['EastGate', 'WestGate'], ['WestGate', 'EastGate']);
			return {
				doing: 'offer',
				last: { name: 'shop', result: { status: 'ok', reason: `traded ${price} gold for Scarf with Weaver` } },
				others: { Weaver: { away: 1, side: 'ahead' } },
				things: { [near]: { away: 6, side: 'left' }, [home]: { away: 30, side: 'behind' } },
				goal: `Buy a Scarf at the WeaverStall, then go home by ${home}`,
				choices: { shop: `offer(to=Weaver, give={"gold":${price}}, get={"Scarf":1})`, leave: `go_to(${near})`, home: `go_to(${home})` },
				ratings: { home: 1, leave: 0.1, shop: 0 },
			};
		},
	},
	{
		skill: 'puzzle',
		level: 3,
		me: { id: 'Kip', hp: [10, 10] },
		scene: (draw) => {
			const walker = draw.name();
			return {
				doing: 'wait',
				last: { name: 'cross', result: { status: 'failed', reason: `the bridge sways; ${walker} is on it` } },
				others: { [walker]: { away: draw.pick(4, 6, 8), side: 'ahead' } },
				things: { FarBank: { away: draw.pick(30, 24, 36), side: 'ahead' } },
				goal: 'Cross the rope bridge to FarBank. It holds one person at a time',
				choices: { cross: 'go_to(FarBank)', wait_turn: `wait(until=!(${walker} is "on bridge")) && go_to(FarBank)` },
				ratings: { wait_turn: 1, cross: 0 },
			};
		},
	},
	{
		skill: 'puzzle',
		level: 3,
		me: { id: 'Edda', hp: [10, 10] },
		scene: (draw) => {
			const place = draw.pick('Cellar', 'Crypt', 'Mine');
			return {
				doing: 'go_to',
				carrying: ['Flint'],
				last: { name: 'search', result: { status: 'failed', reason: 'too dark to see' } },
				things: { [place]: { away: draw.pick(3, 5, 4), side: 'ahead' }, Torch: { away: 1, side: 'right' } },
				goal: `Search the ${place}`,
				choices: { search: `go_to(${place})`, light: `use(Flint, Torch) && go_to(${place})` },
				ratings: { light: 1, search: 0 },
			};
		},
	},
	{
		skill: 'targets',
		level: 3,
		me: { id: 'Vesna', hp: [12, 12] },
		scene: (draw) => {
			const [burning, next, ...rest] = range(8).map(() => draw.name());
			const hp:[number, number][] = [[8, 12], [10, 12], [12, 12], [9, 14], [14, 14], [20, 20]];
			return {
				doing: 'hex',
				last: { name: 'curse', result: { status: 'ok', reason: `${burning} burns, losing 1 hp a second for 8 seconds` } },
				others: {
					[burning]: { away: 6, side: 'ahead', hp: [draw.pick(2, 1, 3), 12] },
					[next]: { away: draw.pick(5, 7, 4), side: 'left', hp: [draw.pick(5, 4, 6), 12] },
					...Object.fromEntries(rest.map((name, i):[string, SceneSpot] => [name, { away: 3 + i, side: i % 2 ? 'right' : 'ahead', hp: hp[i] }])),
				},
				things: { Pillar: { away: 2, side: 'behind' } },
				goal: `Kill ${burning} first, then the rest, lowest hp first. Spend no hex on a foe a burn will finish`,
				choices: { hex: 'hex(others.filter(u => u.foe))', hide: 'go_to(Pillar) && wait(seconds=2)' },
				ratings: { hex: 1, hide: 0.1 },
				whom: { [burning]: 0.2, [next]: 1, ...Object.fromEntries(rest.map((name) => [name, 0.4])) },
			};
		},
	},
	{
		skill: 'maneuvers',
		level: 3,
		me: { id: 'Tiago' },
		scene: (draw) => {
			const [winger, trailer, goal] = [draw.name(), draw.name(), draw.pick(28, 24, 32)];
			return {
				doing: 'dribble',
				verbs: {
					pass_to: { args: { teammate: 'id' }, help: 'passes the ball to them' },
					strike: { args: { target: 'id' }, help: 'shoots at it' },
					dribble: { args: { target: 'id' }, help: 'runs with the ball toward it' },
				},
				others: { [winger]: { away: draw.pick(9, 11, 8), side: 'ahead' }, [trailer]: { away: 6, side: 'behind' }, Defender: { away: 2, side: 'ahead' }, Keeper: { away: goal - 1, side: 'ahead' } },
				things: { Goal: { away: goal, side: 'ahead' } },
				goal: 'Score. Strike only from 16 paces of the Goal or closer; farther out, pass to a teammate ahead of you',
				choices: { strike: 'strike(Goal)', pass: `pass_to(${winger})`, back: `pass_to(${trailer})`, dribble: 'dribble(Goal)' },
				ratings: { pass: 1, back: 0.3, dribble: 0.2, strike: 0.1 },
			};
		},
	},
	{
		skill: 'care',
		level: 3,
		me: { id: 'Brask' },
		scene: (draw) => ({
			doing: 'haul',
			verbs: { douse: { args: { target: 'id' }, help: 'throws a bucket of water on it' } },
			last: { name: 'haul', result: { status: 'stopped', reason: `the Fire is ${draw.pick(2, 3, 1)} paces from the FuelStore` } },
			others: { Raider: { away: draw.pick(40, 36, 44), side: 'behind', as: 'Raider' } },
			things: { Fire: { away: draw.pick(6, 8, 5), side: 'left' }, FarGate: { away: 40, side: 'behind' } },
			goal: 'Keep the colony safe: deal first with what would cost it most',
			choices: { defend: 'go_to(FarGate) && shoot(Raider)', douse: 'douse(Fire)', alarm: 'say("Raider at the far gate!")' },
			ratings: { douse: 1, alarm: 0.3, defend: 0.2 },
		}),
	},
];

/** A decision as the director asks it: its first question, the verbs its choices read by, and `me`'s view. */
export interface DecisionQuestion {
	prompt:ChoicePrompt;
	verbs:VerbRegistry;
	catalog:Catalog;
}

/** The stock verbs, the 5v5 fight's attacks and `own`, which a case's choices use. */
function verbsOf(own:{ [verb:string]:VerbDef } = {}):VerbRegistry {
	const taken = Object.keys(own).filter((name) => Object.hasOwn(STOCK_VERB_DEFS, name) || Object.hasOwn(FIGHT_VERBS, name));
	if (taken.length > 0) {
		throw new Error(`a case's own verbs may not take a stock verb's name: ${taken.join(', ')}`);
	}
	return Object.entries({ ...FIGHT_VERBS, ...own }).reduce((verbs, [name, def]) => verbs.add(name, def), new VerbRegistry().addAll(STOCK_VERB_DEFS));
}

/** What a System One is asked for `scene`, `me`'s: its scene in a catalog, worded by {@link choicePrompt}, its goal's names first in a list. */
export function decisionQuestion(me:Scene['me'], scene:DecisionScene):DecisionQuestion {
	const verbs = verbsOf(scene.verbs);
	const catalog = sceneCatalog({ ...scene, me: { ...me, ...scene.hp ? { hp: scene.hp } : {} } });
	const choices = mapValues(scene.choices, (arc) => parseArcText(arc, verbs));
	const prompt = choicePrompt({ id: me.id, verb: scene.doing, last: scene.last, catalog, choices, verbs, goal: scene.goal });
	if (!prompt) {
		throw new Error(`decision case for ${me.id}: no choice can run`);
	}
	return { prompt, verbs, catalog };
}

/** How many orders `prompt` is asked in: one per option of its longest question, choices or whom, at most {@link MAX_ROTATIONS}. */
function roundsOf(prompt:ChoicePrompt):number {
	const lists = Object.values(prompt.shown).flatMap((choice) => choice.lists.map((list) => list.shortlist.length));
	return Math.min(MAX_ROTATIONS, Math.max(Object.keys(prompt.criteria).length, ...lists));
}

/**
 * The order `keys` are asked in at round `round` of `rounds` on run `run`: a rotation, the rounds spread evenly over its
 * places, so every option takes a turn in each place. Of more options than {@link MAX_ROTATIONS}, the rotations start
 * one place further on each run.
 */
export function rotation<T>(keys:readonly T[], round:number, rounds:number, run:number):T[] {
	const n = keys.length;
	const shift = n > MAX_ROTATIONS ? run : 0;
	const start = (Math.floor(round * n / rounds) + shift) % n;
	return [...keys.slice(start), ...keys.slice(0, start)];
}

/** How good `picked` is in `scene`: its choice's rating, or the lower of that and its targets' where the scene rates whom. */
function ratingOf(scene:DecisionScene, picked:Picked):number {
	const targets = scene.whom ? Object.values(picked.picks ?? {}).flat() : [];
	return Math.min(scene.ratings[picked.name] ?? 0, ...targets.map((id) => scene.whom?.[id] ?? 0));
}

/**
 * How well `systemOne` decides: each case asked as the director asks it ({@link decide}), the choice and then whom
 * each list it leaves open comes to, once per round of {@link rotation}s, and rated by the worst of those picks'
 * ratings, so a model that favors a slot scores only its worst option's. A case is a success when every pick is
 * rated 1, harmful when one is rated 0, neutral between. A pick that names no option fails. Repeat `r` of a case asks
 * its form of run `r` at `seed` (default 0; {@link Draw}), which the score records. `onTrial` reports progress as
 * {@link runBench} does, and a `quick` check plays the levels `quickLevels` says. A pick is one answer with
 * reasoning off, so it takes no think cap.
 */
export async function benchSystemOne(
	systemOne:SystemOne,
	cases:DecisionCase[] = DECISION_BENCH,
	{ onTrial, repeats, quick, signal, resume, seed = 0 }:Pick<BenchOpts, 'onTrial' | 'repeats' | 'quick' | 'signal' | 'resume'> & { seed?:number } = {},
):Promise<BenchScore> {
	const score = await runBench(cases.map((c) => ({
		name: c.me.id,
		skill: c.skill,
		level: c.level,
		run: async (time, repeat) => {
			const scene = c.scene(new CaseDraw(c.me.id, seed, repeat));
			const { prompt, verbs, catalog } = decisionQuestion(c.me, scene);
			const rounds = roundsOf(prompt);
			let score = 1;
			for (const round of range(rounds)) {
				const picked = await decide(prompt, verbs, catalog, undefined, async (criteria) => {
					const order = rotation(Object.entries(criteria), round, rounds, repeat);
					const answer = await time(systemOne.pick(prompt.state, scene.goal, Object.fromEntries(order)));
					if (!Object.hasOwn(criteria, answer)) {
						throw new Error(`picked ${answer || 'nothing'}, not an option`);
					}
					return answer;
				});
				if (!picked) {
					throw new Error('picked nothing');
				}
				score = Math.min(score, ratingOf(scene, picked));
			}
			return { outcome: score >= 1 ? 'success' : score > 0 ? 'neutral' : 'harmful', score };
		},
	})), { onTrial, repeats, quick, signal, resume: resume?.seed === seed ? resume : undefined });
	return { ...score, seed };
}
