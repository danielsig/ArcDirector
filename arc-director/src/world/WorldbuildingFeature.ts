import { Channel } from '../arc/Channel.js';
import { MapHistory, type MapHistoryJSON } from './MapHistory.js';
import { isArc, isCountMap, type Arc, type ArcResult, type Step, type StepArg } from '../arc/arc-types.js';
import { argProblem } from '../arc/constraints.js';
import { argBase, type ArgSpec, type VerbArgKind, type VerbArgMap, type VerbDef } from '../arc/stock-verbs.js';
import { Gamemaster } from '../character/Gamemaster.js';
import { Meet, type ArcRunner } from '../character/arc-runner.js';
import type { Character } from '../character/Character.js';
import { Collective } from '../collective/Collective.js';
import { namingText, parseTextWithIDs, showNamingText, readTextWithIDs, writtenText, type NameOf, type NamingText } from '../character/text-with-ids.js';
import type { ArcDirector } from '../director/ArcDirector.js';
import type { CharacterSpec, RunnerCall } from '../director/director-types.js';
import { Feature, type Change, type HeldReply, type PromptPart } from '../director/Feature.js';
import type { Rejected } from '../arc/compile.js';
import type { ModelChat } from '../director/ModelSlots.js';
import { internalsOf } from '../internals.js';
import type { LandPlan } from '../land/LandPlan.js';
import { GroundFact } from '../land/land-types.js';
import { LAND_VERBS, LandSurvey, type LandSurveyOptions } from '../land/LandSurvey.js';
import { BearingMode, type SeenObject } from '../perception/perception-types.js';
import { bearingOf, pacesToward } from '../perception/sight.js';
import { SightFeature } from '../perception/SightFeature.js';
import { isJson, isRecord, readList, type JsonValue } from '../json.js';
import type { Mind } from '../mind/mind.js';
import { seedOf } from '../random.js';
import { orList } from '../text.js';
import { holderMove, pay, settleDeal } from './deal.js';
import { alongPath, faceAt, FORMATIONS, readFacing, stepToward, STRAIGHT, type FaceSpec } from './formation.js';
import { fromLattice, groundAxes, toLattice, type Axes } from './axes.js';
import { axesOf, poseOf } from './lookup.js';
import { createAt, findRoute, pointGoal, type RouteWorld } from './route.js';
import { areaShape, baseSpot, reachAlong, brokenBy, defaultShapes, drawsArea, drawsBox, shapeSourceOf, ontoFitting, gapOf, groundAt, heightsOf, liftOf, RUN_HALF_WIDTH, isNearWay, liesWithin, middleOf, pathOf, rectsOf, svgBoxOf, svgPathOf, TOUCH, type BaseSpot, type Footing, type Heights, type Rect, type ShapeSource, type SpotAsk } from './placement.js';
import { areaGround, Ground, renameBase, type GroundNames } from './points.js';
import { SpotNet } from './SpotNet.js';
import { walkwayBetween, walkwayMargin, type WalkwayEnd, type WalkwayGround } from './walkway.js';
import { add, centroid, distance, dot, sub, unit } from './vec.js';
import { RESERVED_TAGS, type HostWorld, type Outcome, type Pose, type Shape, type Vec } from './world-types.js';
import { Formation, hasTravel, PlacePart, PersonaPart, Side, ThingLayer, Travel, type AskedPlace, type BuildStep, type CharacterKind, type CountFormation, type Facing, type FormationAsk, type FormationSpec, type LineFacts, type WayFormation, type GroundPlace, type Made, type PlaceRow, type Placement, type Repel, type Settled, type SpawnKind, type StandingGround, type ThingKind, type Worldbuilding } from './worldbuilding-types.js';
import { compact, defined, getOrAdd, groupBy, isEqual, mapValues, maxBy, minBy, range, uniq, uniqBy } from '../utils/collections.js';
import { round } from '../utils/numbers.js';

/** How many places beyond its sight a gamemaster with a vantage is told of. */
const FARTHER = 8;

/** Two things it made cut through each other once they overlap by more than this, in paces. Less is touching, or rounding. */
const OVERLAP = 0.3;

/** How many places each landmark a builder is shown is told from, by its paces and the compass. */
const LAND_REFS = 3;

/** How many paces a spot of the ground is across when nothing says. */
const SPOT_PACES = 10;
/** Draws where each spot of the ground lies, so every game's spots lie alike. */
const SPOT_SEED = seedOf('spots');

/** Paces the middle of a built thing is looked for past the way it may stand by: none reaches farther from its middle. */
const BUILT_REACH = 24;
/** The width, in paces, kept clear for a path that people walk on: room for two side by side, and a little more. */
const WALKWAY = 3;

/** What a mind writes to place something by itself, which a runner without a body cannot be placed by. */
const ME = 'me';
/** Each word for itself a mind may place by: `me`, or `you`, as its map names where it looks from. */
const SELF_WORDS:ReadonlySet<string> = new Set([ME, 'you']);

/** What a save keeps of world-building: the journal folded, and the highest number each base name has had. */
export interface WorldbuildingJSON {
	steps:BuildStep[];
	last:{ readonly [name:string]:number };
	/** The land plan's landmarks, by the names they were shown by. */
	landmarks?:{ readonly [name:string]:number };
	/** The map's history, where the host gives what changed. */
	history?:MapHistoryJSON;
}

/** Commits of the map's history kept unless the options say. */
const HISTORY_KEPT = 16;

/** A list of names and words, read as `id`s are: in its writer's names. */
const NAMES = { kind: 'string[]?', holdsIDs: true } as const satisfies ArgSpec;

/** The args that each name what a thing is put by. */
const ANCHORS = ['from', 'on', 'by', 'under', 'in', 'against'] as const;
/** The args that each name what a thing is put by, `spawn`'s `along` too: a count beside a line. */
const PUT_BY = [...ANCHORS, 'along'] as const;

/** The side word `along` takes for both sides of a line, as with none said. */
const BOTH_SIDES = 'both';

/** The sides to try, in order, when a thing is put by or against another with no side said and the first spot fails. */
const SIDE_ORDER:readonly string[] = [Side.East, Side.South, Side.West, Side.North];

/** Two footprints meet when the gap between them is at most this, in paces. */
const MEETS = 0.01;

/** The args whose words may each name a thing: where one is put, and the way to it or that it faces. */
const NAMING = [...PUT_BY, 'through', 'toward', 'facing', 'back_to'] as const;
/** How far, among the ways of `toward`: `3`, or `distance=3`; the number is its first group. */
const PACES_WORD = /^(?:distance\s*=\s*)?(\d+(?:\.\d+)?)$/;

/** The args of `zone` and `lay` that each name a place the land is laid from or runs by. */
const LAND_PLACES = ['at', 'a', 'b', 'past'] as const;

/** Where a world-making verb puts something: one placement syntax for all of them (`Placement`). */
const PLACE_ARGS = {
	from: 'id?', toward: NAMES, toward_amount: { kind: 'number?', min: 0 }, distance: 'number?', in: 'id?', by: NAMES, under: 'id?', against: NAMES, on: 'id?',
} as const satisfies VerbArgMap;

/** For `spawn`, `move` and `copy`: which way the thing faces, and whether `force` puts it there however close it is to what repels it. */
const FACE_ARGS = { facing: NAMES, back_to: 'id?', force: 'bool?' } as const satisfies VerbArgMap;

/** What `through` means: the points a kind with a line runs through ({@link ThingKind.line}), or a count stands along. */
const THROUGH_MEANING = 'the points it runs through: [A, B] is one straight line from A to B, each point more goes on from the last; to close a shape, end at the point it began at; a count of things stands along it';

/** What `svg` means: a line for a kind that runs through points, else a box the thing stands in, in map paces. */
const SVG_MEANING = 'drawn on the map, in paces as the map\'s SVG: a path d for what runs along a line, instead of through ("M 4 13 L 10 13"); for anything else, a <rect> it stands in, as big as the rect where it has a width and depth (<rect x="4" y="9" width="6" height="5"/> is 6 across and 5 deep)';

/** Shown beside the kinds: how to place a thing exactly. A model that works out the SVG first follows the shape. */
const SVG_FIRST = 'To put something exactly where it goes, first work it out as SVG from the map, as a coder would: a path d for what runs along a shape, a <rect> for anything else; then put it in spawn\'s svg arg.';

/** How many paces off the points shown round a thing lie. */
const RING_PACES = 3;

/** What each placement arg means: one wording for every verb that places. `toward_amount` and `distance` are two ways to say how far. */
const PLACE_MEANINGS:{ readonly [arg in keyof typeof PLACE_ARGS]:string } = {
	from: 'a thing it starts from (alone: right where that thing is)',
	toward: 'a side or a thing: the way from there',
	distance: 'paces along that way (default 1)',
	toward_amount: '0 to 1: instead of distance, the share of the way to a toward thing',
	in: 'a place or thing it is inside, or someone who carries it',
	by: 'a thing it is beside, or [thing, side]: by=[ThingA, south] is a pace south of ThingA; beside a line that bends it goes inside the bend unless a side is said, by=[LineA, outside] outside it',
	under: 'a thing it is beneath',
	against: 'a thing it touches, or a side of the in/from thing, or [thing, side]: against=[ThingA, back] touches the back of ThingA, and in=ThingA, against=north is inside ThingA, on its north side; a side is north, south, east, west, or front, back, left or right by how the thing faces, or inside or outside a line that bends (the corner it holds, or round its back)',
	on: 'a thing it stands on, or someone who holds or wears it',
};

/** And which way it faces. */
const FACE_MEANINGS:{ readonly [arg in keyof typeof FACE_ARGS]:string } = {
	facing: 'a side or a thing, or a list ending in one turn word: left, right, bit_left, bit_right (inward or outward in a formation)',
	back_to: 'a thing: its back is to it',
	force: 'true: this one thing goes exactly there, however close to others, but never over or inside them',
};

/** What a character's kind may vary, as `spawn` says it. */
const CHARACTER_MEANINGS = {
	role: 'a character\'s role',
	traits: 'a character\'s traits',
	feeling: 'what a character feels at first',
	backstory: 'what a character remembers of its past',
	carrying: 'what a character carries or a thing holds, as {"ItemA":12}',
	arc: 'the steps a character takes first, written in { }',
	group: 'a group the characters join, one mind thinking for them all: the group of that name, else a new one. Those who want the same go in one group; leave it out only for one who wants things of its own',
	like: 'who a character is inside, one of its templates',
} as const;

/**
 * `spawn` called with the game's own kinds, beside things of no kind (`ThingA`): one that is a `thing`, one that is a
 * `person`, and one that runs along a `line`, where it has one.
 */
function spawnExamples({ thing = 'KindA', person = thing, line }:{ thing?:string; person?:string; line?:string }):string[] {
	return [
		`spawn(${thing}, from=ThingA, toward=east, distance=3) is 3 paces east of ThingA`,
		`spawn(${person}, count=2, on=ThingA, back_to=ThingB)`,
		`spawn(${thing}, in=PlaceA, facing=[ThingA, bit_right])`,
		`spawn(${person}, count=4, formation=circle, from=PlaceA, facing=outward)`,
		`spawn(${thing}, count=6, formation=scatter, in=PlaceA)`,
		`spawn(${person}, against=[ThingA, front]) stands in front of ThingA`,
		...line === undefined ? [] : [`spawn(${line}, through=[ThingA.north3_west3, ThingA.north3_east3]) runs past ThingA, 3 paces north of it`],
	];
}

/** The world-building verbs (`withWorldbuilding`), each there when the host gives the callback it runs on. */
export const WORLDBUILDING_VERB_DEFS = {
	spawn: {
		args: {
			kind: 'string', as: 'string?', count: 'number?', along: NAMES, through: NAMES, svg: 'string?', ...PLACE_ARGS,
			formation: 'string?', paces: 'number?', ...FACE_ARGS,
			role: 'string?', traits: 'string[]?', feeling: 'string?', backstory: 'text?', carrying: 'bundle?', arc: 'arc?', group: 'string?',
		},
		help: 'puts something new down',
		meanings: { along: 'a thing with a line (a road, a wall): a count stands along both sides of it; along=[ThingA, north] along its north side only', through: THROUGH_MEANING, svg: SVG_MEANING, ...PLACE_MEANINGS, paces: 'paces apart in a formation', ...FACE_MEANINGS, as: 'its name', count: 'how many', ...CHARACTER_MEANINGS },
		examples: spawnExamples({}),
		channels: Channel.None,
	},
	move: {
		args: { thing: 'id', back: 'bool?', width: 'number?', depth: 'number?', ...PLACE_ARGS, ...FACE_ARGS },
		help: 'puts a thing somewhere else, turns it, or resizes a building',
		meanings: { back: 'true: where it was before its last move, as it stood (nothing else needed)', ...PLACE_MEANINGS, ...FACE_MEANINGS },
		examples: ['move(ThingA, by=ThingB) puts it beside ThingB, wherever it stood', 'move(ThingA, from=ThingB, toward=north, distance=4)', 'move(ThingA, back=true)', 'move(ThingA, width=8, depth=6) makes it 8 by 6 paces where it stands'],
		channels: Channel.None,
	},
	copy: {
		args: { thing: 'id', as: 'string?', ...PLACE_ARGS, ...FACE_ARGS },
		help: 'a copy with what it holds',
		meanings: { ...PLACE_MEANINGS, ...FACE_MEANINGS, as: 'its name' },
		examples: ['copy(ThingA, as=ThingB, from=PlaceA, toward=south, distance=2)'],
		channels: Channel.None,
	},
	remove: { args: { thing: 'id' }, help: 'takes a thing or a character away', channels: Channel.None },
	dig: { args: { name: 'string', width: 'number', depth: 'number', ...PLACE_ARGS }, help: 'makes open ground, width by depth paces, where there was none, with nothing on it: dig(PlaceA, width=10, depth=8, from=ThingA, toward=north, distance=12); dig(PlaceB, width=5, depth=4, in=PlaceA)', channels: Channel.None },
	furnish: {
		args: { place: 'string[]', part: { kind: 'string?', names: Object.values(PlacePart) } },
		help: 'new furniture for a building or room, part=outside its grounds only: furnish(PlaceA, part=outside); furnish([PlaceA, PlaceB])',
		channels: Channel.None,
	},
	clear: {
		args: { place: 'string[]', except: 'string[]?' },
		help: 'takes the furniture out of a building or room but for the except kinds: clear(PlaceA); clear([PlaceA, PlaceB], except=[KindA])',
		channels: Channel.None,
	},
} as const satisfies { [verb:string]:VerbDef };

/** {@link WorldbuildingFeature}'s settings. */
export interface WorldbuildingOptions<TEntity = unknown> {
	/**
	 * Who may change the world with its verbs; a granted step (an item's effect, an alias: `RunnerCall.isGranted`) may too.
	 * What another feature's verb changes is journaled for anyone whose own kit gave it that verb too (an inventor's
	 * `add_control`). Default: gamemasters.
	 */
	canBuild?:(runner:ArcRunner<TEntity>)=>boolean;
	/** Most changes one runner makes per thought; the rest are refused and it is told so. Default 24. */
	steps?:number;
	/** How many paces a spot of the ground is across ({@link Worldbuilding.getGround}), a whole number of 4 or more. Default 10. */
	spots?:number;
	/**
	 * The land plan: with it and the host's `land`, a builder lays out zones of these kinds on named landmarks (`zone`),
	 * lays lines of its kinds between them (`lay`), and is shown the landmarks and kinds in place of the spots. Landmarks,
	 * zones and a grid zone's lots are places the other verbs put things by.
	 */
	land?:LandSurveyOptions;
	/** Commits of the map's history kept, where the host's `commit` gives what changed. Default 16. */
	historyKept?:number;
}

/** A change to make: what the host did, the IDs it made, and what its maker is told besides. Its `undo` leaves what `kept` names of them. */
type Applied = Omit<Made, 'undo'> & { undo?:(kept?:ReadonlySet<string>)=>void; ids?:string[] };

/** A change that can be taken back: who made it, and what it made or moved, as found then. */
interface Built<TEntity> {
	step:BuildStep;
	runner:ArcRunner<TEntity>;
	found:ReadonlyMap<string, unknown>;
	undo:(kept:ReadonlySet<string>)=>void;
}

/** A line of a conversation that says what `steps` did, and what rewrites it. */
interface ActsLine {
	steps:readonly BuildStep[];
	reword:(text:string)=>void;
}

/** What a thing was put on, in or under. */
interface Relation {
	ground:string;
	mode:'on' | 'in' | 'under';
}

/** The ground under a thing: the points it stands on, the rectangles it covers, how low and high it reaches, and whether it runs through points. */
interface Underfoot {
	points:Vec[];
	rects:readonly Rect[];
	heights?:Heights;
	isRun:boolean;
}

/** One kind of ground under a thing: how many of its points are on it, and where (` at its northeast end`, empty when it is all of it). */
interface GroundUnder {
	ground:string;
	count:number;
	way:string;
}

/** Where one thing goes, with a note for its maker about that spot. */
interface Placed<TEntity> extends Settled<TEntity> {
	note?:NamingText;
}

/** Where the thing of a step at an index goes, or why it cannot; of a `count`, why one is left out ({@link Repel}). */
type Placer<TEntity> = (i:number)=>Placed<TEntity> | NamingText | { leftOut:string };

/** Why one of a step breaks what repels ({@link Repel}): as its maker reads it, and in a few words when it is left out of a count. */
interface Broken {
	reason:NamingText;
	leftOut:string;
	/** The thing it is too close to, when only spacing is broken: the case `force` overrides. */
	crowdedBy?:NamingText;
	/** No slide mends it: it breaks what it is put in. */
	isFinal?:boolean;
}

/** Paces round the spot asked for that the library slides a thing to keep what repels it ({@link Repel}). */
const SLIDE = 16;

/** Points a search for a way past a thing being placed looks at before it counts the way cut. */
const ROUTE_CAP = 512;

/**
 * The world-building verbs (`withWorldbuilding`): `spawn`, `move`, `copy`, `remove`, `dig`, `furnish`, `clear`, each there
 * when the host gives the callback it runs on ({@link Worldbuilding}), placed by names (`Placement`), never by numbers.
 * Every change another feature reports a builder made, or one whose kit gave it the verb ({@link Feature.changeMade}: a dial tuned, a recipe set), is
 * journaled with them, counted against its steps, and replayed through its own verb as the runner that made it.
 * With a land plan (its `land` option), `zone` and `lay` lay out land on named landmarks ({@link LandSurvey}).
 * Every change is journaled with the seed it was made with and replayed on load, but for what the game saves itself
 * (`isSavedByGame`). A character's kind is a body the host makes and a character the library adds. Steps chained with
 * `&&` stand or fall together: when one fails, the changes its chain already made are taken back. A game takes back all
 * that was made since it said so, with no model asked ({@link markUndo}, {@link undo}).
 */
export class WorldbuildingFeature<TEntity = unknown> extends Feature<TEntity> {
	public override readonly order = 60;
	public override readonly saveKey = 'worldbuilding';
	private _host:Worldbuilding<TEntity> = {};
	private _options:WorldbuildingOptions<TEntity> = {};
	private _journal:BuildStep[] = [];
	/** The changes of the journal that ended by themselves ({@link changeEnded}), which a save leaves out. */
	private readonly _ended = new WeakSet<BuildStep>();
	/** The highest number each base name has had (`Wolf`: 3 once `Wolf3` was made), so a number never comes back. */
	private _last:{ [name:string]:number } = {};
	/** Each runner's chain so far: each change of it that can be taken back, newest last. */
	private readonly _chains = new Map<string, Built<TEntity>[]>();
	/** What each runner's chain so far did, to stand in its mind's conversation once it stands. */
	private readonly _acts = new Map<string, BuildStep[]>();
	/** What {@link undo} takes back, oldest first, and the lines that tell of it; none before the first {@link markUndo}. */
	private _since:{ built:Built<TEntity>[]; lines:ActsLine[] } | undefined;
	/** The newest thing made of each kind, by the kind: what the kind's name stands for where no thing has it. */
	private readonly _newest = new Map<string, string>();
	/** Changes each mind's runner made since that mind last thought. */
	private readonly _made = new Map<string, number>();
	/** What each mind is told in its next thought of the kinds it spawned ({@link SpawnKind.afterSpawn}), by the mind. */
	private readonly _afterSpawn = new Map<string, Set<string>>();
	private _changed = false;
	/** Each builder's changes since its building was last at rest ({@link Feature.buildEnded}). */
	private readonly _unsettled = new Map<ArcRunner<TEntity>, BuildStep[]>();
	/** A journal was loaded and is not replayed yet ({@link replayJournal}). */
	private _isReplayDue = false;
	/** The signal every replayed step runs with: what other features report as one is in the journal already, made now or later. */
	private readonly _replay = new AbortController().signal;
	/** The land plan, when the options give one. */
	private _land:LandSurvey | undefined;
	/** The serial of the newest step made ({@link BuildStep.serial}). */
	private _serial = 0;
	/** The map's history: a commit for each tick the host says what changed. */
	private _history = new MapHistory(HISTORY_KEPT);

	/** Every change still standing, oldest first. */
	public get journal():readonly BuildStep[] {
		return this._journal;
	}

	/** Whether `name` is a kind the game's `spawn` puts down. */
	public isKind(name:string):boolean {
		return Object.hasOwn(this._host.getKinds?.() ?? {}, name);
	}

	/** Whether anything made since {@link markUndo} can be taken back. */
	public get canUndo():boolean {
		return this._since !== undefined && this._since.built.length > 0;
	}

	/** From here on, what is made can be taken back as one ({@link undo}); what could be until now stands for good. No save keeps it. */
	public markUndo():void {
		this._since = { built: [], lines: [] };
	}

	/**
	 * Takes back all that was made since {@link markUndo}, the newest first, whoever made it: each is stopped first, its thought
	 * and what would wake it too. What cannot be taken back stands, and the rest goes anyway: a change the game gave no
	 * `undo` for, a character removed, and what was taken away or carried off since. No mind thinks for it, and the
	 * conversation and memories of who made it no longer say that it stands.
	 */
	public undo():void {
		const { built, lines } = this._since ?? { built: [], lines: [] };
		for (const runner of new Set(built.map((one) => one.runner))) {
			if (runner.mind) {
				internalsOf(this.director).runners.stopThinking(runner.mind);
				runner.mind.lastResult = undefined;
			}
			runner.replaceProgram();
			this.settleChain(runner);
		}
		const undone = new Map<BuildStep, BuildStep>();
		for (const one of [...built].reverse()) {
			const back = this.takeBack(one);
			if (back) {
				undone.set(one.step, back);
				idsOf(back).forEach((id) => one.runner.mind?.forgetRestingOn({ made: id }));
			}
		}
		for (const { steps, reword } of lines.filter((line) => line.steps.some((step) => undone.has(step)))) {
			reword(actsText(steps.flatMap((step) => {
				const back = undone.get(step);
				return [...this._journal.includes(step) ? [actOf(step)] : [], ...back ? [`undone: ${actOf(back)}`] : []];
			})));
		}
		this.markUndo();
	}

	public configure(host:Worldbuilding<TEntity>, options:WorldbuildingOptions<TEntity>):this {
		this._host = host;
		this._options = { ...this._options, ...defined(options) };
		this._history.kept = this._options.historyKept ?? HISTORY_KEPT;
		const spots = this._options.spots ?? SPOT_PACES;
		if (!Number.isInteger(spots) || spots < 4) {
			throw new Error(`withWorldbuilding: spots must be a whole number of 4 or more, not ${spots}`);
		}
		const land = this._options.land;
		this._land = land && new LandSurvey(land, {
			host: () => this._host,
			axes: () => axesOf(this.director.world),
			steps: () => this._journal,
			isTaken: (name) => this.isNameTaken(name),
			isClear: (kind, id, pose, params) => this.isClear(kind, id, pose, params),
			isBuiltAlong: (from, to, reach) => this.isBuiltAlong(from, to, reach),
			runLine: (step, world, formation, through, width) => {
				const points = pathOf(world, through);
				const row = this.wayRow(this.formations(world), [formation]);
				return isRefusal(points) ? points : writtenText((name) => row.run(this.formationAsk(world, step, row, { at: middleOf(points), line: points.map((point, i) => ({ point, id: through[i] })), count: 1, apart: 0, size: width / 2 }), name));
			},
		});
		return this;
	}

	/** The land plan the builders lay out, when there is one. */
	public get land():LandPlan | undefined {
		return this.landShown() ? this._land!.plan : undefined;
	}

	/** Whether builders lay out land: the options give a plan, and the host draws it. */
	private landShown():boolean {
		return !!this._land && !!this._host.land;
	}

	public override install():void {
		const host = this._host;
		const given:{ readonly [verb in keyof typeof WORLDBUILDING_VERB_DEFS]:unknown } = {
			spawn: host.spawn && host.getKinds, move: host.move, copy: host.copy, remove: host.remove, dig: host.dig, furnish: host.furnish, clear: host.clear,
		};
		const params = this.paramArgs();
		this.director.withVerbs((v) => {
			const defs:{ readonly [name:string]:Omit<VerbDef, 'args'> & { args:VerbArgMap } } = WORLDBUILDING_VERB_DEFS;
			for (const [name, def] of Object.entries(defs)) {
				if (given[name as keyof typeof given]) {
					v.add(name, { ...def, ...name === 'spawn' ? this.spawnShape(def.args, def.meanings ?? {}, params) : {}, handler: (call:RunnerCall<TEntity>) => this.run(call) });
				}
			}
			for (const [name, def] of Object.entries(this.landShown() ? this._land!.verbDefs() : {})) {
				v.add(name, { ...def, handler: (call:RunnerCall<TEntity>) => this.run(call) });
			}
		});
	}

	/**
	 * `spawn`'s args, their meanings and its examples for the kinds and formations the host gives: the formations that
	 * place a count by name, each with its own args, what runs along lines, a character's
	 * `arc` and `group` only where there is a character's kind, and each part only where some kind `varies` it, as a model
	 * fills in every field a reply's schema offers.
	 */
	private spawnShape(args:VerbArgMap, meanings:{ readonly [name:string]:string }, params:{ [arg:string]:VerbArgKind }):{ args:VerbArgMap; meanings:{ [name:string]:string }; examples:string[] } {
		const named = Object.entries(this._host.getKinds?.() ?? {});
		const kinds = named.map(([, one]) => one);
		const nameOf = (isIt:(one:CharacterKind<TEntity> | ThingKind)=>boolean):string | undefined => named.find(([, one]) => isIt(one))?.[0];
		const characters = kinds.filter((one) => one.type === 'character');
		const templates = characters.length > 0 ? Object.keys(this._host.getTemplates?.() ?? {}) : [];
		const lineArgs = this.hasRunning() ? ['along', 'through'] : [];
		const parts = new Set<string>([...lineArgs, 'svg', ...characters.length > 0 ? ['arc', 'group'] : [], ...templates.length > 0 ? ['like'] : [], ...kinds.flatMap((kind) => kind.varies ?? [])]);
		const isOffered = (key:string):boolean => (!(key in CHARACTER_MEANINGS) && !['along', 'through', 'svg'].includes(key)) || parts.has(key);
		const rows = Object.entries(this.formations());
		const placing = rows.filter(([, row]) => row.type === 'count');
		// Each formation's own args stand where the facing args end, and their meanings after `paces`.
		const own = Object.fromEntries(Object.entries(args).filter(([key]) => isOffered(key)).flatMap(([key, spec]) => [
			[key, key === 'formation' ? { kind: 'string?', names: placing.map(([name]) => name) } : spec],
			...key === 'force' ? rows.flatMap(([, row]) => Object.entries(row.args ?? {})) : [],
		])) as VerbArgMap;
		const { kind, along, through: path, svg, as, count, arc, ...more } = own;
		const formation = orList(placing.map(([name, row]) => (row.help ? `${name} (${row.help})` : name)));
		return {
			// A reply's schema takes them in this order: with the params last, a model could write no place after `width=8`,
			// and with the name later, no points after it.
			args: { kind, as, count, ...along ? { along } : {}, ...path ? { through: path } : {}, ...svg ? { svg } : {}, ...params, ...more, ...templates.length > 0 ? { like: { kind: 'string?', names: templates } } : {}, ...arc ? { arc } : {} },
			meanings: Object.fromEntries([
				...Object.entries(meanings).filter(([key]) => isOffered(key)).flatMap(([key, text]) => (key === 'paces' ? [['formation', formation], [key, text], ...rows.flatMap(([, row]) => Object.entries(row.meanings ?? {}))] : [[key, text]])),
				...kinds.flatMap((one) => Object.entries(one.meanings ?? {})),
			]),
			examples: [...spawnExamples({ thing: nameOf((one) => one.type === 'thing' && !lineOf(one) && one.layer === undefined), person: nameOf((one) => one.type === 'character'), line: nameOf((one) => !!lineOf(one)) }), ...uniq(kinds.flatMap((one) => one.examples ?? []))],
		};
	}

	/** Whether some kind it spawns runs along a line. */
	private hasRunning():boolean {
		return Object.values(this._host.getKinds?.() ?? {}).some((kind) => !!lineOf(kind));
	}

	/**
	 * Every formation by name: the library's ({@link FORMATIONS}), the walkway laid in `world` (the world as named for
	 * the step, else the director's), the land plan's ({@link LandSurvey.getFormations}), and the game's over them
	 * ({@link Worldbuilding.getFormations}).
	 */
	private formations(world?:HostWorld<unknown>):{ readonly [name:string]:CountFormation | WayFormation } {
		const walkway:WayFormation = { type: 'way', run: (ask, name) => this.findWalkway(world ?? this.director.world!, ask.line ?? [], Math.max(WALKWAY, 2 * ask.size), name) };
		return { ...FORMATIONS, [Formation.Walkway]: walkway, ...this._land?.getFormations(), ...this._host.getFormations?.() };
	}

	/** The first of `names` that is a row of `rows` running a line, else the one that runs straight. */
	private wayRow(rows:{ readonly [name:string]:CountFormation | WayFormation }, names:readonly (string | undefined)[]):WayFormation {
		return [...names, Formation.Straight].map((name) => (name === undefined ? undefined : rows[name])).find((one) => one?.type === 'way') ?? STRAIGHT;
	}

	/**
	 * What each kind's params are to `spawn`: one optional arg each name, of the kind they all give it. The values are
	 * checked per kind as it is spawned. A param that is an arg of `spawn` or of a formation, a kind's formation that is
	 * none, or a land line kind's that runs no line, is the game's mistake.
	 */
	private paramArgs():{ [arg:string]:VerbArgKind } {
		const rows = this.formations();
		const own = [...Object.keys(WORLDBUILDING_VERB_DEFS.spawn.args), ...Object.values(rows).flatMap((row) => Object.keys(row.args ?? {}))];
		const out:{ [arg:string]:VerbArgKind } = {};
		for (const [name, { formation }] of Object.entries(this._options.land?.lines ?? {})) {
			if (formation !== undefined && rows[formation]?.type !== 'way') {
				throw new Error(`withWorldbuilding: the land's line kind ${name} has the formation '${formation}', which is none of ${Object.keys(rows).filter((row) => rows[row]!.type === 'way').join(', ')}`);
			}
		}
		for (const [name, kind] of Object.entries(this._host.getKinds?.() ?? {})) {
			if (kind.formation !== undefined && !rows[kind.formation]) {
				throw new Error(`withWorldbuilding: ${name}'s formation '${kind.formation}' is none of ${Object.keys(rows).join(', ')}`);
			}
			for (const [key, spec] of Object.entries(paramsOf(kind))) {
				const base = argBase(spec.kind);
				if (own.includes(key) || (out[key] && argBase(out[key]) !== base)) {
					throw new Error(`withWorldbuilding: ${name}'s param '${key}' ${own.includes(key) ? 'is an arg of spawn' : `is a ${argBase(out[key])} in another kind`}`);
				}
				out[key] = `${base}?` as VerbArgKind;
			}
		}
		return out;
	}

	/** What a step builds goes by the name it is given, each of several numbered from it, or else by its kind's, after the place it is put in. */
	public override isMaking({ verb, args }:Step, name:string):boolean {
		const base = name.replace(/\d+$/, '');
		const [as, kind] = [str(args.as as JsonValue), String(args.kind)];
		return verb === 'dig' || verb === 'zone'
			? args.name === name
			: verb === 'lay'
				? as === name
				: verb === 'copy'
					? (as ? as === name : base === String(args.thing).replace(/\d+$/, ''))
					: verb === 'spawn' && (name === kind || str(args.group as JsonValue) === name || (as
						? as === name || (base === as && Number(args.count) > 1)
						: base === kind || base === `${String(args.in)}${kind}`));
	}

	/** A builder commands whom `spawn` made. */
	public override canCommand(runner:ArcRunner<TEntity>, character:Character<TEntity>):boolean {
		return this.canBuild(runner) && this._journal.some((step) => step.verb === 'spawn' && idsOf(step).includes(character.id));
	}

	/** The landmarks `mind` is about to be shown first, named ({@link LandSurvey.nameSites}), when its runner may build. */
	public override async prepare(mind:Mind<TEntity>, chat:ModelChat):Promise<void> {
		if (this.landShown() && this.canBuild(mind.owner)) {
			await this._land!.nameSites(this.vantageOf(mind).pose?.point, chat);
		}
	}

	/** What `mind` reads of the places and of the kinds `spawn` puts down, and what each takes, when its runner may build. */
	public override promptPart(mind:Mind<TEntity>):PromptPart | undefined {
		// How to build, for who may and has a verb to: not a mind that only judges what is built.
		if (!this.canBuild(mind.owner) || !Object.keys(WORLDBUILDING_VERB_DEFS).some((verb) => mind.owner.activeVerbs().has(verb))) {
			return undefined;
		}
		const mayPut = mind.owner.currentKit.kinds;
		const kinds = Object.entries(this._host.spawn ? this._host.getKinds?.() ?? {} : {}).filter(([name]) => !mayPut || mayPut.includes(name));
		const places = this._host.getPlaces?.() ?? [];
		const templates = kinds.some(([, kind]) => kind.type === 'character') ? Object.entries(this._host.getTemplates?.() ?? {}) : [];
		// Shown only to who may build: showing a landmark names it.
		const land = this.landLines(mind, kinds.length > 0);
		const told = [...this._afterSpawn.get(mind.id) ?? []];
		this._afterSpawn.delete(mind.id);
		const lines = [
			...places.length > 0 ? [this.placesLine(mind, places)].filter(Boolean) : [],
			// The landmarks stand for the spots: beside them, a small model places zones on spots.
			...this.groundLines(mind, land.length === 0),
			// Said so that a small model does not order a unit to carry what it just spawned.
			...kinds.length > 0 ? ['spawn puts it exactly where its args say, at once: no one needs to carry or place it there.', 'Kinds you can spawn (what each takes):', ...kinds.map(([name, kind]) => kindRow(name, kind)), 'Nothing else can be made: asked for something not listed, build the listed kind that is the same thing by another name and say what you made; if none is, say so and build nothing.'] : [],
			SVG_FIRST,
			...compact([this.director.world?.geometry?.tiling]),
			// Said once, the thought after what it is about was spawned.
			...told,
			...templates.length > 0 ? ['Who a character may be inside (like=):', ...templates.map(([name, template]) => `- ${name}${template.help ? `: ${template.help}` : ''}`)] : [],
			...land,
		];
		return lines.length > 0 ? { section: lines.join('\n') } : undefined;
	}

	/**
	 * What each seen thing is on, in or under, as world-building last put it there, while it still lies within that thing's
	 * shapes: sight then says it in one phrase (`Apple on Table`). What the host says it is attached to stands.
	 */
	public override seen(body:TEntity, selfID:string, objects:SeenObject[]):SeenObject[] {
		const world = this.director.world;
		const put = world ? this.relations() : new Map<string, Relation>();
		const ids = new Set(objects.map((o) => o.id));
		const attached = put.size === 0 ? objects : objects.map((o) => {
			const relation = put.get(o.id);
			return !o.attachedTo && relation && ids.has(relation.ground) && liesWithin(world!, o.id, relation.ground, this.shapeSource(world!)) ? { ...o, attachedTo: relation.ground, attachMode: relation.mode } : o;
		});
		const viewer = internalsOf(this.director).runners.rows.get(selfID)?.runner;
		return world && viewer && this.canBuild(viewer) ? this.withFootings(world, attached, viewer) : attached;
	}

	/**
	 * Adds a note to each thing in `objects` that a builder made: the ground it stands on (`Wall (on sand, water)`, from the
	 * host's {@link Worldbuilding.getGround}) and the other made things it cuts through (`ThingA (on meadow, cuts through
	 * Rampart)`), and whom a line it made stops (`Rampart (on meadow, stops all)`, {@link LineFacts.stops}). The builder then
	 * sees what a player would see. Names are shown as `viewer` knows them. These never cut
	 * or get cut: characters, items, things on, in or under another, and things laid as ground or set in a wall
	 * ({@link ThingKind.layer}). Two things that run through points (walls that meet) do not cut each other, nor does a place.
	 */
	private withFootings(world:HostWorld<unknown>, objects:SeenObject[], viewer:ArcRunner<TEntity>):SeenObject[] {
		const axes = axesOf(world);
		if (!axes) {
			return objects;
		}
		const made = this.madeSteps();
		// A place with a size holds things, so nothing cuts it. A landmark (a Well) is a thing like any other.
		const places = new Set(this.getSizedPlaces().map(({ id }) => id));
		const kinds = this._host.getKinds?.() ?? {};
		const footings = new Map([...made].flatMap(([id, step]) => {
			const kind = kinds[this.kindOfMade(id) ?? ''];
			// Only what stands on the ground counts: not a character (it walks), not an item (it is carried), nor a thing put on, in or under another.
			const isHeld = ['on', 'in', 'under'].some((arg) => typeof step.args[arg] === 'string' && !places.has(String(step.args[arg])));
			const isStructure = kind?.type === 'thing' && kind.layer === undefined && !places.has(id) && !isHeld && !world.isItem?.(id);
			const one = isStructure ? this.underfootOf(world, id, step) : undefined;
			return one ? [[id, one] as const] : [];
		}));
		return objects.map((o) => {
			const step = made.get(o.id);
			// A thing laid as ground stands on nothing: its note would only name what was laid over its middle.
			const kind = kinds[this.kindOfMade(o.id) ?? ''];
			const isGround = kind?.type === 'thing' && kind.layer === ThingLayer.Ground;
			const own = step && !o.attachedTo && !isGround ? footings.get(o.id) ?? this.underfootOf(world, o.id, step) : undefined;
			// Whom a line it made stops, as its kind's row says: what a judge of where things are needs too.
			const stops = step ? factsText({ stops: lineOf(kind)?.stops }) : '';
			if (!own && !stops) {
				return o;
			}
			const words = own ? this.groundsUnder(own, axes).map(({ ground, way }) => `${ground}${way}`) : [];
			const cut = !own || !footings.has(o.id) ? [] : [...footings].filter(([id, other]) => id !== o.id && !(own.isRun && other.isRun) && own.rects.some((a) => other.rects.some((b) => gapOf(a, b, liftOf(own, other)) < -OVERLAP)));
			const notes = [...words.length > 0 ? [`on ${words.join(', ')}`] : [], ...cut.length > 0 ? [`cuts through ${cut.map(([id]) => viewer.mind?.nameOf(id) || id).join(', ')}`] : [], ...stops ? [stops] : []];
			return notes.length === 0 ? o : { ...o, note: [o.note, ...notes].filter(Boolean).join(', ') };
		});
	}

	/** What thing `id`, put down by `step`, stands on: a point each pace along its line, else the middle and near each corner of each shape, at its foot. */
	private underfootOf(world:HostWorld<unknown>, id:string, step:BuildStep):Underfoot | undefined {
		const axes = axesOf(world);
		const pose = poseOf(world, id);
		if (!axes || !pose) {
			return undefined;
		}
		const [east, north] = groundAxes(axes);
		const path = step.path;
		if (path) {
			const points = path.slice(1).flatMap((to, i) => {
				const steps = Math.max(1, Math.ceil(distance(path[i]!, to)));
				return range(steps + 1).map((k) => add(path[i]!, sub(to, path[i]!), k / steps));
			});
			const half = halfWidthOf(this._host.getKinds?.()[this.kindOfMade(id) ?? '']);
			const heights = heightsOf(axes, pose, defaultShapes(axes, this.shapeSource(world).spacing, 'thing'), path);
			return { points, rects: points.map((point):Rect => [dot(point, east) - half, dot(point, north) - half, dot(point, east) + half, dot(point, north) + half]), heights, isRun: true };
		}
		const shapes = this.shapeSource(world).shapesOf(id);
		const [rects, heights] = [rectsOf(axes, pose, shapes), heightsOf(axes, pose, shapes)];
		const foot = axes.up ? axes.up.map((v) => v * heights![0]) : east.map(() => 0);
		const points = rects.flatMap(([w, s, e, n]) => [[0.5, 0.5], [0.15, 0.15], [0.85, 0.15], [0.15, 0.85], [0.85, 0.85]].map(([u, v]) => add(add(foot, east, w + (e - w) * u!), north, s + (n - s) * v!)));
		return { points, rects, heights, isRun: false };
	}

	/**
	 * Each kind of ground under `own`, by the host's {@link Worldbuilding.getGround}: how many of its points are on it, and,
	 * on more than one kind, which end or side it is at, so a complaint about one end can be matched to it.
	 */
	private groundsUnder(own:Underfoot, axes:Axes):GroundUnder[] {
		const grounds = groupBy(compact(own.points.map((point) => {
			const ground = this._host.getGround?.(point);
			return ground === undefined ? undefined : { ground, point };
		})), (one) => one.ground);
		return [...grounds].map(([ground, at]) => {
			const rest = centroid([...grounds].flatMap(([other, them]) => (other === ground ? [] : them.map((one) => one.point))));
			const mean = centroid(at.map((one) => one.point))!;
			const way = rest === undefined || distance(mean, rest) < 1 ? '' : ` at its ${bearingOf({ point: rest }, { point: mean }, axes, BearingMode.Absolute)} ${own.isRun ? 'end' : 'side'}`;
			return { ground, count: at.length, way };
		});
	}

	/**
	 * Where things of `ids` stand on ground their kind does not fit on ({@link ThingKind.fitsOn}), in the game's own word
	 * for it: `9 of its 27 paces are on water, at its northeast end`. Put down by `step`.
	 */
	private misfitNote(world:HostWorld<unknown>, ids:readonly string[], step:BuildStep):NamingText | undefined {
		const axes = axesOf(world);
		const kinds = this._host.getKinds?.() ?? {};
		const notes = ids.flatMap((id):NamingText[] => {
			const kind = kinds[this.kindOfMade(id) ?? ''];
			const fitsOn = kind?.type === 'thing' ? kind.fitsOn : undefined;
			const own = fitsOn ? this.underfootOf(world, id, step) : undefined;
			if (!axes || !own || !fitsOn) {
				return [];
			}
			const unit = own.isRun ? 'paces' : 'parts';
			const words = this.groundsUnder(own, axes).filter(({ ground }) => !fitsOn(ground)).map(({ ground, count, way }) => `${count} of its ${own.points.length} ${unit} ${count === 1 ? 'is' : 'are'} on ${ground}${way && `,${way}`}`).join('; ');
			return words === '' ? [] : [ids.length > 1 ? (name) => `${name(id)}: ${words}` : words];
		});
		return notes.length > 0 ? joinNotes(notes) : undefined;
	}

	/** By id, the step that last placed each thing it made: the one that made it, or the move that put it where it is. */
	private madeSteps():Map<string, BuildStep> {
		const made = new Map<string, BuildStep>();
		for (const step of this._journal) {
			// Once moved, a thing stands where the move put it, not along the points it was made through.
			const moved = step.verb === 'move' && made.has(String(step.args.thing)) ? [String(step.args.thing)] : [];
			(step.verb === 'spawn' || step.verb === 'copy' ? idsOf(step) : moved).forEach((id) => made.set(id, step));
		}
		return made;
	}

	/** Who stands on, in or under what by the journal, the newest step of each thing: put elsewhere or taken away, it is not. A place is not a thing to be in. */
	private relations():Map<string, Relation> {
		const places = new Set((this._host.getPlaces?.() ?? []).map((place) => place.id));
		const out = new Map<string, Relation>();
		for (const step of this._journal) {
			const { verb, args } = step;
			const [on, under, inside] = [str(args.on), str(args.under), str(args.in)];
			const relation:Relation | undefined = on ? { ground: on, mode: 'on' } : under ? { ground: under, mode: 'under' } : inside && !places.has(inside) ? { ground: inside, mode: 'in' } : undefined;
			const ids = verb === 'spawn' || verb === 'copy' ? idsOf(step) : verb === 'move' || verb === 'remove' ? [String(args.thing)] : [];
			for (const id of ids) {
				if (relation) {
					out.set(id, relation);
				}
				else {
					out.delete(id);
				}
			}
		}
		return out;
	}

	/**
	 * Where the places stand: for a gamemaster with a vantage, those its sight does not show, by paces and compass from
	 * there, {@link FARTHER} of them (`Farther: the Mill 34 paces east`): the nearest of those numbered from each name, so ten
	 * Trees do not crowd out a Well, then the nearest others; else every one, from the first. What its sight does not
	 * notice (`notice`) is told neither way: `find` names it.
	 */
	private placesLine(mind:Mind<TEntity>, places:readonly PlaceRow[]):string {
		const world = this.director.world;
		const named = (id:string):string => mind.nameOf(id) || id;
		const vantage = mind.owner instanceof Gamemaster ? mind.owner.vantage : undefined;
		const from = vantage === undefined || !world ? undefined : poseOf(world, vantage)?.point;
		const axes = axesOf(world);
		const body = this.director.bodyOf(mind.thinkThread());
		const look = body === undefined ? undefined : this.director.getFeature(SightFeature)?.seenBy(body);
		const noticed = places.filter((place) => !look?.unnoticed.has(place.id));
		if (!from || !axes) {
			return placesRow(world, noticed, named);
		}
		const seen = new Set(look?.objects.map((o) => o.id));
		const far = noticed.flatMap((place) => {
			const point = place.id === vantage || seen.has(place.id) ? undefined : poseOf(world!, place.id)?.point;
			return point ? [{ name: named(place.id), point, away: distance(from, point) }] : [];
		}).sort((a, b) => a.away - b.away);
		const bases = far.map(({ name }) => name.replace(/\d+$/, ''));
		const isNearest = bases.map((base, i) => bases.indexOf(base) === i);
		const told = new Set([true, false].flatMap((first) => far.filter((one, i) => isNearest[i] === first)).slice(0, FARTHER));
		const rows = far.filter((one) => told.has(one)).map(({ name, point, away }) => {
			const where = Math.round(away) === 0 ? '(here)' : pacesToward(from, point, axes);
			return `${name} ${where}`;
		});
		return rows.length > 0 ? `Farther: ${rows.join('; ')}` : '';
	}

	/**
	 * The land as {@link LandSurvey.lines} says it, where builders lay out land, told from what matters now: whom `mind`
	 * looks from, what was built last, and the places its newest line heard and its first goal name, {@link LAND_REFS} of them.
	 */
	private landLines(mind:Mind<TEntity>, canSpawn:boolean):string[] {
		const world = this.director.world;
		if (!this.landShown() || !world) {
			return [];
		}
		const ground = internalsOf(this.director).ground(world);
		const last = this._journal.at(-1);
		const built = last && (last.verb === 'dig' || last.verb === 'zone' ? String(last.args.name) : idsOf(last)[0]);
		const named = `${mind.memory.lastHeard() ?? ''} ${mind.persona.goals[0]?.text ?? ''}`.match(/\b[A-Z]\w*/g) ?? [];
		const self = this.vantageOf(mind).id;
		const refs = uniq([self ?? '', built ?? '', ...named]).flatMap((id) => {
			const point = id ? poseOf(ground, id)?.point : undefined;
			return point ? [{ name: id === self ? 'you' : mind.nameOf(id) || id, point }] : [];
		});
		return this._land!.lines(refs.slice(0, LAND_REFS), canSpawn);
	}

	/** Whom `mind` looks from (a gamemaster's vantage, else its own runner) and where they stand, if anywhere. */
	private vantageOf(mind:Mind<TEntity>):{ id?:string; pose?:Pose } {
		const world = this.director.world;
		const id = mind.owner instanceof Gamemaster ? mind.owner.vantage : mind.owner.id;
		return { id, pose: world && id !== undefined ? poseOf(world, id) : undefined };
	}

	/** The net of spots over the ground, where the game says what its ground is. */
	private spots():SpotNet | undefined {
		const axes = axesOf(this.director.world);
		return this._host.getGround && axes ? new SpotNet(axes, this._options.spots ?? SPOT_PACES, SPOT_SEED) : undefined;
	}

	/**
	 * The ground as `mind` may name it: with `isSpotsShown`, the spot it looks from and the one ahead, with what is next to
	 * each; and, for a kind that runs through them, how points are named, those round whom it looks from and round what the
	 * newest line names.
	 */
	private groundLines(mind:Mind<TEntity>, isSpotsShown:boolean):string[] {
		const world = this.director.world;
		const { id, pose } = this.vantageOf(mind);
		const net = this.spots();
		const named = (who:string):string => mind.nameOf(who) || who;
		// A gamemaster places things by where it looks from as `me`, never by whom it looks from.
		const self = mind.owner instanceof Gamemaster ? ME : named(id!);
		const out:string[] = [];
		if (net && pose && isSpotsShown) {
			const here = net.nameAt(pose.point);
			const ahead = pose.facing && net.nameAt(add(pose.point, unit(pose.facing) ?? pose.facing, this._options.spots ?? SPOT_PACES));
			const row = (spot:string, what:string):string => `- ${spot} (${this._host.getGround!(net.find(spot)!.pose.point) ?? 'off the map'}), ${what}: ${net.neighborsOf(spot).map(([side, next]) => `${next} ${side}`).join(', ')}`;
			out.push(`Spots (a spot is a place, as in=${here}):`, row(here, id === mind.owner.id || self === ME ? 'you are here' : `${self} is here`), ...ahead && ahead !== here ? [row(ahead, 'looked at')] : []);
		}
		if (world && axesOf(world) && this.hasRunning()) {
			const who = pose ? self : 'ThingA';
			out.push(
				`Points (a point is a place on the ground, named by its paces from a thing or a ${isSpotsShown ? 'spot' : 'landmark'}): ${who}.north3 is 3 paces north of ${who}, ${who}.north3_east3 is 3 north and 3 east of it, ThingB.south2_west4 is 2 south and 4 west of ThingB. Any thing, any numbers.`,
				...pose ? [...ringOf(self, self === ME ? 'you' : undefined), `Things in a circle round it need no points: count=8, formation=circle, from=${self}, paces=${RING_PACES}.`, ...this.saidThings(mind).filter((other) => other !== id).flatMap((other) => ringOf(named(other)))] : [],
			);
		}
		return out;
	}

	/** The things in sight that the newest line said to `mind` names. */
	private saidThings(mind:Mind<TEntity>):string[] {
		const line = mind.memory.lastHeard();
		const body = line === undefined ? undefined : this.director.bodyOf(mind.thinkThread());
		const seen = body === undefined ? [] : this.director.getFeature(SightFeature)?.seenBy(body)?.objects ?? [];
		return seen.map((o) => o.id).filter((id) => new RegExp(`\\b${(mind.nameOf(id) || id).replace(/[^\w]/g, '.')}\\b`, 'i').test(line ?? '')).slice(0, 2);
	}

	/** Whether `runner` may change the world: a builder (`canBuild`, gamemasters by default). */
	private canBuild(runner:ArcRunner<TEntity>):boolean {
		return (this._options.canBuild ?? ((r) => r instanceof Gamemaster))(runner);
	}

	public override thoughtStarts(mind:Mind<TEntity>):void {
		this._made.delete(mind.id);
		// What its last reply made stands.
		this.settleChain(mind.voice);
	}

	/** A reply's join is written after its step, which may have run by then: known now, one that is no `&&` ended the chain. */
	public override stepStarts(runner:ArcRunner<TEntity>, step:Step):void {
		const block = this.blockOf(runner, step);
		const before = block?.[block.indexOf(step) - 1];
		if (before && (before.then ?? 'if_ok') !== 'if_ok') {
			this.settleChain(runner);
		}
	}

	/** The steps `step` is one of: its reply's so far, else its block in the program. */
	private blockOf(runner:ArcRunner<TEntity>, step:Step):Arc | undefined {
		return runner.replyOf(step)?.steps ?? blockOf(runner.arc ?? [], step);
	}

	/**
	 * A chain ends with the last step of its block, or one not joined on by `&&` (or `||` after a failure): its changes
	 * stand, or a failure takes them back, and its reason says so.
	 */
	public override stepEnded(runner:ArcRunner<TEntity>, step:Step, result:ArcResult):void {
		const chain = this._chains.get(runner.id);
		const failed = result.status === 'failed';
		// A reply still being written has steps to come; what it runs beside a program is in no program.
		const block = this.blockOf(runner, step);
		const isLast = !block || (block.at(-1) === step && runner.replyOf(step)?.isWhole !== false);
		const then = isLast ? 'always' : step.then ?? 'if_ok';
		if (chain && (failed ? then !== 'if_failed' : then !== 'if_ok')) {
			if (failed) {
				const undone = chain.reverse().filter((built) => this.takeBack(built));
				this._acts.delete(runner.id);
				// Said with why, so its maker builds on none of it.
				const why = result.reason ?? 'failed';
				if (undone.length > 0) {
					result.isChainTakenBack = true;
					result.reason = (name) => `${showNamingText(why, name)}; what the steps chained to it with && made was taken back`;
				}
			}
			this.settleChain(runner);
		}
	}

	/**
	 * `built` taken back, and out of the journal: gives what of its step was, if any. What of it is gone or carried off since
	 * is left as it is, and stays in the journal.
	 */
	private takeBack(built:Built<TEntity>):BuildStep | undefined {
		const { step, found, undo } = built;
		const world = this.director.world!;
		const isItem = (id:string):boolean => !world.isItem || world.isItem(id) || world.isItem(String(step.args.kind));
		// An item someone carries is found as its holder; another thing may be found anew, rebuilt.
		const isTaken = (id:string, was:unknown):boolean => {
			const now = world.find(id);
			return was !== undefined && now !== was && (now === undefined || isItem(id));
		};
		const kept = new Set([...found].flatMap(([id, was]) => (isTaken(id, was) ? [id] : [])));
		const since = this._since?.built;
		if (since?.includes(built)) {
			since.splice(since.indexOf(built), 1);
		}
		if (kept.size > 0 && kept.size === found.size) {
			return undefined;
		}
		undo(kept);
		this._changed = true;
		const back = without(step, kept);
		if (kept.size > 0) {
			Object.assign(step, without(step, new Set(idsOf(back))));
		}
		else if (this._journal.includes(step)) {
			this._journal.splice(this._journal.indexOf(step), 1);
		}
		this.markHandBuilt();
		return back;
	}

	/** What `runner`'s chain made stands: its mind's conversation says so, under what was asked, so it does not do that again. */
	private settleChain(runner:ArcRunner<TEntity>):void {
		const acts = this._acts.get(runner.id) ?? [];
		this._chains.delete(runner.id);
		this._acts.delete(runner.id);
		if (acts.length > 0 && runner.mind) {
			const reword = runner.mind.memory.noteConversation({ speakerID: runner.id, text: actsText(acts.map(actOf)) });
			this._since?.lines.push({ steps: acts, reword });
		}
	}

	/** After the moves of a tick that changed the world: the game rebuilds what it must, once. */
	public override afterMoves():void {
		if (this._changed) {
			this._changed = false;
			this.commit();
		}
		for (const [builder, steps] of this._unsettled) {
			if (!builder.busy) {
				this._unsettled.delete(builder);
				const standing = steps.filter((step) => this._journal.includes(step));
				internalsOf(this.director).features.forEach((feature) => feature.buildEnded(builder, standing));
			}
		}
	}

	/** The host rebuilds, and what it says changed is the map's next commit, with the build steps made since the last. */
	private commit():void {
		const changes = this._host.commit?.();
		if (!changes || Object.keys(changes).length === 0) {
			return;
		}
		const since = this._history.stepAt(this._history.numbers.at(-1) ?? -1) ?? 0;
		this._history.commit(changes, this._serial, this._journal.filter((step) => step.serial > since).map(actOf));
	}

	/** The map's history, one row per commit (`3: made Wall1, Wall2`), only the commits after `after`. Empty when the host cannot go back ({@link Worldbuilding.apply}). */
	public getHistory(after = 0):string[] {
		return this._host.apply ? this._history.rows(after) : [];
	}

	/** The number of the map's latest commit, or 0 when there is none. */
	public getLastCommit():number {
		return this._history.numbers.at(-1) ?? 0;
	}

	/**
	 * Takes back commit `number` and every one after it: the map as it stood at the commit before ({@link resetTo}), or
	 * before the first. Once old commits have gone for the kept number, the oldest kept has none before it to go back to.
	 */
	public revert(number:number):Outcome {
		if (!this._history.numbers.includes(number)) {
			return { ok: false, reason: `no commit ${number} to take back` };
		}
		return this.resetTo(this._history.numbers.filter((kept) => kept < number).at(-1) ?? 0);
	}

	/**
	 * The map as it stood at commit `number` (0: before the first): the host sets the keys that differ ({@link Worldbuilding.apply}), the
	 * journal is cut back to that commit, and the characters spawned since go. The commits after it are dropped.
	 */
	public resetTo(number:number):Outcome {
		const values = this._history.valuesAt(number);
		const newest = this._history.stepAt(number);
		if (!this._host.apply || !values || newest === undefined) {
			return { ok: false, reason: `no commit ${number} to go back to` };
		}
		const outcome = this._host.apply(values);
		if (!outcome.ok) {
			return outcome;
		}
		const isKept = (step:BuildStep):boolean => step.serial <= newest;
		for (const id of this._journal.filter((step) => !isKept(step) && step.verb === 'spawn').flatMap(idsOf)) {
			if (this.director.character(id)) {
				this.director.removeCharacter(id);
			}
		}
		this._journal = this._journal.filter(isKept);
		// What was cut is no longer there to take back.
		for (const [id, chain] of this._chains) {
			this._chains.set(id, chain.filter((built) => isKept(built.step)));
		}
		if (this._since) {
			this._since.built = this._since.built.filter((built) => isKept(built.step));
		}
		this._history.dropAfter(number);
		return outcome;
	}

	/**
	 * Every place of the ground that has a size, by name, and where it lies: the game's places with a width and a depth,
	 * and its places of the ground ({@link Worldbuilding.getGroundPlaces}).
	 */
	public getSizedPlaces():{ id:string; place:GroundPlace }[] {
		const world = this.director.world;
		const sized = (this._host.getPlaces?.() ?? []).flatMap(({ id, width, depth }) => {
			const point = width && depth && world ? this._host.getGroundPlace?.(id)?.point ?? poseOf(world, id)?.point : undefined;
			return point ? [{ id, place: { point, width: width!, depth: depth! } }] : [];
		});
		const ground = (this._host.getGroundPlaces?.() ?? []).flatMap((id) => {
			const place = this._host.getGroundPlace?.(id);
			return place ? [{ id, place }] : [];
		});
		return uniqBy([...sized, ...ground], ({ id }) => id);
	}

	public override toJSON():WorldbuildingJSON {
		return { steps: this.folded(), last: { ...this._last }, ...this._land ? { landmarks: this._land.toJSON() } : {}, ...this._history.numbers.length > 0 ? { history: this._history.toJSON() } : {} };
	}

	/** The journal of `json`: each step that reads as one, replayed ({@link replay}). */
	public override load(json:JsonValue | undefined):void {
		const save = isRecord(json) ? json : {};
		this._unsettled.clear();
		this.replay({
			steps: readList(save.steps, isBuildStep),
			last: isCountMap(save.last) ? save.last : {},
			...isCountMap(save.landmarks) ? { landmarks: save.landmarks } : {},
		});
		this._history = MapHistory.fromJSON(save.history, this._options.historyKept ?? HISTORY_KEPT);
		this._serial = Math.max(this._serial, ...this._history.numbers.map((one) => this._history.stepAt(one)!));
	}

	/**
	 * The journal of a save, replayed in order through the host but for what the game saves itself, and another feature's
	 * steps through their own verbs, as the runners that made them; then the game rebuilds once. The characters it spawned
	 * join at once, wired with the rest where the runners are not yet. Before they are, the replay waits for them
	 * ({@link runnersWired}) where a step's maker is not wired yet; once they are, it runs at once, and a step whose maker
	 * is gone stays in the journal, not made again. A game may hand it a build of its own ({@link toJSON}'s) to start a
	 * world from.
	 */
	public replay(save:WorldbuildingJSON):void {
		this._journal = structuredClone(save.steps);
		this._serial = Math.max(0, ...this._journal.map((step) => step.serial));
		this._last = { ...save.last };
		this._chains.clear();
		this._acts.clear();
		this._since = undefined;
		this._land?.load(save.landmarks);
		const kinds = this._host.getKinds?.() ?? {};
		const runners = internalsOf(this.director).runners;
		for (const step of this._journal.filter((one) => one.verb === 'spawn')) {
			const kind = kinds[String(step.args.kind)];
			const group = kind?.type === 'character' ? str(step.args.group) : undefined;
			// A group a gamemaster made is in no spec of the game's: it is made again, and the save says who is in it.
			if (group && !runners.collectiveSpecs.has(group)) {
				this.director.addCollective(group, { characters: {} });
			}
			for (const id of idsOf(step).filter((one) => kind?.type === 'character' && !runners.specs.has(one))) {
				const spec = this.characterSpec(kind as CharacterKind<TEntity>, id, step.args);
				// Wired with the rest, from the save, where they are not yet: their bodies come with the replay.
				if (runners.isWired) {
					this.director.addCharacter(id, spec);
					if (group) {
						this.director.character(id)!.collective = this.director.collective(group);
					}
				}
				else {
					runners.addSolo(id, spec);
				}
			}
		}
		this._isReplayDue = this._journal.length > 0;
		this.markHandBuilt();
		if (runners.isWired || this._journal.every((step) => step.by === undefined)) {
			this.replayJournal();
		}
	}

	/** A journal loaded before the runners were wired, with a step another runner made, is replayed now. */
	public override runnersWired():void {
		this.replayJournal();
	}

	/**
	 * The journal loaded last, replayed once: a step whose maker is gone stays in it, not made again, and one its maker's
	 * verb turns down now is logged.
	 */
	private replayJournal():void {
		const world = this.director.world;
		if (!this._isReplayDue || !world) {
			return;
		}
		this._isReplayDue = false;
		const { runners, dispatcher } = internalsOf(this.director);
		// Each step finds the lots as it found them live: a stock thing it moves is still on its lot.
		this._journal.forEach((step, i) => {
			this.markHandBuilt(this._journal.slice(0, i), step);
			const runner = step.by === undefined ? undefined : runners.rows.get(step.by)?.runner;
			if (step.by === undefined) {
				this.apply(step, world, true);
			}
			else if (runner) {
				void dispatcher.dispatch(runner, { verb: step.verb, args: step.args as Step['args'] }, runner.body, this._replay).then((result) => this.logFailed(step, result));
			}
		});
		this.markHandBuilt();
		// What the replay changed is in the history already.
		this._host.commit?.();
	}

	/** A replayed step of another feature's `result`, logged where it failed: it stays in the journal, not in the world. */
	private logFailed(step:BuildStep, result:ArcResult):void {
		if (result.status === 'failed') {
			this.director.log({ name: 'Worldbuilding', message: `replaying ${step.by}'s ${step.act ?? step.verb} failed: ${showNamingText(result.reason ?? 'refused')}`, error: true });
		}
	}

	/**
	 * The land's lots built on by hand ({@link LandSurvey.setHandBuilt}), which no fill takes: those the places of `done`
	 * and `doing` name, and those the things `done` moved or removed are named after, as they are the hand's now.
	 */
	private markHandBuilt(done:readonly BuildStep[] = this._journal, doing?:BuildStep):void {
		if (this.landShown()) {
			const words = (steps:readonly BuildStep[], keys:readonly string[]):string[] => steps.flatMap(({ args }) => keys.flatMap((key) => [args[key] ?? []].flat())).filter((word) => typeof word === 'string');
			const things = done.filter((step) => step.verb === 'move' || step.verb === 'remove');
			this._land!.setHandBuilt(words([...done, ...doing ? [doing] : []].filter((step) => !LAND_VERBS.includes(step.verb)), NAMING), words(things, ['thing']));
		}
	}

	/** One world-making step by `call.runner`: refused, or made, journaled and joined to its chain. */
	private run(call:RunnerCall<TEntity>):ArcResult {
		const { verb, runner } = call;
		const fail = (reason:NamingText):ArcResult => ({ status: 'failed', verb, reason });
		const world = this.director.world;
		if (!call.isGranted && !this.canBuild(runner)) {
			return fail('only a gamemaster changes the world');
		}
		if (!world) {
			return fail('this world cannot be changed (no withWorld)');
		}
		const kinds = runner.currentKit.kinds;
		if (verb === 'spawn' && !call.isGranted && kinds && !kinds.includes(String(call.args.kind))) {
			return fail(`you may spawn only ${kinds.join(', ') || 'nothing'}`);
		}
		const step = this.newStep(verb, { ...call.args } as BuildStep['args']);
		if (verb === 'move') {
			const back = step.args.back === true ? [...this._journal].reverse().find((had) => had.verb === 'move' && had.args.thing === step.args.thing && had.was) : undefined;
			if (step.args.back === true && !back) {
				return fail((name) => `${name(String(step.args.thing))} has not been moved`);
			}
			step.was = poseOf(world, String(step.args.thing));
			if (back) {
				// What a reply held to a schema fills in besides is not asked for.
				step.args = { thing: step.args.thing!, back: true };
				step.poses = [back.was!];
			}
		}
		// A lot it builds on is cleared of its stock thing first, so what it puts there has the room.
		this.markHandBuilt(this._journal, step);
		const done = this.apply(step, world, false, runner);
		this._journal.push(...done.ok ? [step] : []);
		// The lot of a stock thing it moved or took away is the hand's from here on.
		this.markHandBuilt();
		if (!done.ok) {
			return fail(done.reason ?? 'refused');
		}
		const found = verb === 'move' ? [String(step.args.thing)] : idsOf(step);
		this.keep(step, runner, done.undo, new Map(found.map((id) => [id, world.find(id)])));
		const misfit = ['spawn', 'move', 'copy'].includes(verb) ? this.misfitNote(world, found, step) : undefined;
		const { ids } = done;
		const note = done.note === undefined || misfit === undefined ? done.note ?? misfit : joinNotes([done.note, misfit]);
		const what = ids?.length ? madeText(ids, step) : undefined;
		const reason:NamingText | undefined = note === undefined ? what : (name) => (what === undefined ? showNamingText(note, name) : `${what} (${showNamingText(note, name)})`);
		return { status: 'ok', verb, reason, ...ids?.length ? { value: ids.length > 1 ? ids : ids[0], restsOn: { made: ids[0] } } : {} };
	}

	/** A builder's step of its own past its {@link WorldbuildingOptions.steps} this thought is refused. */
	public override refuses({ verb, runner }:RunnerCall<TEntity>):ArcResult | undefined {
		const reason = isOwn(verb) ? this.overSteps(runner) : undefined;
		return reason ? { status: 'failed', verb, reason } : undefined;
	}

	/** A builder's change of the world waits to be tried ({@link review}) where the game says what ground is where. */
	public override isReviewed(mind:Mind<TEntity>, { verb }:Step):boolean {
		return isOwn(verb) && !!this._host.getGround && this.canBuild(mind.voice);
	}

	/**
	 * Each part of `reply` tried on the world, each on what those before it made, and all taken back at once: where one
	 * reshapes the ground under a character, a note says so for the judges after, in the game's words for the ground
	 * (`part2.arc reshapes the ground under Pell, from meadow to water`). Its shape is its height
	 * ({@link Worldbuilding.getGroundFacts}) and whether the one standing there can stand on it
	 * ({@link Worldbuilding.canStandOn}); a ground that only looks different (grass to sand), or a thing put beside them, is
	 * no other shape. Only its own
	 * verbs' steps are tried; one that adds a character is not, nor what comes after it in its part. Turns nothing down
	 * itself.
	 */
	public override async review(reply:HeldReply<TEntity>):Promise<readonly Rejected[]> {
		const world = this.director.world;
		if (!world || !reply.parts.some((part) => part.some((step) => this.isReviewed(reply.mind, step)))) {
			return [];
		}
		const kinds = this._host.getKinds?.() ?? {};
		const heightAt = (point:Vec):number => this._host.getGroundFacts?.(point).height ?? 0;
		const isReshaped = (before:StandingGround, after:StandingGround, id:string):boolean => this._host.isReshaped?.(before, after, id)
			?? (before.height !== after.height || before.canStand !== after.canStand);
		const standing = this.director.characters().flatMap((character) => {
			const point = poseOf(world, character.id)?.point;
			return point ? [{ id: character.id, point }] : [];
		});
		const grounds = ():StandingGround[] => standing.map(({ id, point }) => {
			const ground = this._host.getGround!(point) ?? 'nothing';
			return { ground, height: heightAt(point), canStand: this._host.canStandOn?.(ground, id) ?? true };
		});
		const wordOf = ({ ground, height }:StandingGround):string => `${ground}${height === 0 ? '' : ` at level ${height}`}`;
		const [last, newest] = [{ ...this._last }, new Map(this._newest)];
		const undos:(()=>void)[] = [];
		try {
			for (const [i, part] of reply.parts.entries()) {
				const before = grounds();
				for (const step of part) {
					if (!isOwn(step.verb)) {
						continue;
					}
					if (kinds[String(step.args.kind)]?.type === 'character') {
						break;
					}
					const tried = this.apply(this.newStep(step.verb, structuredClone(step.args) as BuildStep['args']), world, false, reply.mind.voice);
					if (!tried.ok) {
						break;
					}
					undos.push(() => tried.undo?.());
				}
				const after = grounds();
				reply.notes.push(...standing.flatMap(({ id }, k) => (isReshaped(before[k]!, after[k]!, id) ? [(name:(id:string)=>string):string => `part${i + 1}.arc reshapes the ground under ${name(id)}, from ${wordOf(before[k]!)} to ${wordOf(after[k]!)}`] : [])));
			}
		}
		finally {
			undos.reverse().forEach((undo) => undo());
			this._last = last;
			this._newest.clear();
			newest.forEach((id, name) => this._newest.set(name, id));
		}
		return [];
	}

	/** A builder's change another feature would make past its steps is refused, but on a replay. */
	public override refusesChange({ runner, signal }:RunnerCall<TEntity>):string | undefined {
		return signal === this._replay ? undefined : this.overSteps(runner);
	}

	/**
	 * A change another feature made is journaled as world-building's own changes are, replayed on load through its verb as `runner`
	 * and taken back with its chain, where `runner` may change the world or its own kit gave it the verb (an inventor's
	 * `add_control`); never a granted step's (an item's effect, a thing's block), which is play.
	 */
	public override changeMade({ verb, args, runner, signal, isGranted }:RunnerCall<TEntity>, { act, undo, sets }:Change):void {
		if (signal === this._replay || (isGranted && !this.canBuild(runner))) {
			return;
		}
		const step:BuildStep = { ...this.newStep(verb, { ...args } as BuildStep['args']), by: runner.id, act, ...sets === undefined ? {} : { sets } };
		this._journal.push(step);
		this.keep(step, runner, undo);
	}

	/** A step of `verb` with `args`, seeded by where it stands in the journal and numbered after the newest. */
	private newStep(verb:string, args:BuildStep['args']):BuildStep {
		return { verb, args, seed: seedOf(verb, this._journal.length), serial: ++this._serial };
	}

	/** The changes journaled so far under `sets`, and those under a key it begins (`ui Hint at`), ended by themselves: a save leaves them out. */
	public override changeEnded(sets:string):void {
		this._journal.filter((step) => step.sets === sets || step.sets?.startsWith(`${sets} `)).forEach((step) => this._ended.add(step));
	}

	/** Why a builder's change this thought is refused: it made its {@link WorldbuildingOptions.steps} already. */
	private overSteps(runner:ArcRunner<TEntity>):string | undefined {
		const made = this._made.get(runner.mind?.id ?? runner.id) ?? 0;
		return this.canBuild(runner) && made >= (this._options.steps ?? 24) ? `no more changes for now (${made} made): see what stands, then go on` : undefined;
	}

	/**
	 * `step`, journaled, as `runner`'s change: in its mind's conversation once its chain stands, counted against its
	 * steps, and with `undo` taken back with its chain, `found` the things it made or moved as they were found then.
	 */
	private keep(step:BuildStep, runner:ArcRunner<TEntity>, undo?:Built<TEntity>['undo'], found:ReadonlyMap<string, unknown> = new Map()):void {
		if (runner.mind) {
			this._acts.set(runner.id, [...this._acts.get(runner.id) ?? [], step]);
		}
		const by = runner.mind?.id ?? runner.id;
		this._made.set(by, (this._made.get(by) ?? 0) + 1);
		this._changed = true;
		this._unsettled.set(runner, [...this._unsettled.get(runner) ?? [], step]);
		if (undo) {
			const built = { step, runner, found, undo };
			this._chains.set(runner.id, [...this._chains.get(runner.id) ?? [], built]);
			this._since?.built.push(built);
		}
	}

	/**
	 * Make `step` through the host: the things it names are found here, and the args keep their names, so a replay finds
	 * them again; new IDs are named and kept in its args, so a replay makes the same. `replay`: from a save, whose
	 * characters joined on load and whose blocks ran before. `by`: who asked, whose authority counts.
	 */
	private apply(step:BuildStep, given:HostWorld<unknown>, replay:boolean, by?:ArcRunner<TEntity>):Applied {
		const host = this._host;
		// The ground is named too: every feature's (its own spots, landmarks and zones), and the points off anything.
		const world = internalsOf(this.director).ground(given);
		const args = step.args;
		// What the game's own save holds is not made again; a spawned character is still the library's to add.
		const saved = replay && !!host.isSavedByGame?.(step);
		if (saved && step.verb !== 'spawn') {
			return { ok: true };
		}
		const rewrite = (keys:readonly string[], word:(text:JsonValue)=>JsonValue):void => keys.forEach((key) => {
			if (args[key] !== undefined) {
				args[key] = Array.isArray(args[key]) ? args[key].map(word) : word(args[key]);
			}
		});
		const isMe = (word:JsonValue | undefined):boolean => typeof word === 'string' && renameBase(word, (base) => (SELF_WORDS.has(base) ? '' : base)) !== word;
		const placing = [...NAMING, ...LAND_PLACES];
		if (by && !by.embodied && placing.flatMap((key) => args[key] ?? []).some(isMe)) {
			// Asked for "here" or "in front of me", models write `me` (or `you`, as its map has it) for where the gamemaster looks from.
			const vantage = by instanceof Gamemaster ? by.vantage : undefined;
			if (!vantage) {
				return { ok: false, reason: 'you have no body to place it by: name a place or a thing' };
			}
			const here = (word:JsonValue):JsonValue => (typeof word === 'string' ? renameBase(word, (base) => (SELF_WORDS.has(base) ? vantage : base)) : word);
			rewrite(placing, here);
		}
		if (LAND_VERBS.includes(step.verb)) {
			return this._land!.apply(step, replay, world);
		}
		if (step.verb === 'furnish') {
			return host.furnish!(placesOf(args), step.seed, Object.values(PlacePart).find((part) => part === args.part));
		}
		if (step.verb === 'clear') {
			return host.clear!(placesOf(args), exceptOf(args));
		}
		const putIn = step.verb === 'move' ? this.putIn(String(args.thing), str(args.in), given) : undefined;
		if (putIn) {
			return putIn;
		}
		const kinds = this._host.getKinds?.() ?? {};
		const kind = kinds[String(args.kind)];
		const isDrawn = typeof args.svg === 'string' && args.svg.trim() !== '';
		const isSized = !!kind && 'width' in paramsOf(kind) && 'depth' in paramsOf(kind);
		// An area drawn for a kind with a width and depth is filled, not run round its edge.
		const isFilled = isDrawn && isSized && drawsArea(String(args.svg));
		// A <rect> drawn for such a kind is its box, however thin: a strip of woods two cells deep, not a line down its middle.
		const isBoxed = isDrawn && isSized && drawsBox(String(args.svg));
		// A line drawn in svg stands for its points: for what runs along a line, round the edge of an area too; for a count of
		// anything else, a line alone, since an area drawn is a box to stand in.
		const isLineDrawn = isDrawn && !isFilled && !isBoxed && (!!lineOf(kind) || (!drawsArea(String(args.svg)) && countOf(args) > 1));
		const isLined = step.verb === 'spawn' && !!kind && (isLineDrawn || (Array.isArray(args.through) && args.through.length > 0));
		const runs = isLined && !!lineOf(kind);
		// What a reply held to a schema fills in (`through=[]`) is not asked for; what runs along a line is one, however
		// many are asked for.
		const unasked = [...runs ? ['count'] : [], ...isLined && !isLineDrawn ? ['svg'] : ['through']];
		unasked.forEach((key) => delete args[key]);
		const isUnsaid = (key:string):boolean => args[key] === undefined || args[key] === '' || (Array.isArray(args[key]) && args[key].length === 0);
		// A kind's name where no thing has it is the newest of that kind it made: a reply that spawns a Campfire, then
		// people facing the Campfire, means the one it named MeadowCampfire1.
		const newest = (word:JsonValue):JsonValue => (typeof word === 'string' ? renameBase(word, (base) => (kinds[base] && world.find(base) === undefined ? this._newest.get(base) ?? base : base)) : word);
		rewrite(NAMING, newest);
		// Put nowhere in particular, a thing goes by where the gamemaster looks from ("make a campfire" means here).
		const looksFrom = by instanceof Gamemaster && step.verb !== 'move' ? by.vantage : undefined;
		const said = [...PUT_BY, 'toward', 'distance', 'toward_amount', 'svg', 'through'].filter((key) => !isUnsaid(key));
		/** `why` with the args to change added, unless it names one. Args are named, never quoted with their values. */
		const blamed = (why:NamingText):NamingText => (name) => {
			const text = showNamingText(why, name);
			return /\(change \w+=|says where/.test(text) ? text : `${text} (${said.length > 0 ? `change ${orList(said.map((key) => `${key}=`))}` : `say where: ${orList(ANCHORS.map((key) => `${key}=`))}`})`;
		};
		const isAnywhere = !!looksFrom && !isLined && [...PUT_BY, 'toward', 'distance', 'svg'].every(isUnsaid);
		if (looksFrom && !isLined && PUT_BY.every(isUnsaid)) {
			args.from = looksFrom;
		}
		// A size, width by depth cells, both, for what has one; a reply held to a schema fills in 0.
		const size = step.verb === 'move' ? [num(args.width), num(args.depth)].filter((cells) => (cells ?? 0) > 0) : [];
		if (step.verb === 'move' && size.length === 0) {
			delete args.width;
			delete args.depth;
		}
		else if (step.verb === 'move' && !replay) {
			const thing = String(args.thing);
			if (!this.hasSize(thing)) {
				return { ok: false, reason: (name) => `${name(thing)} has no size to change` };
			}
			if (size.length < 2) {
				return { ok: false, reason: 'width and depth go together, both in paces' };
			}
		}
		// Put by nothing, a thing goes toward a side from where it stands, or is turned or resized there. Toward a thing may mean beside it.
		if (step.verb === 'move' && args.back !== true && ANCHORS.every(isUnsaid)) {
			const target = isUnsaid('toward') ? undefined : (args.toward as string[]).find((word) => poseOf(world, word));
			if (target !== undefined) {
				return { ok: false, reason: (name) => `${name(target)} is a thing: by=${name(target)} puts it beside it, and from=${name(String(args.thing))}, toward=${name(target)} moves it that way` };
			}
			if (!['toward', 'facing', 'back_to', 'width'].every(isUnsaid)) {
				Object.assign(args, { from: args.thing, ...isUnsaid('toward') ? { distance: 0 } : {} });
			}
		}
		// On the ground is where a thing stands anyway (a model writes `on=Ground` for "on the ground in front of me"), and so
		// is on the place it lies in, by what else it is put from.
		const floor = isUnsaid('from') || isUnsaid('on') ? undefined : world.find(String(args.on));
		if (str(args.on)?.toLowerCase() === 'ground' || (floor !== undefined && this._host.getPlaces?.().some(({ id, width }) => width !== undefined && world.find(id) === floor))) {
			delete args.on;
		}
		// Along a line is beside it: on the side said, else on both, as `[ThingA, both]` says too.
		const byWords = [isUnsaid('along') ? args.by : args.along].flat().map(str).filter((word) => word !== undefined && (isUnsaid('along') || word !== BOTH_SIDES));
		const [from, on, thing, under] = [args.from, args.on, args.thing, args.under].map(str);
		const [beside, bySide] = byWords;
		// A step replayed with its poses kept is put where it stood: nothing it named need still be there.
		const isPlaced = step.poses !== undefined && (replay || args.back === true);
		// What a load takes away again may be gone from the game's own save.
		const lost = saved || isPlaced || isLined || (replay && step.verb === 'remove') ? undefined : [from, on, thing, beside, under].find((id) => id !== undefined && world.find(id) === undefined);
		if (lost !== undefined) {
			// A side written for a thing: it goes toward that side, from what else is named, else from where it stands or would go.
			const start = [from, on, beside, under].find((id) => id !== undefined && id !== lost) ?? (step.verb === 'move' ? thing : looksFrom);
			const at = lost === thing ? undefined : PUT_BY.find((key) => [args[key]].flat().includes(lost));
			const isSide = lost !== thing && !!stepToward(world, lost, undefined, { point: [] });
			return { ok: false, reason: (name) => (isSide ? `${lost} is a side, not a thing: ${start === undefined ? 'say from=thing with' : `from=${name(start)},`} toward=${lost}` : `there is no ${name(lost)}${at === undefined ? '' : ` (change ${at}=)`}`) };
		}
		// A number among the ways is how far, in paces, written bare or as distance=3, unless distance= says.
		const pacesAmong = (args.toward as string[] | undefined)?.find((word) => PACES_WORD.test(word));
		if (pacesAmong !== undefined) {
			args.toward = (args.toward as string[]).filter((word) => word !== pacesAmong);
			args.distance ??= Number(PACES_WORD.exec(pacesAmong)![1]);
		}
		const words = args.toward as string[] | undefined;
		if (words?.length === 0) {
			// Written as an empty list, it is a way left out, not "right where from= is".
			return { ok: false, reason: 'toward names no way: give it a side or a thing, toward=south' };
		}
		// A share of the way to no thing, beside what says where, is only filled in.
		if (!words?.length || (num(args.distance) !== undefined && !words.some((word) => poseOf(world, word)))) {
			delete args.toward_amount;
		}
		const paces = args.toward_amount === undefined ? num(args.distance) : shareOfWay(world, num(args.toward_amount) ?? 0, from, words, num(args.distance));
		const against = readAgainst(world, args.against as string[] | undefined, from !== undefined || str(args.in) !== undefined);
		const face = readFacing(world, args.facing as string[] | undefined, str(args.back_to), step.verb === 'spawn' && countOf(args) > 1);
		if (!isPlaced && (isRefusal(paces) || isRefusal(against) || isRefusal(face))) {
			return { ok: false, reason: [paces, against, face].find(isRefusal) };
		}
		const ask:SpotAsk = { ...step.verb === 'move' ? { moving: thing } : {}, from, toward: words, distance: paces as number | undefined, in: str(args.in), by: beside === undefined ? undefined : { thing: beside, ...bySide === undefined ? {} : { side: bySide } }, under, on, against: against as SpotAsk['against'], ...isUnsaid('along') ? {} : { isAlong: true } };
		const rows = this.formations(world);
		if (isLined && !isPlaced && !(runs && step.path)) {
			const through = (args.through as JsonValue[] ?? []).map(String);
			const points = isLineDrawn ? svgPathOf(world, String(args.svg)) : pathOf(world, through);
			if (isRefusal(points)) {
				return { ok: false, reason: blamed(points) };
			}
			ask.line = points.map((point, i) => ({ point, ...isLineDrawn ? {} : { id: through[i] } }));
		}
		if (runs && !step.path) {
			// A line drawn is laid as drawn; through its points, it runs as the formation asked for or its kind's finds its way.
			const row = this.wayRow(rows, isLineDrawn ? [] : [str(args.formation), kind.formation]);
			const lineAsk = this.formationAsk(world, step, row, { at: middleOf(ask.line!.map((place) => place.point)), line: ask.line, count: 1, apart: 0, size: halfWidthOf(kind) });
			const path = writtenText((name) => row.run(lineAsk, name));
			if (isRefusal(path)) {
				return { ok: false, reason: blamed(path) };
			}
			// A line drawn a little off the ground its kind stands on (a wall just out in the lake) is moved onto it.
			const axes = axesOf(world);
			step.path = isLineDrawn && axes ? ontoFitting(path, lineAsk.fits, axes) : [...path];
		}
		if (runs) {
			ask.path = step.path;
			delete ask.line;
		}
		// A box drawn on the map: what does not run along its line stands in it, faces as the box is turned, and takes its size
		// if its kind has one. A kind of ground drawn as an area is laid over all of it.
		if (isDrawn && !isLined && step.verb === 'spawn') {
			const box = svgBoxOf(world, String(args.svg));
			if (isRefusal(box)) {
				return { ok: false, reason: box };
			}
			ask.at = box.point;
			ask.facing = box.facing;
			const outline = isFilled && kind?.type === 'thing' && kind.layer === ThingLayer.Ground ? svgPathOf(world, String(args.svg)) : undefined;
			ask.area = isRefusal(outline) ? undefined : outline;
			// A reply held to a schema fills in 0 for a size not asked for.
			if (isSized && !num(args.width) && box.width >= 1 && box.depth >= 1) {
				[args.width, args.depth] = [box.width, box.depth].map(Math.round);
			}
		}
		const placer = (asked:SpotAsk, own:(i:number, facing?:Vec)=>readonly Shape[], count:number, kind?:string):Placer<TEntity> => {
			const put = this.placer(step, world, { ask: asked, face: face as FaceSpec | undefined, own, count, kind, isAnywhere });
			return (i) => {
				const spot = put(i);
				return isRefusal(spot) && count === 1 ? blamed(spot) : spot;
			};
		};
		// One thing by or against another, with no side of that one said: try the side the library picks, then each compass side, until the game takes one.
		const isSideless = ask.against ? ask.against.thing !== undefined && ask.against.side === undefined : ask.by !== undefined && ask.by.side === undefined && !words?.length;
		const place = (own:(i:number, facing?:Vec)=>readonly Shape[], count = 1, kind?:string):Placer<TEntity> => {
			if (!isSideless || count > 1) {
				return placer(ask, own, count, kind);
			}
			const sided = (side:string):SpotAsk => (ask.against ? { ...ask, against: { ...ask.against, side } } : { ...ask, by: { ...ask.by!, side } });
			return (i) => {
				const first = placer(ask, own, 1, kind)(i);
				if (!isRefusal(first)) {
					return first;
				}
				for (const side of SIDE_ORDER) {
					const spot = placer(sided(side), own, 1, kind)(i);
					if (!isRefusal(spot)) {
						return spot;
					}
				}
				return first;
			};
		};
		const placeOne = (shapes = ():readonly Shape[] => this.shapeSource(world).shapesOf(thing!)):Placed<TEntity> | NamingText => place(shapes, 1, this.kindOfMade(thing!))(0) as Placed<TEntity> | NamingText;
		switch (step.verb) {
			case 'spawn':
				return this.spawn(step, world, place, replay, saved, by);
			case 'move': {
				// Resized, it is made of its new size as it faces.
				const resized = args.width === undefined ? undefined : { width: Number(args.width), depth: Number(args.depth) };
				const shapes = resized && axesOf(world) ? () => areaShape(axesOf(world)!, resized.width, resized.depth) : undefined;
				return made(placeOne(shapes), (at) => this.outOfHolder(thing!, () => host.move!(thing!, at, resized)));
			}
			case 'copy': {
				const named = str(args.as);
				const as = named === undefined ? this.freshID(String(args.thing).replace(/\d+$/, '')) : replay ? named : this.claimID(named);
				args.as = as;
				return { ...made(placeOne(), (at) => host.copy!(thing!, as, at, step.seed)), ids: [as] };
			}
			case 'remove':
				return this.remove(thing!, by);
			// `dig`, the last of its verbs.
			default: {
				args.name = replay ? args.name : this.claimID(String(args.name));
				// An area begins where it is put, its near edge `distance` from what it is put from.
				const area = axesOf(world) ? areaShape(axesOf(world)!, num(args.width) ?? 1, num(args.depth) ?? 1) : [];
				const dug = this.placer(step, world, { ask: { ...ask, isByEdge: true }, face: face as FaceSpec | undefined, own: () => area, count: 1 })(0) as Placed<TEntity> | NamingText;
				return { ...made(dug, (at) => host.dig!({ id: String(args.name), width: num(args.width) ?? 1, depth: num(args.depth) ?? 1, at }, step.seed)), ids: [String(args.name)] };
			}
		}
	}

	/**
	 * Where each of `count` things of `step` goes, by its index: on a replay where it stood ({@link BuildStep.poses}); else
	 * the spot `ask` names for one made of `own` (each its own), moved to where its formation stands it
	 * ({@link formationPoses}), turned as `face` says there (else as its formation stood it), stood on the ground, and settled by the game, which keeps it in the step.
	 * Where it would break what repels ({@link Repel}), it slides to the nearest spot the game takes that keeps it, a pace
	 * further round each ring out to {@link SLIDE}, the way it was asked first, and stays within what it is `in` (over its
	 * middle where wider); never from a spot the game refuses, nor what runs through points. When one thing alone slides
	 * to keep its spacing, a note says how far and from what. What it is against, on or
	 * under it may touch, out of that thing's way ({@link Repel} by sides); what it is in is the box round that, and keeps
	 * every repel, which no slide mends (no building in a building). A formation or a scatter of a `kind` that
	 * repels its own tags spreads to keep it. A spot of a formation that will not do is drawn again from its spares,
	 * where it gave any; else that one of a count is left out, and one alone refused. One alone with `force` goes exactly there or nowhere: it may
	 * ignore spacing, but never stands over or inside what repels it. A dig keeps nothing.
	 */
	private placer(step:BuildStep, world:HostWorld<unknown>, { ask: written, face, own: shapesOf, count, kind, isAnywhere }:{ ask:SpotAsk; face?:FaceSpec; own:(i:number, facing?:Vec)=>readonly Shape[]; count:number; kind?:string; isAnywhere?:boolean }):Placer<TEntity> {
		// Each thing's shapes are made once per facing. Every spot tried asks for them, and a house's take a whole plan.
		const shapes = new Map<string, readonly Shape[]>();
		const own = (i:number, facing?:Vec):readonly Shape[] => getOrAdd(shapes, `${i} ${facing ?? ''}`, () => shapesOf(i, facing));
		const ask = step.verb === 'move' ? this.intoFitting(world, written, own(0), this._host.getKinds?.()[kind ?? '']) : written;
		const source = this.shapeSource(world);
		const axes = axesOf(world)!;
		const start = ask.from === undefined ? undefined : poseOf(world, ask.from)?.point;
		// Facing as `face` says, else as its formation stood it (`posed`), else as the box drawn for it is turned.
		const turnedAt = (point:Vec, offset?:Vec, posed?:Vec):Facing | undefined => {
			const forward = posed ?? ask.facing;
			return face ? faceAt(world, face, point, start, offset) : forward && { forward, ...axes.up ? { up: axes.up } : {} };
		};
		const facingOf = (facing:Facing | undefined):Pick<Pose, 'facing' | 'up'> => (facing ? { facing: facing.forward, up: facing.up } : {});
		// Where it lands as it stands at rest, then again as it turns there, so its own shape reaches the right way.
		const rest = baseSpot(world, ask, own(0), {}, source);
		const spot = isRefusal(rest) ? rest : baseSpot(world, ask, own(0, turnedAt(rest.point)?.forward), facingOf(turnedAt(rest.point)), source);
		const kinds = this._host.getKinds?.() ?? {};
		const names = step.verb === 'move' ? [String(step.args.thing)] : idsOf(step);
		const spec = kinds[kind ?? ''];
		// What the game put down itself (a lot's fill) is moved as the game reports it.
		const stands = step.verb === 'move' && !spec ? poseOf(world, names[0]!) : undefined;
		const standing = stands && this._host.getStanding?.(stands.point, SLIDE).find((one) => one.id === names[0]);
		const tags = [...tagsOf(kind, spec, spec?.type === 'character' || !!this.director.character(names[0] ?? '')), ...standing?.tags ?? []];
		const repels = spec?.repels ?? standing?.repels;
		const paces = (repel:Repel | undefined):number => (repel === undefined ? -Infinity : typeof repel === 'number' ? repel : repel.paces);
		const [width] = isRefusal(spot) ? [0] : rectsOf(axes, { point: spot.point }, own(0), ask.path).map(([a, b, c, d]) => Math.max(c - a, d - b, distance([a, b], [c, d]) / 2));
		// What repels its own kind spreads past its own width by that.
		const self = Math.max(...tags.map((tag) => paces(repels?.[tag])));
		const least = self >= 0 ? (width ?? 0) + self : 0;
		const poses = isRefusal(spot) ? [] : this.formationPoses(world, step, { ask, spot, count, apart: least, size: Math.max(...groundAxes(axes).map((way) => reachAlong(own(0), {}, way, axes))), ahead: turnedAt(spot.point)?.forward });
		const isFree = step.verb === 'dig';
		// With no place said, there is no spot to force it onto.
		const isForced = step.args.force === true && count === 1 && !isAnywhere;
		const footing = (i:number, pose:Pose):Footing => ({ id: names[i], pose, rects: rectsOf(axes, pose, own(i, pose.facing), ask.path), heights: heightsOf(axes, pose, own(i, pose.facing), ask.path), tags, repels: this._land?.repelsAt(pose.point, repels) ?? repels });
		const skip = new Set(names.slice(0, step.verb === 'move' ? 1 : 0));
		const spread = Math.max(0, ...isRefusal(poses) || isRefusal(spot) ? [] : poses.map((pose) => distance(pose.point, spot.point)));
		const [east, north] = groundAxes(axes);
		const most = Math.max(0, ...Object.values(kinds).flatMap((one) => Object.values(one.repels ?? {}).map(paces)));
		let near:Footing[] | undefined;
		let beside:ReadonlySet<string | undefined> | undefined;
		// What it is in holds it whole: the box round what that is made of.
		const holder = ask.in === undefined ? undefined : poseOf(world, ask.in);
		const rects = holder ? rectsOf(axes, holder, source.shapesOf(ask.in!)) : [];
		const [least0, least1, most0, most1] = [0, 1, 2, 3].map((k) => (k < 2 ? Math.min : Math.max)(...rects.map((rect) => rect[k]!)));
		/** What repel one of them standing at `pose` breaks, why, and what its maker reads when it is left out of a count. */
		const breaks = (i:number, pose:Pose):Broken | undefined => {
			if (isFree || isRefusal(spot)) {
				return undefined;
			}
			near ??= this.standingNear(world, spot.point, 2 * SLIDE + spread + (width ?? 0) + most, skip);
			const placing = footing(i, pose);
			// Along each way, within it, or over its middle where it is the wider (a house over its lot).
			const fits = (lo:number, hi:number, from:number, to:number):boolean => (hi - lo > to - from ? Math.abs(lo + hi - from - to) <= to - from : lo > from - 1e-6 && hi < to + 1e-6);
			if (holder && !placing.rects.every(([a, b, c, d]) => fits(a, c, least0!, most0!) && fits(b, d, least1!, most1!))) {
				return { leftOut: 'no room left', reason: (name) => `there is no room left in ${name(ask.in!)}` };
			}
			// Beside a thing that runs through points, it never stands on its band, whatever repels.
			const line = ask.by && source.pathOf?.(ask.by.thing) ? near.find((one) => one.id === ask.by!.thing) : undefined;
			if (line && placing.rects.some((a) => line.rects.some((b) => gapOf(a, b) < -TOUCH))) {
				return { leftOut: `on the ${line.tags[0]}`, reason: (name) => `it would stand on ${name(line.id!)}: by= puts it beside it` };
			}
			// What it is in it stands within: the box round that, which keeps every repel.
			const others = [...near.map((one) => (one.id !== undefined && one.id === ask.in ? { ...one, rects } : one)), ...(step.poses ?? []).flatMap((was, j) => (was && j !== i ? [footing(j, was)] : []))];
			// It may stand over what it is put on or under. It may touch, but not stand over, what it is put against or by, and
			// whatever meets that thing (a wall joined to the wall it is against).
			beside ??= this.anchorsOf(near, [ask.against?.thing, ask.by?.thing]);
			const { other, from, tag, repel } = brokenBy(world, placing, others, { on: new Set([ask.on, ask.under].filter((id) => id !== undefined)), beside, isForced }) ?? {};
			if (other?.id !== undefined && other.id === ask.in) {
				const [inside, hasSize] = [other.id, this.hasSize(other.id)];
				return { leftOut: `in a ${other.tags[0]}`, isFinal: true, reason: (name) => `${kind === undefined ? name(names[i]!) : `a ${kind}`} can't stand in ${name(inside)}${hasSize ? `: resize ${name(inside)} instead, with move(${name(inside)}, width=, depth=) in paces` : ''}` };
			}
			const [at, where] = [(name:(id:string)=>string):string => (other!.id === undefined ? `a ${other!.tags[0]}` : name(other!.id)), from === placing ? 'on' : 'in'];
			if (!other) {
				return undefined;
			}
			// Standing over any part of it (a wall has a part for each cell) is not a spacing problem, so `force` cannot help.
			const parts = other.id === undefined ? [other] : others.filter((one) => one.id === other.id);
			const isOver = placing.rects.some((a) => parts.some((one) => one.rects.some((b) => gapOf(a, b, liftOf(placing, one)) < -TOUCH)));
			if (repel === 0 || isOver) {
				return { leftOut: `${where} a ${from === placing ? tag : other.tags[0]}`, reason: (name) => `${where} ${at(name)}: ${from === placing ? `a ${kind} can't stand` : 'nothing stands'} ${where} ${at(name)}${other.id === undefined || ask.path ? '' : `; against=[${at(name)}, side] puts it touching that side`}` };
			}
			return { leftOut: `too close to a ${other.tags[0]}: one alone with force=true goes there anyway`, crowdedBy: at, reason: (name) => `${isAnywhere ? `no ${orList(ANCHORS.map((key) => `${key}=`))} says where it goes, and here it is ` : ''}too close to ${at(name)}, so it was not placed: ${[...other.id === undefined || ask.path ? [] : [`against=[${at(name)}, side] puts it touching that side`], ...isAnywhere ? [] : ['force=true puts it there anyway']].join(', ') || 'say where'}` };
		};
		const routes = world.routes;
		const who = this.director.characters().map((one) => world.find(one.id)).find((one) => one !== undefined);
		/** Why one of them, a pace wide or more, standing at `pose` cuts a way: none across from out its front to out its back with it there, where there was. */
		const cuts = (i:number, pose:Pose):Broken | undefined => {
			const front = stepToward(world, 'front', undefined, pose);
			if (isFree || ask.path || !routes || who === undefined || !front || (width ?? 0) < 2) {
				return undefined;
			}
			const rects = footing(i, pose).rects;
			const isUnder = (point:Vec):boolean => rects.some(([a, b, c, d]) => dot(point, east) > a && dot(point, east) < c && dot(point, north) > b && dot(point, north) < d);
			const around:RouteWorld<unknown> = { createAt: (point) => createAt(routes, point), getNeighbors: (point) => routes.getNeighbors(point), getPassage: (by, a, b) => (isUnder(b) ? undefined : routes.getPassage?.(by, a, b) ?? {}) };
			const [out, back] = [1, -1].map((way) => add(pose.point, front, way * ((width ?? 0) / 2 + 1)));
			const isOpen = (over:RouteWorld<unknown>):boolean => !('blockers' in findRoute(over, who, out!, pointGoal(back!), ROUTE_CAP));
			return isOpen(around) || !isOpen(routes) ? undefined : { leftOut: 'a way kept open', reason: 'it would cut the way through there' };
		};
		let spare = count;
		const asked = { ...this.asked(this.director.world!, ask), ...num(step.args.paces) === undefined ? {} : { paces: num(step.args.paces) } };
		/** Settles thing `i` at its slot, or slides it: nearest ring first, each ring from the way it was asked. Gives the pose and any note, or why not. */
		const settleAt = (i:number, offset:Vec | undefined, at:Vec, posed?:Vec):{ pose:Pose; note?:NamingText } | NamingText | Broken => {
			let first:NamingText | Broken | undefined;
			let crowdedBy:NamingText | undefined;
			const way = start && unit(sub(at, start));
			const ahead = way ? Math.atan2(dot(way, north), dot(way, east)) : 0;
			// A thing that runs through points, stands along a line asked for or in a drawn box, or is forced does not slide:
			// there or nowhere. A thing put against or by another slides in half paces, so it ends no farther off than it must.
			const stride = ask.against || ask.by ? 0.5 : 1;
			for (let r = 0; r <= (ask.path || ask.line || ask.at || isForced ? 0 : SLIDE); r += stride) {
				for (let k = 0, n = r === 0 ? 1 : Math.ceil(2 * Math.PI * r); k < n; k++) {
					const angle = ahead + (2 * Math.PI * (k % 2 ? 1 : -1) * Math.ceil(k / 2)) / n;
					const moved = add(add(at, east, r * Math.cos(angle)), north, r * Math.sin(angle));
					const facing = turnedAt(moved, offset, posed);
					// One that faces no way yet may be turned by the game as it settles there, so it is tried both ways round.
					const early = r > 0 ? (facing ? [facingOf(facing)] : [{}, { facing: east }]).map((turned) => breaks(i, { point: moved, ...turned })) : [];
					if (early.length > 0 && early.every((broken) => broken !== undefined)) {
						crowdedBy ??= early[0]!.crowdedBy;
						continue;
					}
					const point = (spot as BaseSpot).isGrounded ? groundAt(world, moved, own(i, facing?.forward), facingOf(facing)) : moved;
					const settled = writtenText((name) => this._host.settle?.({ id: names[i], point, facing, slide: (spot as BaseSpot).slide, asked: offset ? { ...asked, offset } : asked }, name, step)) ?? { point, ...facing && { facing: facing.forward } };
					const broken = isRefusal(settled) ? undefined : breaks(i, settled) ?? cuts(i, settled);
					// What the game refuses where it was put is not slid from: off the map, in the water.
					if (isRefusal(settled)) {
						if (r === 0) {
							return settled;
						}
					}
					else if (!broken) {
						const canForce = first !== undefined && !isRefusal(first) && first.crowdedBy !== undefined;
						return { pose: settled, ...crowdedBy !== undefined && count === 1 ? { note: slidText(pacesToward(at, moved, axes), crowdedBy, canForce) } : {} };
					}
					if (broken?.isFinal) {
						return broken;
					}
					crowdedBy ??= broken?.crowdedBy;
					first ??= isRefusal(settled) ? settled : broken;
				}
			}
			return first!;
		};
		return (i) => {
			const kept = step.poses?.[i];
			if (kept) {
				return { ...kept, asked };
			}
			if (isRefusal(spot)) {
				return spot;
			}
			if (isRefusal(poses)) {
				return poses;
			}
			for (let slot = i; ; slot = spare++) {
				const posed = poses[slot];
				const offset = posed && sub(posed.point, spot.point);
				// What a formation along a line has no room for along it is left out.
				if (!posed && poses.length > 0) {
					return { leftOut: 'no room along the line' };
				}
				const settled = settleAt(i, offset, posed?.point ?? spot.point, posed?.facing);
				const isPlaced = !isRefusal(settled) && 'pose' in settled;
				if (!isPlaced && spare < poses.length) {
					continue;
				}
				if (!isPlaced) {
					return isRefusal(settled) ? settled : count > 1 ? { leftOut: settled.leftOut } : settled.reason;
				}
				const { pose, note } = settled;
				(step.poses ??= [])[i] = pose;
				return { ...pose, asked: offset ? { ...asked, offset } : asked, ...note === undefined ? {} : { note } };
			}
		};
	}

	/**
	 * Where each of a count of `step` stands, `count` or more (spares past it), by its formation: the one written, else
	 * its kind's, else `line` along a line asked for (`ask.line`, or by `along=`) and `scatter` with none; one that runs gives a line
	 * they stand along, where there is a line to run by. Beside a line on both sides, the count is split between them. None for one alone where no line is asked for: it stands at
	 * `spot`. Else why not, as the formation says it.
	 */
	private formationPoses(world:HostWorld<unknown>, step:BuildStep, { ask, spot, ...part }:{ ask:SpotAsk; spot:BaseSpot } & Pick<FormationAsk, 'count' | 'apart' | 'size' | 'ahead'>):readonly Pose[] | NamingText {
		if (part.count < 2 && !ask.line) {
			return [];
		}
		const rows = this.formations(world);
		const lines = ask.line ? [ask.line] : spot.lines?.map((line) => line.map((point) => ({ point }))) ?? [undefined];
		const row = [str(step.args.formation), this._host.getKinds?.()[String(step.args.kind)]?.formation].map((name) => (name === undefined ? undefined : rows[name])).find((one) => one && (one.type === 'count' || lines[0]))
			?? rows[ask.line || ask.isAlong ? Formation.Line : Formation.Scatter]!;
		// The count split between the lines, then taken from each in turn, so the first `count` stand on every side.
		const sides = lines.map((line, k):readonly Pose[] | NamingText => {
			const formationAsk = this.formationAsk(world, step, row, { ...part, count: Math.ceil((part.count - k) / lines.length), at: spot.point, line, area: spot.area });
			if (row.type === 'count') {
				return writtenText((name) => row.place(formationAsk, name));
			}
			const way = writtenText((name) => row.run(formationAsk, name));
			return isRefusal(way) ? way : alongPath(way, formationAsk.count, formationAsk.paces, part.apart).map((point) => ({ point }));
		});
		const refused = sides.find(isRefusal);
		return refused ?? range(Math.max(...sides.map((poses) => poses.length))).flatMap((i) => compact(sides.map((poses) => (poses as readonly Pose[])[i])));
	}

	/**
	 * What a formation of `step` is asked ({@link FormationAsk}): `part`, with the paces written, the ground's axes, the
	 * args only `row` takes, and the ground and room of the kind it makes.
	 */
	private formationAsk(world:HostWorld<unknown>, step:BuildStep, row:FormationSpec, part:Pick<FormationAsk, 'at' | 'line' | 'area' | 'count' | 'apart' | 'size' | 'ahead'>):FormationAsk {
		const name = String(step.args.kind);
		const kind = this._host.getKinds?.()[name];
		const fitsOn = kind?.type === 'thing' ? kind.fitsOn : undefined;
		const getGround = this._host.getGround?.bind(this._host);
		const paces = num(step.args.paces);
		const written = (keys:readonly string[]):{ [arg:string]:StepArg } => Object.fromEntries(keys.filter((key) => step.args[key] !== undefined).map((key) => [key, step.args[key] as StepArg]));
		return {
			...part,
			...paces !== undefined && paces > 0 ? { paces } : {},
			plane: groundAxes(axesOf(world)!),
			args: written(Object.keys(row.args ?? {})),
			fits: (point) => !fitsOn || !getGround || fitsOn(getGround(point) ?? ''),
			isClear: (pose) => !kind || this.isClear(name, idsOf(step)[0] ?? name, pose, written(Object.keys(kind.params ?? {}))),
			seed: step.seed,
		};
	}

	/**
	 * What stands within `reach` of `point` as repelling goes ({@link Repel}), but what `skip` names (what is moved): what
	 * the game reports ({@link Worldbuilding.getStanding}), what else world-building made, one that runs through points as
	 * pieces along them, and the lines of the land plan; each repelling as its lot's grid says.
	 */
	private standingNear(world:HostWorld<unknown>, point:Vec, reach:number, skip:ReadonlySet<string>):Footing[] {
		const axes = axesOf(world)!;
		const kinds = this._host.getKinds?.() ?? {};
		const theirs = (this._host.getStanding?.(point, reach) ?? []).filter((one) => one.id === undefined || !skip.has(one.id));
		const reported = new Set(theirs.map(({ id }) => id));
		const mine = [...this.madeSteps()].flatMap(([id, step]):Footing[] => {
			const pose = skip.has(id) || reported.has(id) ? undefined : poseOf(world, id);
			const name = this.kindOfMade(id);
			const shapes = step.path ? runShapes(axes, this.shapeSource(world).spacing, kinds[name ?? '']) : this.shapeSource(world).shapesOf(id);
			return pose && (step.path || distance(pose.point, point) <= reach) ? [{ id, pose, rects: rectsOf(axes, pose, shapes, step.path), heights: heightsOf(axes, pose, shapes, step.path), tags: tagsOf(name, kinds[name ?? ''], kinds[name ?? '']?.type === 'character'), repels: this._land?.repelsAt(pose.point, kinds[name ?? '']?.repels) ?? kinds[name ?? '']?.repels }] : [];
		});
		return [...mine, ...theirs.map((one):Footing => ({ id: one.id, pose: one, rects: rectsOf(axes, one, one.shapes), heights: heightsOf(axes, one, one.shapes), tags: one.tags, repels: this._land?.repelsAt(one.point, one.repels) ?? one.repels })), ...this._land?.getFootings() ?? []];
	}

	/**
	 * Whether a thing, made or the game's, stands within `reach` paces of the straight way from `from` to `to`, by its
	 * ground rectangles: no person, and none of the land's own lines, which have no name.
	 */
	private isBuiltAlong(from:Vec, to:Vec, reach:number):boolean {
		const world = this.director.world!;
		const middle = from.map((v, i) => (v + to[i]) / 2);
		const near = this.standingNear(world, middle, distance(from, to) / 2 + reach + BUILT_REACH, new Set());
		return near.some((one) => one.id !== undefined && !one.tags.includes(RESERVED_TAGS.character) && isNearWay(axesOf(world)!, one.rects, from, to, reach));
	}

	/**
	 * A way to walk through `places`, in order, `width` paces wide ({@link walkwayBetween}). It goes round what is built,
	 * but over what is laid as ground (the ground's own facts say where water is) and a line that does not stop a walker
	 * ({@link LineFacts.stops}), and ends at the front of a built place. Gives why when there is no way.
	 */
	private findWalkway(world:HostWorld<unknown>, places:readonly AskedPlace[], width:number, name:NameOf):Vec[] | string {
		const axes = axesOf(world);
		if (!axes || places.length < 2) {
			return axes ? 'through takes two points or more' : 'this world has no ground to lay a way on';
		}
		const points = places.map((place) => place.point);
		const through = places.map((place) => place.id);
		const kinds = this._host.getKinds?.() ?? {};
		const isCrossed = (id:string):boolean => {
			const kind = kinds[this.kindOfMade(id) ?? ''];
			return kind?.type === 'thing' && (kind.layer === ThingLayer.Ground || (!!kind.line && !hasTravel(kind.line.stops, Travel.Walk)));
		};
		const middle = centroid(points)!;
		const longest = Math.max(...points.slice(1).map((point, i) => distance(points[i]!, point)));
		// Far enough to reach the corners of the land any leg may cross.
		const reach = Math.max(...points.map((point) => distance(point, middle))) + Math.SQRT2 * walkwayMargin(longest);
		const built = this.standingNear(world, middle, reach, new Set()).filter((one) => one.id !== undefined && !one.tags.includes(RESERVED_TAGS.character) && !isCrossed(one.id));
		const ids = new Set(built.map((one) => one.id));
		const ground = {
			built: built.flatMap((one) => one.rects.map(([west, south, east, north]):Rect => [west, -north, east, -south])),
			getGround: (point:Vec):{ height:number; isWater:boolean } => {
				const { height, facts } = this._host.getGroundFacts?.(fromLattice(point, axes!)) ?? { height: 0, facts: [] };
				return { height, isWater: facts.includes(GroundFact.Water) };
			},
		};
		const source = this.shapeSource(world);
		const footprint = (id:string | undefined):Rect[] => {
			const pose = id === undefined ? undefined : poseOf(world, id);
			return pose ? rectsOf(axes!, pose, source.shapesOf(id!)) : [];
		};
		const sizeOf = (id:string | undefined):number => Math.max(0, ...footprint(id).map(([a, b, c, d]) => (c - a) * (d - b)));
		// What a way to each runs up to the front of: itself, or the largest built thing it stands in. A line (a ring of wall) has none.
		const fronted = [...ids].filter((id):id is string => id !== undefined && !source.pathOf!(id) && poseOf(world, id)?.facing !== undefined);
		const holders = through.map((id, i) => {
			const [x, y] = groundAxes(axes!).map((axis) => dot(points[i]!, axis));
			const isIn = (one:string):boolean => sizeOf(one) > sizeOf(id) && footprint(one).some(([a, b, c, d]) => x! > a && x! < c && y! > b && y! < d);
			return id !== undefined && fronted.includes(id) ? id : maxBy(fronted.filter(isIn), sizeOf);
		});
		const inside = through.slice(1).flatMap((id, i) => (holders[i] !== undefined && holders[i] === holders[i + 1] ? [through[i], id].filter((one) => one !== undefined && one !== holders[i]).map((one) => [one!, holders[i]!]) : []))[0];
		if (inside) {
			return `${name(inside[0]!)} is in ${name(inside[1]!)}: a way runs from one place to another, not inside one`;
		}
		const ends = through.map((id, i):WalkwayEnd => {
			const holder = holders[i];
			const pose = holder === undefined ? undefined : poseOf(world, holder)!;
			const point = toLattice(pose?.point ?? points[i]!, axes!);
			const front = unit(pose?.facing ?? []);
			if (!pose || !front) {
				return { point: (id === undefined ? undefined : this.openOf(world, id, points[i - 1] ?? points[i + 1]!, ground)) ?? point };
			}
			const edge = reachAlong(source.shapesOf(holder!), pose, front, axes!);
			return { point, front: { edge: toLattice(add(pose.point, front, edge), axes!), out: toLattice(front, axes!) } };
		});
		const way:Vec[] = [];
		const named = (i:number):string => (through[i] === undefined ? 'a point' : name(through[i]));
		for (const [i, to] of ends.slice(1).entries()) {
			const leg = walkwayBetween(ends[i]!, to, ground, width);
			if (!leg) {
				return `no way from ${named(i)} to ${named(i + 1)} round what is built`;
			}
			if (leg.length === 0) {
				return `${named(i)} and ${named(i + 1)} are side by side: there is nothing to walk between them`;
			}
			way.push(...leg.slice(way.length > 0 && isEqual(way.at(-1), leg[0]) ? 1 : 0));
		}
		// Rounded so a save stays short; adding 0 turns -0 into 0.
		return way.map((point) => fromLattice(point, axes!).map((v) => round(v, 2) + 0));
	}

	/**
	 * Where a way from `other` reaches the place `id` when something is built over its middle: the nearest dry, open spot
	 * along its sides, as a point of the land plan. Undefined when its middle is open, or it is not a box on the ground.
	 */
	private openOf(world:HostWorld<unknown>, id:string, other:Vec, { built, getGround }:WalkwayGround):Vec | undefined {
		const axes = axesOf(world)!;
		const pose = poseOf(world, id)!;
		const [shape] = this.shapeSource(world).shapesOf(id);
		const isOpen = ([x, y]:Vec):boolean => !built.some(([a, b, c, d]) => x! > a - 1 && x! < c + 1 && y! > b - 1 && y! < d + 1);
		if (shape?.type !== 'box' || isOpen(toLattice(pose.point, axes))) {
			return undefined;
		}
		const [[west, south, east, north]] = rectsOf(axes, pose, [shape]) as [Rect];
		const sides = [...range(Math.floor(east - west)).flatMap((k) => [[west + k + 0.5, 0.5 - north], [west + k + 0.5, -south - 0.5]]), ...range(Math.floor(north - south)).flatMap((k) => [[west + 0.5, k + 0.5 - north], [east - 0.5, k + 0.5 - north]])];
		return minBy(sides.filter((at) => isOpen(at) && !getGround(at).isWater), (at) => distance(at, toLattice(other, axes)));
	}

	/**
	 * Character `who` put by `move` in the holder `holderID` names (`WorldTransfers.getHolder`): a thing, not a place with a
	 * size, as one gets in by `enter`, the game's `validateTransfer` saying whether it holds them. None where the move is
	 * no such one.
	 */
	private putIn(who:string, holderID:string | undefined, world:HostWorld<unknown>):Made | undefined {
		if (!world.transfers?.getHolder || !this.director.character(who) || holderID === undefined || world.find(holderID) === undefined || this.hasSize(holderID)) {
			return undefined;
		}
		const move = holderMove(this.director, who, holderID, 'move');
		return move ? settleDeal(this.director, [move]) : { ok: true };
	}

	/** `make`, a character `who` taken by `move` out of what holds it first, and put back in where `make` fails or is undone. */
	private outOfHolder(who:string, make:()=>Made):Made {
		const move = this.director.character(who) ? holderMove(this.director, who, undefined, 'move') : undefined;
		const out = move ? settleDeal(this.director, [move]) : { ok: true };
		const made = out.ok ? make() : out;
		if (!made.ok) {
			out.undo?.();
			return made;
		}
		return { ...made, undo: () => {
			made.undo?.();
			out.undo?.();
		} };
	}

	/** Whether `id` has a size `move` may change: a place of so many cells across and deep ({@link PlaceRow}), as a building is. */
	private hasSize(id:string):boolean {
		return (this._host.getPlaces?.() ?? []).some((place) => place.id === id && place.width !== undefined && place.depth !== undefined);
	}

	/** Whether one of `kind` called `id` at `pose` keeps what repels, as the host asks of what it puts down itself (a lot's fill). */
	private isClear(kind:string, id:string, pose:Pose, params:{ readonly [arg:string]:StepArg } = {}):boolean {
		const world = this.director.world!;
		const spec = this._host.getKinds?.()[kind];
		const shapes = spec ? this.shapesOfKind(world, spec, id, params, undefined, pose.facing) : [];
		const placing = { id, pose, rects: rectsOf(axesOf(world)!, pose, shapes), heights: heightsOf(axesOf(world)!, pose, shapes), tags: tagsOf(kind, spec, spec?.type === 'character'), repels: this._land?.repelsAt(pose.point, spec?.repels) ?? spec?.repels };
		return !brokenBy(world, placing, this.standingNear(world, pose.point, 2 * SLIDE, new Set([id])));
	}

	/** The shapes of a `kind` thing called `id`, made with `params` inside the place `within`, facing `facing` ({@link SpawnKind.shapes}). */
	private shapesOfKind(world:HostWorld<unknown>, kind:CharacterKind<TEntity> | ThingKind, id:string, params:{ readonly [arg:string]:StepArg }, within?:string, facing?:Vec):readonly Shape[] {
		const axes = axesOf(world);
		const shapes = kind.shapes ?? (axes ? defaultShapes(axes, this.shapeSource(world).spacing, kind.type === 'character' ? 'character' : 'thing') : []);
		return typeof shapes === 'function' ? shapes(id, params, within, facing) : shapes;
	}

	/** The kind of what world-building made called `id`: its spawn's, or that of what it is a copy of. */
	private kindOfMade(id:string):string | undefined {
		const step = [...this._journal].reverse().find((one) => (one.verb === 'spawn' || one.verb === 'copy') && idsOf(one).includes(id));
		return step?.verb === 'copy' ? this.kindOfMade(String(step.args.thing)) : step && String(step.args.kind);
	}

	/**
	 * Reads a move `against` a side of a sized place (a house, a room, dug ground) as inside that place, when `own` fits in
	 * it and no `in` or `from` is said: a chest moved to a house's wall goes against it from inside. Not for a thing set in
	 * a wall or laid as ground ({@link ThingKind.layer}). To put a thing outside a place, use `by` with `toward` the side.
	 */
	private intoFitting(world:HostWorld<unknown>, ask:SpotAsk, own:readonly Shape[], kind:CharacterKind<TEntity> | ThingKind | undefined):SpotAsk {
		const { thing, side } = ask.against ?? {};
		const axes = axesOf(world);
		// Only for a kind it knows: a thing the game made along with a house (its door) may be part of that house.
		const isLoose = kind?.type === 'thing' && kind.layer === undefined;
		const place = isLoose && thing !== undefined && side !== undefined && ask.in === undefined && ask.from === undefined ? this.getSizedPlaces().find(({ id }) => id === thing)?.place : undefined;
		if (!place || !axes) {
			return ask;
		}
		const across = groundAxes(axes).map((way) => reachAlong(own, {}, way, axes) + reachAlong(own, {}, way.map((v) => -v), axes)).sort((a, b) => a - b);
		const room = [place.width, place.depth].sort((a, b) => a - b);
		return across.every((size, i) => size <= room[i]!) ? { ...ask, in: thing, against: { side } } : ask;
	}

	/** The ids in `named`, and of what in `near` shares a tag with one of them and meets it (a wall joined to it). */
	private anchorsOf(near:readonly Footing[], named:readonly (string | undefined)[]):ReadonlySet<string | undefined> {
		const ids = new Set(named.filter((id) => id !== undefined));
		const anchors = near.filter((one) => ids.has(one.id!));
		const meets = near.filter((one) => one.id !== undefined && !ids.has(one.id) && anchors.some((anchor) => anchor.tags.some((tag) => one.tags.includes(tag)) && one.rects.some((a) => anchor.rects.some((b) => gapOf(a, b, liftOf(one, anchor)) <= MEETS))));
		return new Set([...ids, ...meets.map((one) => one.id)]);
	}

	/** What `ask` names, as the host's entities. */
	private asked(world:HostWorld<TEntity>, ask:SpotAsk):Placement<TEntity> {
		const find = (id:string | undefined):TEntity | undefined => (id === undefined ? undefined : world.find(id));
		// A word that names no thing is a side.
		const toward = ask.toward?.map((word) => world.find(word) ?? word);
		const against = ask.against && { thing: find(ask.against.thing), side: ask.against.side };
		return { from: find(ask.from), toward, distance: ask.distance, in: ask.in, by: find(ask.by?.thing), under: find(ask.under), against, on: find(ask.on), ...ask.path ? { path: ask.path } : {}, ...ask.area ? { area: ask.area } : {} };
	}

	/**
	 * The ground it names: its spots, the land's landmarks, zones, lots and lines where builders lay out land, and the
	 * host's places of the ground ({@link Worldbuilding.getGroundPlace}), each the rectangle it covers.
	 */
	public override namedGround():GroundNames {
		const [spots, land] = [this.spots(), this.landShown() ? this._land : undefined];
		const placeOf = (place:GroundPlace | undefined):Ground | undefined => place && areaGround(place.point, place.width, place.depth, axesOf(this.director.world));
		return { find: (name) => spots?.find(name) ?? land?.find(name) ?? placeOf(this._host.getGroundPlace?.(name)) };
	}

	/** What each thing is made of (the game's shapes, else a box by what it is), and the crowd's spacing that scales those boxes. */
	private shapeSource(world:HostWorld<unknown>):ShapeSource {
		const spacing = internalsOf(this.director).worldVerbs.crowd?.spacing ?? 1;
		return {
			...shapeSourceOf(world, spacing, (id) => (this.director.character(id) ? 'character' : world.isItem?.(id) ? 'item' : 'thing')),
			pathOf: (id) => this.madeSteps().get(id)?.path ?? this._land?.pathOf(id),
			halfWidthOf: (id) => (this.madeSteps().get(id)?.path ? halfWidthOf(this._host.getKinds?.()[this.kindOfMade(id) ?? '']) : this._land?.halfWidthOf(id)),
		};
	}

	/**
	 * `count` of a kind: things and bodies through the host, and a character's kind then the director's, a block as each
	 * one's program. `saved`: the game's save holds them, so only the characters are added.
	 */
	private spawn(step:BuildStep, world:HostWorld<unknown>, place:(own:(i:number, facing?:Vec)=>readonly Shape[], count:number, kind:string)=>Placer<TEntity>, replay:boolean, saved:boolean, by?:ArcRunner<TEntity>):Applied {
		const host = this._host;
		const args = step.args;
		const name = String(args.kind);
		const kinds = host.getKinds?.() ?? {};
		const kind = kinds[name];
		if (!kind) {
			const names = Object.keys(kinds);
			return { ok: false, reason: names.length > 0 ? `no kind ${name}: ${names.join(', ')}` : 'this world has no kinds to spawn' };
		}
		const left = leaveOut(kind, args);
		const refused = this.refusal(name, kind, args, world);
		if (refused) {
			return { ok: false, reason: refused };
		}
		// A backstory in its writer's names, kept by ID so each mind reads it in its own (a replay reads it back as kept).
		if (typeof args.backstory === 'string') {
			// A name its writer knows, else the ID of a character or of something in the world.
			const book = by?.mind?.persona.names;
			const isID = (word:string):boolean => this.director.character(word) !== undefined || world.find(word) !== undefined;
			args.backstory = parseTextWithIDs(args.backstory, (word) => book?.idOf(word) ?? (isID(word) ? word : undefined));
		}
		const asked = countOf(args);
		// A kind made a few at a time is cut to its most; a replay's count is cut already.
		const most = kind.maxCount === undefined ? undefined : Math.max(1, Math.floor(kind.maxCount));
		if (most !== undefined && asked > most) {
			args.count = most;
		}
		const count = countOf(args);
		if (args.force === true && count > 1) {
			return { ok: false, reason: 'force places one thing: leave out count' };
		}
		const ids = Array.isArray(args.ids) ? args.ids.map(String) : [];
		// Without `as`, a thing put `in` a place is named after both (`BakeryWindow1`); a character keeps its kind's name.
		const base = kind.type === 'thing' && str(args.in) && !(world.find(str(args.in)!) instanceof Ground) ? `${str(args.in)}${name}` : name;
		// `as` names one as written; with `count` it is the base each is numbered from (`as=Sentry`: Sentry1, Sentry2), and
		// one already numbered names the first, the rest going on from it (`as=Wolf1`: Wolf1, Wolf2).
		const as = str(args.as);
		const numbered = as?.match(/^(.*\D)(\d+)$/);
		for (let i = ids.length; i < count; i++) {
			ids.push(!as ? this.freshID(base) : count === 1 || (i === 0 && numbered) ? this.claimID(as) : this.freshID(numbered?.[1] ?? as));
		}
		args.ids = ids;
		const params = Object.fromEntries(Object.keys(kind.params ?? {}).filter((key) => args[key] !== undefined).map((key) => [key, args[key] as StepArg]));
		const placer = place((i, facing) => this.shapesOfKind(world, kind, ids[i]!, params, str(args.in), facing), count, name);
		const undos:[id:string, undo:()=>void][] = [];
		const undo = (kept?:ReadonlySet<string>):void => undos.reverse().filter(([id]) => !kept?.has(id)).forEach(([, u]) => u());
		const group = kind.type === 'character' && str(args.group) && !replay ? this.groupOf(str(args.group)!, undos) : undefined;
		if (group !== undefined && !(group instanceof Collective)) {
			return { ok: false, reason: group };
		}
		const feeling = str(args.feeling);
		const notes:NamingText[] = [];
		// Those left out for breaking what repels, by index, and why the first was.
		const crowded = new Map<number, string>();
		for (const [i, id] of ids.entries()) {
			if (!saved) {
				const at = placer(i);
				if (!isRefusal(at) && 'leftOut' in at) {
					crowded.set(i, at.leftOut);
					continue;
				}
				const one = made(at, (spot) => host.spawn!(name, id, spot, step.seed + i, params));
				if (!one.ok) {
					undo();
					// By its kind: a reply may hold many spawns, and a bare reason does not say which.
					const why = one.reason;
					return { ...one, reason: (named) => `${name}: ${why === undefined ? 'not made' : showNamingText(why, named)}` };
				}
				// Kept in the step, so what it says it made, and a replay, go by that name.
				ids[i] = one.id ?? id;
				// Where it was laid, so what is put by it, and a replay, go by that line.
				step.path = one.path ? [...one.path] : step.path;
				undos.push([ids[i], one.undo ?? (() => undefined)]);
				notes.push(...one.note ? [one.note] : []);
				this._newest.set(name, ids[i]);
			}
			// From a save its character joined on load; live, it joins now.
			if (kind.type === 'character' && !replay) {
				this.director.addCharacter(id, this.characterSpec(kind, id, args));
				undos.push([id, () => this.director.removeCharacter(id)]);
				const character = this.director.character(id);
				if (character && group) {
					character.collective = group;
				}
				if (character && isArc(args.arc)) {
					character.obey(args.arc, Meet.Merge, by);
				}
			}
			if (kind.type === 'character' && feeling && !replay) {
				this.director.getFeelings()?.express(id, feeling);
			}
			if (!saved && isCountMap(args.carrying)) {
				const paid = pay(this.director, [{ to: id, give: args.carrying }]);
				if (!paid.ok) {
					undo();
					return paid;
				}
			}
		}
		const placed = ids.filter((id, i) => !crowded.has(i));
		if (placed.length === 0) {
			return { ok: false, reason: `${name}: none placed, ${[...crowded.values()][0]}` };
		}
		if (crowded.size > 0) {
			Object.assign(args, { ids: placed, count: placed.length });
			step.poses = step.poses?.filter(Boolean);
		}
		if (placed.length < asked) {
			notes.unshift([`${placed.length} of ${asked} placed`, ...count < asked ? [`at most ${count} a step`] : [], ...crowded.size > 0 ? [`${crowded.size} left out (${[...crowded.values()][0]})`] : []].join(', '));
		}
		if (kind.afterSpawn && !replay && by?.mind) {
			this._afterSpawn.set(by.mind.id, new Set([...this._afterSpawn.get(by.mind.id) ?? [], kind.afterSpawn]));
		}
		notes.push(...left.length > 0 ? [`${name} takes no ${left.join(' or ')}: left out`] : []);
		return { ok: true, undo, ids: placed, ...notes.length > 0 ? { note: joinNotes(notes) } : {} };
	}

	/**
	 * Why `kind` cannot be spawned with `args`, or nothing: a param it does not declare or one out of its bounds, a part of a
	 * character it does not vary, and what the world lacks to carry one out (feelings, transfers).
	 */
	private refusal(name:string, kind:CharacterKind<TEntity> | ThingKind, args:{ [kind:string]:JsonValue }, world:HostWorld<unknown>):NamingText | undefined {
		const own = paramsOf(kind);
		const written = Object.values(this._host.getKinds?.() ?? {}).flatMap((k) => Object.keys(k.params ?? {})).filter((key) => args[key] !== undefined);
		for (const key of written) {
			// Another kind's param and a blank are left out, not refused: a reply held to a schema fills in every field it is
			// offered (`length=1` on a Villager, `size=""`), and each refusal costs a thought.
			if (!(key in own) || args[key] === '') {
				delete args[key];
				continue;
			}
			const problem = argProblem(key, args[key] as StepArg, own[key]);
			if (problem) {
				return `${name}: ${problem}`;
			}
		}
		const varies:readonly string[] = kind.varies ?? [];
		const part = Object.values(PersonaPart).find((p) => args[p] !== undefined && !varies.includes(p));
		if (part) {
			return `${name} takes no ${part}`;
		}
		const like = str(args.like);
		if (like !== undefined && (kind.type !== 'character' || !this._host.getTemplates?.()[like])) {
			return kind.type === 'character' ? `no template called ${like}` : `${name} takes no like`;
		}
		const feeling = str(args.feeling);
		if (feeling && !this.director.getFeelings()?.def(feeling)) {
			return this.director.getFeelings() ? `no feeling called ${feeling}` : 'this world has no feelings (no withFeelings)';
		}
		return args.carrying !== undefined && !world.transfers ? 'this world moves nothing (no withWorld transfers)' : undefined;
	}

	/**
	 * The spec of a character of `kind`, its template (`like`) laid over it, then what `args` vary: its role and traits,
	 * and its backstory as a pinned memory.
	 */
	private characterSpec(kind:CharacterKind<TEntity>, id:string, args:{ [name:string]:JsonValue }):CharacterSpec<TEntity> {
		const { type, help, params, varies, ...own } = kind;
		const { help: about, ...template } = this._host.getTemplates?.()[str(args.like) ?? ''] ?? {};
		// A mind it has is woken by what happens to it, not by the rethink timer, unless its kind or template says how often.
		const mind = own.mind ?? template.mind ? { mind: { rethinkInterval: 0, ...own.mind, ...template.mind } } : {};
		const spec = { ...own, ...template, ...mind, identity: { ...own.identity, ...template.identity }, memories: [...own.memories ?? [], ...template.memories ?? []] };
		const { role, traits, backstory } = { role: str(args.role), traits: Array.isArray(args.traits) ? args.traits.map(String) : undefined, backstory: args.backstory === undefined ? undefined : readTextWithIDs(args.backstory) };
		return {
			...spec,
			// What it is, for `units.filter("Wolf")` and its row among those commanded.
			tags: uniq([...spec.tags ?? [], String(args.kind)]),
			identity: { ...spec.identity, ...role ? { role } : {}, ...traits ? { traits } : {} },
			memories: [...spec.memories, ...backstory ? [{ text: namingText(backstory), tags: ['backstory', id], pinned: true }] : []],
		};
	}

	/** A thing taken away, or a character `by` has authority over: its body by the host, then the character for good. */
	private remove(id:string, by:ArcRunner<TEntity> | undefined):Applied {
		const character = this.director.character(id);
		if (character && by && !by.canCommand(character)) {
			return { ok: false, reason: (name) => `${name(id)} is not yours to take away` };
		}
		const gone = this._host.remove!(id);
		if (!character) {
			return gone;
		}
		if (gone.ok) {
			this.director.removeCharacter(id);
		}
		// A character's mind goes with it, so this stands whatever its chain does.
		return { ok: gone.ok, reason: gone.reason };
	}

	/**
	 * The collective called `name` that a step's characters join: the one there, else a new one, which `undos` takes away
	 * again once none is left in it. Refused for a name something else has.
	 */
	private groupOf(name:string, undos:[id:string, undo:()=>void][]):Collective<TEntity> | NamingText {
		const there = this.director.collective(name);
		if (there) {
			return there;
		}
		if (this.isNameTaken(name)) {
			return (named) => `${named(name)} is no group: give a new group a name of its own`;
		}
		this.director.addCollective(name, { characters: {} });
		undos.push([name, () => {
			if (this.director.collective(name)?.characters.length === 0) {
				this.director.removeCollective(name);
			}
		}]);
		return this.director.collective(name)!;
	}

	/**
	 * Whether `name` is, in any case, a whole name already given: a kind's, a collective's, a character's, a place's or
	 * something made here. Not the world's `find`, which may find a thing by part of a name (`GreenMeadow` as `Meadow`).
	 */
	private isNameTaken(name:string):boolean {
		const lower = name.toLowerCase();
		const isSame = (id:string):boolean => id.toLowerCase() === lower;
		return this.isKind(name) || !!this.director.collective(name) || [...internalsOf(this.director).runners.specs.keys()].some(isSame)
			|| !!this._host.getPlaces?.().some((place) => isSame(place.id)) || !!this._host.getGroundPlace?.(name) || this._journal.some((step) => idsOf(step).some(isSame));
	}

	/** `id` as the gamemaster wrote it, its number (`Wolf7`) counted as its base name's highest so far; the next number where something has it. */
	private claimID(id:string):string {
		const [, base, n] = id.match(/^(.*\D)(\d+)$/) ?? [];
		const isTaken = internalsOf(this.director).runners.specs.has(id) || this._host.getPlaces?.().some((place) => place.id === id) || !!this._host.getGroundPlace?.(id)
			// A world may find it by a part of it (`ThingABench` as `ThingA`): only what was made by it has it.
			|| (this.director.world!.find(id) !== undefined && this._journal.some((step) => idsOf(step).includes(id)));
		if (base || isTaken) {
			this._last[base ?? id] = Math.max(this._last[base ?? id] ?? 0, Number(n ?? 1));
		}
		return isTaken ? this.freshID(base ?? id) : id;
	}

	/**
	 * `base` and one more than the highest number it has had (`Wolf3` after `Wolf2`, though `Wolf2` is gone), so no
	 * one's memories of a removed one pass to a newcomer; a number something else holds is passed over.
	 */
	private freshID(base:string):string {
		const { runners } = internalsOf(this.director);
		// The game's things alone: every number of a spot's name is one's.
		const world = this.director.world!;
		for (let n = (this._last[base] ?? 0) + 1; ; n++) {
			const id = `${base}${n}`;
			if (world.find(id) === undefined && !runners.specs.has(id)) {
				this._last[base] = n;
				return id;
			}
		}
	}

	/**
	 * The journal as a save keeps it: nothing a later change of its verb stands for ({@link BuildStep.sets}: a dial set
	 * again), nothing of what was made and then taken away, and nothing that ended by itself ({@link changeEnded}).
	 */
	private folded():BuildStep[] {
		const out:BuildStep[] = [];
		for (const step of this._journal.filter((one) => !this._ended.has(one))) {
			const id = String(step.args.thing ?? '');
			const sets = step.sets;
			if (sets !== undefined) {
				out.splice(0, out.length, ...out.filter((s) => s.verb !== step.verb || s.sets === undefined || (s.sets !== sets && !s.sets.startsWith(`${sets} `))));
			}
			if (step.verb === 'remove' && out.some((s) => idsOf(s).includes(id))) {
				out.splice(0, out.length, ...out.flatMap((s) => {
					if (s.verb === 'move' && s.args.thing === id) {
						return [];
					}
					const ids = idsOf(s);
					return !ids.includes(id) ? [s] : ids.length > 1 ? [without(s, new Set([id]))] : [];
				}));
				continue;
			}
			out.push(step);
		}
		return out;
	}
}

/**
 * Takes out of `args` the parts of a character that `kind` does not vary, a thing's template and steps too, and names
 * them: a reply held to a schema fills in the traits and backstory it is offered, and a refusal would take its whole chain
 * with it. What it would carry stays, to be refused: goods left out are not what was asked for.
 */
function leaveOut<TEntity>(kind:CharacterKind<TEntity> | ThingKind, args:{ [kind:string]:JsonValue }):string[] {
	const varies:readonly string[] = kind.varies ?? [];
	const isEmpty = (part:string):boolean => isCountMap(args[part]) && Object.keys(args[part]).length === 0;
	const parts:string[] = [...Object.values(PersonaPart), ...kind.type === 'character' ? [] : ['like', 'arc', 'group']];
	const left = parts.filter((part) => args[part] !== undefined && !varies.includes(part) && (part !== PersonaPart.Carrying || isEmpty(part)));
	left.forEach((part) => delete args[part]);
	return left.filter((part) => part !== PersonaPart.Carrying);
}

/** `step`, but for what it made that `gone` names. */
function without(step:BuildStep, gone:ReadonlySet<string>):BuildStep {
	const ids = idsOf(step);
	if (!ids.some((id) => gone.has(id))) {
		return step;
	}
	const isLeft = (part:unknown, i:number):boolean => !gone.has(ids[i]);
	const left = ids.filter(isLeft);
	return { ...step, args: { ...step.args, ids: left, ...step.args.count === undefined ? {} : { count: left.length } }, ...step.poses ? { poses: step.poses.filter(isLeft) } : {} };
}

/** Acts as a line of a conversation: `(made Bench1; moved ThingA)`. */
function actsText(acts:readonly string[]):string {
	return `(${acts.join('; ')})`;
}

/** What a `spawn` or `copy` made: `made Bench1`, and the group its characters joined: `made Knight1, Knight2 in group Squad`. */
function madeText(ids:readonly string[], step:BuildStep):string {
	const group = str(step.args.group);
	return `made ${ids.join(', ')}${group ? ` in group ${group}` : ''}`;
}

/** What `step` did: `made Bench1`, `moved ThingA`; another feature's, as it said (`set wolf_hp to 40`). */
function actOf(step:BuildStep):string {
	const { verb, args } = step;
	const thing = String(args.thing);
	switch (verb) {
		case 'spawn':
		case 'copy':
			return madeText(idsOf(step), step);
		case 'move':
			return args.back === true ? `put ${thing} back` : args.facing !== undefined && args.from === thing && num(args.distance) === 0 ? `turned ${thing}` : `moved ${thing}`;
		case 'remove':
			return `took away ${thing}`;
		case 'dig':
			return `dug ${String(args.name)}`;
		case 'zone':
			return `laid out ${String(args.name)}`;
		case 'lay':
			return `made ${str(args.as) ?? 'a line'}, a ${String(args.kind)} from ${String(args.a)} to ${String(args.b)}`;
		case 'furnish':
			return `furnished ${placesOf(args).join(', ')}${args.part === undefined ? '' : ` ${String(args.part)}`}`;
		case 'clear':
			return `cleared ${placesOf(args).join(', ')}${exceptOf(args).length === 0 ? '' : ` but for ${exceptOf(args).join(', ')}`}`;
		default:
			return step.act ?? verb;
	}
}

/** The places a `furnish` or a `clear` names, one or a list. */
function placesOf(args:{ [name:string]:JsonValue }):string[] {
	return [args.place ?? []].flat().map(String);
}

/** The kinds a `clear` keeps, none or a list. */
function exceptOf(args:{ [name:string]:JsonValue }):string[] {
	return [args.except ?? []].flat().map(String);
}

/** How many a `spawn` makes: `count`, at least 1. */
function countOf(args:{ [name:string]:JsonValue }):number {
	return Math.max(1, Math.floor(num(args.count) ?? 1));
}

/** Whether a refusal rather than what was read: only a refusal is text. */
function isRefusal(part:unknown):part is NamingText {
	return typeof part === 'string' || typeof part === 'function';
}

/** The distance of `amount` of the way from `from` to the first thing in `toward`, or why it cannot be told: no such two things, or a `distance` as well. */
function shareOfWay(world:HostWorld<unknown>, amount:number, from:string | undefined, toward:readonly string[] | undefined, given:number | undefined):number | NamingText {
	const target = toward?.find((word) => poseOf(world, word));
	const start = from === undefined ? undefined : poseOf(world, from)?.point;
	const end = target === undefined ? undefined : poseOf(world, target)?.point;
	if (given !== undefined) {
		return 'toward_amount stands for distance: give one of them';
	}
	return start && end ? amount * distance(start, end) : 'toward_amount is a share of the way to a thing: it needs from= and a thing in toward=';
}

/**
 * What `against` says, read: a thing, a side, or a thing and its side. A side alone is of the place it is `in` or the thing it
 * is `from` (`isPlaced`), else it is a side of nothing, and refused.
 */
function readAgainst(world:HostWorld<unknown>, words:readonly string[] | undefined, isPlaced:boolean):SpotAsk['against'] | NamingText | undefined {
	if (!words?.length) {
		return undefined;
	}
	const [first, second] = words;
	const thing = world.find(first);
	if (words.length === 2 && thing === undefined && world.find(second) === undefined) {
		return `there is no ${first} to be against`;
	}
	if (words.length > 2 || (words.length === 2 && (thing === undefined || world.find(second) !== undefined))) {
		return 'against takes a thing, a side, or a thing and its side: against=[thing, side]';
	}
	if (thing === undefined && !isPlaced) {
		return `${first} is a side of what? give in= or from=, or against=[thing, ${first}]`;
	}
	return thing === undefined ? { side: first } : { thing: first, side: second };
}

/** What a thing of the kind `name` counts as to what repels ({@link SpawnKind.tags}): the kind's name, `character` or `landmark`, and its tags. */
function tagsOf(name:string | undefined, kind:SpawnKind | undefined, isCharacter:boolean):string[] {
	return [...name ? [name] : [], isCharacter ? RESERVED_TAGS.character : RESERVED_TAGS.landmark, ...kind?.tags ?? []];
}

/** What `make` made at the spot `at`, with the spot's note added to its own. A refused spot is passed on as it is. */
function made<TEntity>(at:Placed<TEntity> | NamingText, make:(at:Settled<TEntity>)=>Made):Made {
	if (isRefusal(at)) {
		return { ok: false, reason: at };
	}
	const { note, ...spot } = at;
	const done = make(spot);
	return done.ok && note !== undefined ? { ...done, note: joinNotes([...done.note === undefined ? [] : [done.note], note]) } : done;
}

/** Whether `verb` is one of world-building's own, or of its land plan. */
function isOwn(verb:string):boolean {
	return Object.hasOwn(WORLDBUILDING_VERB_DEFS, verb) || LAND_VERBS.includes(verb);
}

/** `notes` joined into one, each shown in the reader's names. */
function joinNotes(notes:readonly NamingText[]):NamingText {
	return (name) => notes.map((note) => showNamingText(note, name)).join('; ');
}

/** The note for a thing that slid `way` (`3 paces west`) to keep clear of `other`. With `canForce` it also says how to force it. */
function slidText(way:string, other:NamingText, canForce:boolean):NamingText {
	return (name) => `it stands ${way} of where you asked, to keep clear of ${showNamingText(other, name)}${canForce ? ': to put it exactly there, move it with force=true' : ''}`;
}

/** What `kind` is as a line, where it runs along one ({@link ThingKind.line}). */
function lineOf<TEntity>(kind:CharacterKind<TEntity> | ThingKind | undefined):LineFacts | undefined {
	return kind?.type === 'thing' ? kind.line : undefined;
}

/**
 * What `kind`, run through points, is made of at each pace along its line: a box by what it is, as wide as it lies
 * across its line where its kind says ({@link LineFacts.width}).
 */
function runShapes<TEntity>(axes:Axes, spacing:number, kind:CharacterKind<TEntity> | ThingKind | undefined):Shape[] {
	const [box] = defaultShapes(axes, spacing, 'thing');
	const width = lineOf(kind)?.width;
	return width === undefined || box?.type !== 'box' ? [box!] : [{ ...box, extent: box.extent.map((v, i) => (axes.up?.[i] ? v : width)) }];
}

/** How far `kind`, run along a line, reaches each side of it, in paces ({@link LineFacts.width}). */
function halfWidthOf<TEntity>(kind:CharacterKind<TEntity> | ThingKind | undefined):number {
	const width = lineOf(kind)?.width;
	return width === undefined ? RUN_HALF_WIDTH : width / 2;
}

/** What a line is to travel, in its own words: `carries boat, stops walk`; empty when it says nothing. */
function factsText({ carries = [], stops = [] }:LineFacts):string {
	return [...carries.length > 0 ? [`carries ${carries.join(' and ')}`] : [], ...stops.length > 0 ? [`stops ${stops.join(' and ')}`] : []].join(', ');
}

/** The points round `thing` (`called` so in words) as they lie, north up, and how to close a shape. */
function ringOf(thing:string, called = `the ${thing}`, n = RING_PACES):string[] {
	return [`Points round ${called}, north up, ${n} paces apart (any number works: ${thing}.north5_east5; to close a shape, end at the point it began at):`, `${thing}.north${n}_west${n}  ${thing}.north${n}  ${thing}.north${n}_east${n}`, `${thing}.west${n}  ${thing}  ${thing}.east${n}`, `${thing}.south${n}_west${n}  ${thing}.south${n}  ${thing}.south${n}_east${n}`];
}

/** A kind's params, each as an arg spec. */
function paramsOf(kind:SpawnKind):{ [kind:string]:ArgSpec } {
	return mapValues(kind.params ?? {}, (arg):ArgSpec => (typeof arg === 'string' ? { kind: arg } : arg));
}

/**
 * Where the places stand, in one line: each by the paces and the compass word from the first place, or from the place it lies
 * in (`Archway (a landmark, 10 paces north of Fountain)`); by its kind alone where the world has no axes or no pose for it.
 */
function placesRow(world:HostWorld<unknown> | undefined, places:readonly PlaceRow[], named:(id:string)=>string):string {
	const axes = axesOf(world);
	const pointOf = (id:string):Vec | undefined => world && poseOf(world, id)?.point;
	const items = places.map((place) => {
		const origin = places.find((other) => other.id === place.in) ?? places[0];
		const [here, there] = [pointOf(place.id), pointOf(origin.id)];
		const where = origin !== place && axes && here && there ? `${pacesToward(there, here, axes)} of ${named(origin.id)}` : '';
		const about = [place.kind && `${/^[aeiou]/i.test(place.kind) ? 'an' : 'a'} ${place.kind}`, where].filter(Boolean).join(', ');
		return `${named(place.id)}${about && ` (${about})`}`;
	});
	return `Places and things: ${items.join('; ')}`;
}

/** What a kind's row in the gamemaster's prompt says: `- Tree: age 1 to 300, size small|large: help`. */
function kindRow<TEntity>(name:string, kind:CharacterKind<TEntity> | ThingKind):string {
	const line = lineOf(kind);
	const takes = [...Object.entries(paramsOf(kind)).map(([key, spec]) => paramText(key, spec)), ...line ? ['through', 'svg'] : [], ...kind.varies ?? []].join(', ');
	// Its help first, as models heed it better there: `- Tree: grows in open ground; takes age 1 to 300`. What a line is to travel last.
	const said = [kind.help, takes && (kind.help ? `takes ${takes}` : takes), line && factsText(line)].filter(Boolean).join('; ');
	return `- ${name}${kind.type === 'character' ? ' (a character)' : ''}${said ? `: ${said}` : ''}`;
}

/** One param as a row says it: `age 1 to 300`, `size small|large`, just its name when it holds anything. */
function paramText(key:string, { names, min, max, integer }:ArgSpec):string {
	const range = min !== undefined && max !== undefined ? `${min} to ${max}` : min !== undefined ? `at least ${min}` : max !== undefined ? `at most ${max}` : '';
	return [key, names?.join('|') ?? [integer && range ? 'whole' : '', range].filter(Boolean).join(' ')].filter(Boolean).join(' ');
}

/** The block of `arc` that holds `step` itself, at any depth; none when no block does (a copy, a law's arc). */
function blockOf(arc:Arc, step:Step):Arc | undefined {
	if (arc.includes(step)) {
		return arc;
	}
	for (const value of arc.flatMap((s) => Object.values(s.args))) {
		const found = isArc(value) ? blockOf(value, step) : undefined;
		if (found) {
			return found;
		}
	}
	return undefined;
}

/** The IDs `step` made. */
function idsOf(step:Pick<BuildStep, 'verb' | 'args'>):string[] {
	const { ids, as, name } = step.args;
	return Array.isArray(ids) ? ids.map(String) : step.verb === 'copy' ? [String(as)] : step.verb === 'dig' ? [String(name)] : [];
}

const str = (value:JsonValue | undefined):string | undefined => (typeof value === 'string' && value ? value : undefined);
const num = (value:JsonValue | undefined):number | undefined => (typeof value === 'number' ? value : undefined);

declare module '../director/ArcDirector.js' {
	interface ArcDirector<TEntity> {
		/** {@link WorldbuildingFeature}: the world-building verbs over what `host` lets a gamemaster build. */
		withWorldbuilding(host:Worldbuilding<TEntity>, options?:WorldbuildingOptions<TEntity>):this;
		getWorldbuilding():WorldbuildingFeature<TEntity> | undefined;
	}
}
export function withWorldbuilding<TEntity>(this:ArcDirector<TEntity>, host:Worldbuilding<TEntity>, options:WorldbuildingOptions<TEntity> = {}):ArcDirector<TEntity> {
	return this.configureFeature(WorldbuildingFeature<TEntity>, () => new WorldbuildingFeature<TEntity>(), (feature) => feature.configure(host, options));
}

const isVec = (v:unknown):v is Vec => Array.isArray(v) && v.every((n) => typeof n === 'number');
const isPose = (v:unknown):v is Pose => isRecord(v) && isVec(v.point) && (v.facing === undefined || isVec(v.facing)) && (v.up === undefined || isVec(v.up));

/** Whether `v` reads as a saved {@link BuildStep}: its verb, args and seed, and what it has of the rest, of the kinds they are. */
function isBuildStep(v:unknown):v is BuildStep {
	const all = (list:unknown, is:(one:unknown)=>boolean):boolean => list === undefined || (Array.isArray(list) && list.every(is));
	const text = (one:unknown):boolean => one === undefined || typeof one === 'string';
	return isRecord(v) && typeof v.verb === 'string' && isRecord(v.args) && Object.values(v.args).every(isJson) && typeof v.seed === 'number' && typeof v.serial === 'number'
		&& all(v.poses, isPose) && all(v.path, isVec) && all(v.points, isVec) && all(v.sites, (n) => typeof n === 'number')
		&& (v.was === undefined || isPose(v.was)) && text(v.by) && text(v.act) && text(v.sets);
}
