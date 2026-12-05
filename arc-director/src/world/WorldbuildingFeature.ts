import { Channel } from '../arc/Channel.js';
import { isArc, isCountMap, type Arc, type ArcResult, type Step, type StepArg } from '../arc/arc-types.js';
import { argProblem } from '../arc/constraints.js';
import { argBase, type ArgSpec, type VerbArgKind, type VerbArgMap, type VerbDef } from '../arc/stock-verbs.js';
import { Gamemaster } from '../character/Gamemaster.js';
import type { ArcRunner } from '../character/arc-runner.js';
import type { Character } from '../character/Character.js';
import { namingText, parseTextWithIDs, showNamingText, readTextWithIDs, type NamingText } from '../character/text-with-ids.js';
import type { ArcDirector } from '../director/ArcDirector.js';
import type { CharacterSpec, RunnerCall } from '../director/director-types.js';
import { Feature, type PromptPart } from '../director/Feature.js';
import type { ModelChat } from '../director/ModelSlots.js';
import { internalsOf } from '../internals.js';
import type { LandPlan } from '../land/LandPlan.js';
import { LAND_VERBS, LandSurvey, type LandSurveyOptions } from '../land/LandSurvey.js';
import { BearingMode, type SeenObject } from '../perception/perception-types.js';
import { bearingOf } from '../perception/sight.js';
import { SightFeature } from '../perception/SightFeature.js';
import type { JsonValue, Scalar } from '../json.js';
import type { Mind } from '../mind/mind.js';
import { seedOf } from '../random.js';
import { pay } from './deal.js';
import { faceAt, FORMATION_PACES, formationOffsets, readFacing, stepToward, type FaceSpec } from './formation.js';
import { axesOf, poseOf } from './lookup.js';
import { areaShape, baseSpot, defaultShapes, groundAt, liesWithin, pathOf, scatterGap, scatterOffsets, type ShapeSource, type SpotAsk } from './placement.js';
import { areaGround, Ground, renameBase, withGround, type GroundNames } from './points.js';
import { SpotNet } from './SpotNet.js';
import { add, distance, unit } from './vec.js';
import { type HostWorld, type Pose, type Shape, type Vec } from './world-types.js';
import { Formation, PlacePart, PersonaPart, type BuildStep, type CharacterKind, type Dial, type Facing, type Made, type PlaceRow, type Placement, type Settled, type SpawnKind, type ThingKind, type Worldbuilding } from './worldbuilding-types.js';

/** How many places beyond its sight a gamemaster with a vantage is told of. */
const FARTHER = 8;

/** How many paces a spot of the ground is across when nothing says. */
const SPOT_PACES = 10;
/** Draws where each spot of the ground lies, so every game's spots lie alike. */
const SPOT_SEED = seedOf('spots');

/** What a mind writes to place something by itself, which a runner without a body cannot be placed by. */
const ME = 'me';

/** What a save keeps of world-building: the journal folded, and the highest number each base name has had. */
export interface WorldbuildingJSON {
	steps:BuildStep[];
	last:Readonly<Record<string, number>>;
	/** The land plan's landmarks, by the names they were shown by. */
	landmarks?:Readonly<Record<string, number>>;
}

/** A list of names and words, read as `id`s are: in its writer's names. */
const NAMES = { kind: 'string[]?', holdsIDs: true } as const satisfies ArgSpec;

/** The args that each name what a thing is put by. */
const ANCHORS = ['from', 'on', 'by', 'under', 'in', 'against'] as const;

/** The args whose words may each name a thing: where one is put, and the way to it or that it faces. */
const NAMING = [...ANCHORS, 'through', 'toward', 'facing', 'back_to'] as const;

/** Where a world-making verb puts something: one placement syntax for all of them (`Placement`). */
const PLACE_ARGS = {
	from: 'id?', toward: NAMES, toward_amount: { kind: 'number?', min: 0 }, distance: 'number?', in: 'id?', by: 'id?', under: 'id?', against: NAMES, on: 'id?',
} as const satisfies VerbArgMap;

/** Which way the one placed faces, for what is placed and turned: `spawn`, `move` and `copy`. */
const FACE_ARGS = { facing: NAMES, back_to: 'id?' } as const satisfies VerbArgMap;

/** What `through` means to a kind that runs through points ({@link ThingKind.runsThrough}). */
const THROUGH_MEANING = 'the points it runs through: [A, B] is one straight line from A to B, each point more goes on from the last; to close a shape, end at the point it began at';

const THROUGH_EXAMPLE = 'spawn(Fence, through=[Barn.north3_west3, Barn.north3_east3]) runs past the Barn, 3 paces north of it';

/** How many paces off the points shown round a thing lie. */
const RING_PACES = 3;

/** What each placement arg means: one wording for every verb that places. `toward_amount` and `distance` are two ways to say how far. */
const PLACE_MEANINGS:Readonly<Record<keyof typeof PLACE_ARGS, string>> = {
	from: 'a thing it starts from (alone: right where that thing is)',
	toward: 'a side or a thing: the way from there',
	distance: 'paces along that way (default 1)',
	toward_amount: '0 to 1: instead of distance, the share of the way to a toward thing',
	in: 'a place or thing it is inside',
	by: 'a thing it is beside',
	under: 'a thing it is beneath',
	against: 'a thing it touches, or a side of the in/from thing, or [thing, side]: against=[Cart, back] touches the Cart\x27s back; a side is north, south, east, west, or front, back, left or right by how the thing faces',
	on: 'a thing it stands on',
};

/** And which way it faces. */
const FACE_MEANINGS:Readonly<Record<keyof typeof FACE_ARGS, string>> = {
	facing: 'a side or a thing, or a list ending in one turn word: left, right, bit_left, bit_right (inward or outward in a formation)',
	back_to: 'a thing: its back is to it',
};

/** What a character's kind may vary, as `spawn` says it. */
const CHARACTER_MEANINGS = {
	role: 'a character\'s role',
	traits: 'a character\'s traits',
	feeling: 'what a character feels at first',
	backstory: 'what a character remembers of its past',
	carrying: 'what a character carries, as {"Egg":12}',
	arc: 'the steps a character takes first, written in { }',
	like: 'who a character is inside, one of its templates',
} as const;

/** The world-building verbs (`withWorldbuilding`), each there when the host gives the callback it runs on. */
export const WORLDBUILDING_VERB_DEFS = {
	spawn: {
		args: {
			kind: 'string', as: 'string?', count: 'number?', through: NAMES, ...PLACE_ARGS,
			formation: { kind: 'string?', names: Object.values(Formation) }, paces: 'number?', ...FACE_ARGS, ranks: { kind: 'number?', min: 1, integer: true },
			role: 'string?', traits: 'string[]?', feeling: 'string?', backstory: 'text?', carrying: 'bundle?', arc: 'arc?',
		},
		help: 'puts something new down',
		meanings: { through: THROUGH_MEANING, ...PLACE_MEANINGS, formation: 'line, circle, block or scatter (spread out at random over the in/on/from thing)', paces: 'paces apart in a formation', ranks: 'rows of a block', ...FACE_MEANINGS, as: 'its name', count: 'how many', ...CHARACTER_MEANINGS },
		examples: [
			'spawn(Bench, from=Well, toward=east, distance=3) is 3 paces east of the Well',
			'spawn(Archer, count=2, on=Wall, back_to=Den)',
			'spawn(Cart, in=Barn, facing=[Gate, bit_right])',
			'spawn(Wolf, count=4, formation=circle, from=Camp, facing=outward)',
			'spawn(Rock, count=6, formation=scatter, in=Field)',
			'spawn(Ring, in=Box)',
			'spawn(Guard, against=[Gate, front]) stands in front of the Gate',
		],
		channel: Channel.None,
	},
	move: {
		args: { thing: 'id', back: 'bool?', ...PLACE_ARGS, ...FACE_ARGS },
		help: 'puts a thing somewhere else, or turns it',
		meanings: { back: 'true: where it was before its last move, as it stood (nothing else needed)', ...PLACE_MEANINGS, ...FACE_MEANINGS },
		examples: ['move(Cart, from=Well, toward=north, distance=4)', 'move(Cart, back=true)'],
		channel: Channel.None,
	},
	copy: {
		args: { thing: 'id', as: 'string?', ...PLACE_ARGS, ...FACE_ARGS },
		help: 'a copy with what it holds',
		meanings: { ...PLACE_MEANINGS, ...FACE_MEANINGS, as: 'its name' },
		examples: ['copy(Cart, as=Cart2, from=Gate, toward=south, distance=2)'],
		channel: Channel.None,
	},
	remove: { args: { thing: 'id' }, help: 'takes a thing or a character away', channel: Channel.None },
	dig: { args: { name: 'string', width: 'number', depth: 'number', ...PLACE_ARGS }, help: 'expands the map: open ground, width by depth cells, made where there was none (past the map\'s edge, through woods); bare grass, no walls or roof: dig(NorthField, width=10, depth=8, from=Well, toward=north, distance=12); dig(Yard, width=5, depth=4, in=NorthField)', channel: Channel.None },
	tune: { args: { dial: 'string', to: 'string' }, help: 'sets a dial within its range, to one of its options, or true or false: tune(night_wolves, to=true)', channel: Channel.None },
	furnish: {
		args: { place: 'string[]', part: { kind: 'string?', names: Object.values(PlacePart) } },
		help: 'new furniture for a building or room, part=outside its grounds only: furnish(Hut, part=outside); furnish(HutBedroom)',
		channel: Channel.None,
	},
	clear: {
		args: { place: 'string[]', except: 'string[]?' },
		help: 'takes the furniture out of a building or room but for the except kinds: clear(HutBedroom); clear([Hut, Mill], except=[Bed])',
		channel: Channel.None,
	},
} as const satisfies Record<string, VerbDef>;

/** {@link WorldbuildingFeature}'s settings. */
export interface WorldbuildingOptions<TCtx = unknown> {
	/** Who may change the world. Default: gamemasters. */
	canBuild?:(runner:ArcRunner<TCtx>)=>boolean;
	/** Most changes one runner makes per thought; the rest are refused and it is told so. Default 24. */
	steps?:number;
	/** How many paces a spot of the ground is across ({@link Worldbuilding.getGround}), a whole number of 4 or more. Default 10. */
	spots?:number;
	/**
	 * The land plan: with it and the host's `land`, a builder lays out zones of these kinds on named landmarks (`zone`),
	 * joins them (`road`), runs rivers (`river`), and is shown the landmarks and kinds in place of the spots. Landmarks,
	 * zones and a grid zone's lots are places the other verbs put things by.
	 */
	land?:LandSurveyOptions;
}

/** A change to make: what the host did, the IDs it made, and what its maker is told besides. Its `undo` leaves what `kept` names of them. */
type Applied = Omit<Made, 'undo'> & { undo?:(kept?:ReadonlySet<string>)=>void; ids?:string[] };

/** A change that can be taken back: who made it, and what it made or moved, as found then. */
interface Built<TCtx> {
	step:BuildStep;
	runner:ArcRunner<TCtx>;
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

/** Where the thing of a step at an index goes, or why it cannot. */
type Placer = (i:number)=>Settled<unknown> | NamingText;

/**
 * The world-building verbs (`withWorldbuilding`): `spawn`, `move`, `copy`, `remove`, `dig`, `tune`, `furnish`, `clear`, each there
 * when the host gives the callback it runs on ({@link Worldbuilding}), placed by names (`Placement`), never by numbers.
 * With a land plan (its `land` option), `zone`, `road` and `river` lay out land on named landmarks ({@link LandSurvey}).
 * Every change is journaled with the seed it was made with and replayed on load, but for what the game saves itself
 * (`isSavedByGame`). A character's kind is a body the host makes and a character the library adds. Steps chained with
 * `&&` stand or fall together: when one fails, the changes its chain already made are taken back. A game takes back all
 * that was made since it said so, with no model asked ({@link markUndo}, {@link undo}).
 */
export class WorldbuildingFeature<TCtx = unknown> extends Feature<TCtx> {
	public override readonly order = 60;
	public override readonly saveKey = 'worldbuilding';
	private _host:Worldbuilding<unknown, TCtx> = {};
	private _options:WorldbuildingOptions<TCtx> = {};
	private _journal:BuildStep[] = [];
	/** The highest number each base name has had (`Wolf`: 3 once `Wolf3` was made), so a number never comes back. */
	private _last:Record<string, number> = {};
	/** Each runner's chain so far: each change of it that can be taken back, newest last. */
	private readonly _chains = new Map<string, Built<TCtx>[]>();
	/** What each runner's chain so far did, to stand in its mind's conversation once it stands. */
	private readonly _acts = new Map<string, BuildStep[]>();
	/** What {@link undo} takes back, oldest first, and the lines that tell of it; none before the first {@link markUndo}. */
	private _since:{ built:Built<TCtx>[]; lines:ActsLine[] } | undefined;
	/** The newest thing made of each kind, by the kind: what the kind's name stands for where no thing has it. */
	private readonly _newest = new Map<string, string>();
	/** Changes each mind's runner made since that mind last thought. */
	private readonly _made = new Map<string, number>();
	private _changed = false;
	/** The land plan, when the options give one. */
	private _land:LandSurvey | undefined;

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

	public configure(host:Worldbuilding<unknown, TCtx>, options:WorldbuildingOptions<TCtx>):this {
		this._host = host;
		this._options = { ...this._options, ...options };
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
		const given:Record<keyof typeof WORLDBUILDING_VERB_DEFS, unknown> = {
			spawn: host.spawn && host.getKinds, move: host.move, copy: host.copy, remove: host.remove, dig: host.dig, tune: host.getDials, furnish: host.furnish, clear: host.clear,
		};
		const params = this.paramArgs();
		this.director.withVerbs((v) => {
			const defs:Readonly<Record<string, Omit<VerbDef, 'args' | 'channel'> & { args:VerbArgMap; channel:typeof Channel.None }>> = WORLDBUILDING_VERB_DEFS;
			for (const [name, def] of Object.entries(defs)) {
				if (given[name as keyof typeof given]) {
					v.add(name, { ...def, ...name === 'spawn' ? this.spawnShape(def.args, def.meanings ?? {}, params) : {}, handler: (call:RunnerCall<TCtx>) => this.run(call) });
				}
			}
			for (const [name, def] of Object.entries(this.landShown() ? this._land!.verbDefs() : {})) {
				v.add(name, { ...def, handler: (call:RunnerCall<TCtx>) => this.run(call) });
			}
		});
	}

	/**
	 * `spawn`'s args, their meanings and its examples for the kinds the host gives: what runs along lines, and a character's
	 * parts (`arc`, and each part some kind
	 * `varies`) only where there is a character's kind, as a model fills in every field a reply's schema offers.
	 */
	private spawnShape(args:VerbArgMap, meanings:Readonly<Record<string, string>>, params:Record<string, VerbArgKind>):{ args:VerbArgMap; meanings:Record<string, string>; examples:string[] } {
		const kinds = Object.values(this._host.getKinds?.() ?? {});
		const characters = kinds.filter((one) => one.type === 'character');
		const templates = characters.length > 0 ? Object.keys(this._host.getTemplates?.() ?? {}) : [];
		const through = this.hasRunning() ? ['through'] : [];
		const parts = new Set<string>([...through, ...characters.length > 0 ? ['arc'] : [], ...templates.length > 0 ? ['like'] : [], ...characters.flatMap((kind) => kind.varies ?? [])]);
		const isOffered = (key:string):boolean => (!(key in CHARACTER_MEANINGS) && key !== 'through') || parts.has(key);
		const { kind, through: path, as, count, arc, ...more } = Object.fromEntries(Object.entries(args).filter(([key]) => isOffered(key))) as VerbArgMap;
		return {
			// A reply's schema takes them in this order: with the params last, a model could write no place after `width=8`,
			// and with the name later, no points after it.
			args: { kind, as, count, ...path ? { through: path } : {}, ...params, ...more, ...templates.length > 0 ? { like: { kind: 'string?', names: templates } } : {}, ...arc ? { arc } : {} },
			meanings: Object.fromEntries([...Object.entries(meanings).filter(([key]) => isOffered(key)), ...kinds.flatMap((one) => Object.entries(one.meanings ?? {}))]),
			examples: [...WORLDBUILDING_VERB_DEFS.spawn.examples, ...through.length > 0 ? [THROUGH_EXAMPLE] : [], ...new Set(kinds.flatMap((one) => one.examples ?? []))],
		};
	}

	/** Whether some kind it spawns runs through points. */
	private hasRunning():boolean {
		return Object.values(this._host.getKinds?.() ?? {}).some(runsThrough);
	}

	/** What each kind's params are to `spawn`: one optional arg each name, of the kind they all give it. The values are checked per kind as it is spawned. */
	private paramArgs():Record<string, VerbArgKind> {
		const own = Object.keys(WORLDBUILDING_VERB_DEFS.spawn.args);
		const out:Record<string, VerbArgKind> = {};
		for (const [name, kind] of Object.entries(this._host.getKinds?.() ?? {})) {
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
			: verb === 'copy'
				? (as ? as === name : base === String(args.thing).replace(/\d+$/, ''))
				: verb === 'spawn' && (name === kind || (as
					? as === name || (base === as && Number(args.count) > 1)
					: base === kind || base === `${String(args.in)}${kind}`));
	}

	/** A builder commands whom `spawn` made. */
	public override canCommand(runner:ArcRunner<TCtx>, character:Character<TCtx>):boolean {
		return this.canBuild(runner) && this._journal.some((step) => step.verb === 'spawn' && idsOf(step).includes(character.id));
	}

	/** The landmarks `mind` is about to be shown first, named ({@link LandSurvey.nameSites}), when its runner may build. */
	public override async prepare(mind:Mind<TCtx>, chat:ModelChat):Promise<void> {
		if (this.landShown() && this.canBuild(mind.owner)) {
			await this._land!.nameSites(this.vantageOf(mind).pose?.point, chat);
		}
	}

	/** What `mind` reads of the places and of the kinds `spawn` puts down, and what each takes, when its runner may build. */
	public override promptPart(mind:Mind<TCtx>):PromptPart | undefined {
		const kinds = Object.entries(this._host.spawn ? this._host.getKinds?.() ?? {} : {});
		const places = this._host.getPlaces?.() ?? [];
		const dials = Object.entries(this._host.getDials?.() ?? {});
		const templates = kinds.some(([, kind]) => kind.type === 'character') ? Object.entries(this._host.getTemplates?.() ?? {}) : [];
		// Shown only to who may build: showing a landmark names it.
		const land = this.canBuild(mind.owner) ? this.landLines(mind, kinds.length > 0) : [];
		const lines = [
			...places.length > 0 ? [this.placesLine(mind, places)].filter(Boolean) : [],
			// The landmarks stand for the spots: beside them, a small model places zones on spots.
			...this.groundLines(mind, land.length === 0),
			// Said so that a small model does not order a unit to carry what it just spawned.
			...kinds.length > 0 ? ['spawn puts it exactly where its args say, at once: no one needs to carry or place it there.', 'Kinds you can spawn (what each takes):', ...kinds.map(([name, kind]) => kindRow(name, kind)), 'Nothing else can be made: asked for something not listed, build the closest listed kind instead and say what you made; if none is close, say so.'] : [],
			...templates.length > 0 ? ['Who a character may be inside (like=):', ...templates.map(([name, template]) => `- ${name}${template.help ? `: ${template.help}` : ''}`)] : [],
			// A row each, as the kinds: else a model learns a dial's name only from a refusal.
			...dials.length > 0 ? ['Dials you can tune (now, and what each takes):', ...dials.map(([name, dial]) => dialRow(name, dial as Dial))] : [],
			...land,
		];
		return lines.length > 0 && this.canBuild(mind.owner) ? { section: lines.join('\n') } : undefined;
	}

	/**
	 * What each seen thing is on, in or under, as world-building last put it there, while it still lies within that thing's
	 * shapes: sight then says it in one phrase (`Apple on Table`). What the host says it is attached to stands.
	 */
	public override seen(ctx:TCtx, selfID:string, objects:SeenObject[]):SeenObject[] {
		const world = this.director.world;
		const put = world ? this.relations() : new Map<string, Relation>();
		const ids = new Set(objects.map((o) => o.id));
		return put.size === 0 ? objects : objects.map((o) => {
			const relation = put.get(o.id);
			return !o.attachedTo && relation && ids.has(relation.ground) && liesWithin(world!, o.id, relation.ground, this.shapeSource(world!)) ? { ...o, attachedTo: relation.ground, attachMode: relation.mode } : o;
		});
	}

	/** Who stands on, in or under what by the journal, the newest step of each thing: put elsewhere or taken away, it is not. A place is not a thing to be in. */
	private relations():Map<string, Relation> {
		const places = new Set((this._host.getPlaces?.() ?? []).map((place) => place.id));
		const out = new Map<string, Relation>();
		for (const { verb, args } of this._journal) {
			const [on, under, inside] = [str(args.on), str(args.under), str(args.in)];
			const relation:Relation | undefined = on ? { ground: on, mode: 'on' } : under ? { ground: under, mode: 'under' } : inside && !places.has(inside) ? { ground: inside, mode: 'in' } : undefined;
			const ids = verb === 'spawn' || verb === 'copy' ? idsOf({ verb, args, seed: 0 }) : verb === 'move' || verb === 'remove' ? [String(args.thing)] : [];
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
	 * Trees do not crowd out a Well, then the nearest others; else every one, from the first.
	 */
	private placesLine(mind:Mind<TCtx>, places:readonly PlaceRow[]):string {
		const world = this.director.world;
		const named = (id:string):string => mind.nameOf(id) || id;
		const vantage = mind.owner instanceof Gamemaster ? mind.owner.vantage : undefined;
		const from = vantage === undefined || !world ? undefined : poseOf(world, vantage)?.point;
		const axes = axesOf(world);
		if (!from || !axes) {
			return placesRow(world, places, named);
		}
		const ctx = this.director.contextOf(mind.thinkThread());
		const seen = new Set(ctx === undefined ? [] : this.director.getFeature(SightFeature)?.seenBy(ctx)?.objects.map((o) => o.id));
		const far = places.flatMap((place) => {
			const point = place.id === vantage || seen.has(place.id) ? undefined : poseOf(world!, place.id)?.point;
			return point ? [{ name: named(place.id), point, away: distance(from, point) }] : [];
		}).sort((a, b) => a.away - b.away);
		const bases = far.map(({ name }) => name.replace(/\d+$/, ''));
		const isNearest = bases.map((base, i) => bases.indexOf(base) === i);
		const told = new Set([true, false].flatMap((first) => far.filter((one, i) => isNearest[i] === first)).slice(0, FARTHER));
		const rows = far.filter((one) => told.has(one)).map(({ name, point, away }) => {
			const paces = Math.round(away);
			const where = paces === 0 ? '(here)' : `${paces} ${paces === 1 ? 'pace' : 'paces'} ${bearingOf({ point: from }, { point }, axes, BearingMode.Absolute)}`;
			return `the ${name} ${where}`;
		});
		return rows.length > 0 ? `Farther: ${rows.join('; ')}` : '';
	}

	/** The land round whom `mind` looks from, as {@link LandSurvey.lines} says it, where builders lay out land. */
	private landLines(mind:Mind<TCtx>, canSpawn:boolean):string[] {
		if (!this.landShown()) {
			return [];
		}
		const { id, pose } = this.vantageOf(mind);
		return this._land!.lines(pose?.point, !pose ? 'you' : id === mind.owner.id ? 'you' : `the ${mind.nameOf(id!) || id}`, canSpawn);
	}

	/** Whom `mind` looks from (a gamemaster's vantage, else its own runner) and where they stand, if anywhere. */
	private vantageOf(mind:Mind<TCtx>):{ id?:string; pose?:Pose } {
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
	private groundLines(mind:Mind<TCtx>, isSpotsShown:boolean):string[] {
		const world = this.director.world;
		const { id, pose } = this.vantageOf(mind);
		const net = this.spots();
		const named = (who:string):string => mind.nameOf(who) || who;
		const out:string[] = [];
		if (net && pose && isSpotsShown) {
			const here = net.nameAt(pose.point);
			const ahead = pose.facing && net.nameAt(add(pose.point, unit(pose.facing) ?? pose.facing, this._options.spots ?? SPOT_PACES));
			const row = (spot:string, what:string):string => `- ${spot} (${this._host.getGround!(net.find(spot)!.pose.point) ?? 'off the map'}), ${what}: ${net.neighborsOf(spot).map(([side, next]) => `${next} ${side}`).join(', ')}`;
			out.push(`Spots (a spot is a place, as in=${here}):`, row(here, id === mind.owner.id ? 'you are here' : `the ${named(id!)} is here`), ...ahead && ahead !== here ? [row(ahead, 'looked at')] : []);
		}
		if (world && axesOf(world) && this.hasRunning()) {
			const who = pose ? named(id!) : 'Barn';
			out.push(
				`Points (a point is a place on the ground, named by its paces from a thing or a ${isSpotsShown ? 'spot' : 'landmark'}): ${who}.north3 is 3 paces north of the ${who}, ${who}.north3_east3 is 3 north and 3 east of it, Well.south2_west4 is 2 south and 4 west of the Well. Any thing, any numbers.`,
				...pose ? [...ringOf(named(id!)), `Things in a circle round it need no points: count=8, formation=circle, from=${named(id!)}, paces=${RING_PACES}.`, ...this.saidThings(mind).filter((other) => other !== id).flatMap((other) => ringOf(named(other)))] : [],
			);
		}
		return out;
	}

	/** The things in sight that the newest line said to `mind` names. */
	private saidThings(mind:Mind<TCtx>):string[] {
		const line = mind.memory.lastHeard();
		const ctx = line === undefined ? undefined : this.director.contextOf(mind.thinkThread());
		const seen = ctx === undefined ? [] : this.director.getFeature(SightFeature)?.seenBy(ctx)?.objects ?? [];
		return seen.map((o) => o.id).filter((id) => new RegExp(`\\b${(mind.nameOf(id) || id).replace(/[^\w]/g, '.')}\\b`, 'i').test(line ?? '')).slice(0, 2);
	}

	private canBuild(runner:ArcRunner<TCtx>):boolean {
		return (this._options.canBuild ?? ((r) => r instanceof Gamemaster))(runner);
	}

	public override thoughtStarts(mind:Mind<TCtx>):void {
		this._made.delete(mind.id);
		// What its last reply made stands.
		this.settleChain(mind.voice);
	}

	/** A reply's join is written after its step, which may have run by then: known now, one that is no `&&` ended the chain. */
	public override stepStarts(runner:ArcRunner<TCtx>, step:Step):void {
		const block = this.blockOf(runner, step);
		const before = block?.[block.indexOf(step) - 1];
		if (before && (before.then ?? 'if_ok') !== 'if_ok') {
			this.settleChain(runner);
		}
	}

	/** The steps `step` is one of: its reply's so far, else its block in the program. */
	private blockOf(runner:ArcRunner<TCtx>, step:Step):Arc | undefined {
		return runner.replyOf(step)?.steps ?? blockOf(runner.arc ?? [], step);
	}

	/**
	 * A chain ends with the last step of its block, or one not joined on by `&&` (or `||` after a failure): its changes
	 * stand, or a failure takes them back.
	 */
	public override stepEnded(runner:ArcRunner<TCtx>, step:Step, result:ArcResult):void {
		const chain = this._chains.get(runner.id);
		const failed = result.status === 'failed';
		// A reply still being written has steps to come; what it runs beside a program is in no program.
		const block = this.blockOf(runner, step);
		const isLast = !block || (block.at(-1) === step && runner.replyOf(step)?.isWhole !== false);
		const then = isLast ? 'always' : step.then ?? 'if_ok';
		if (chain && (failed ? then !== 'if_failed' : then !== 'if_ok')) {
			if (failed) {
				chain.reverse().forEach((built) => this.takeBack(built));
				this._acts.delete(runner.id);
			}
			this.settleChain(runner);
		}
	}

	/**
	 * `built` taken back, and out of the journal: gives what of its step was, if any. What of it is gone or carried off since
	 * is left as it is, and stays in the journal.
	 */
	private takeBack(built:Built<TCtx>):BuildStep | undefined {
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
		else {
			this._journal.splice(this._journal.indexOf(step), 1);
		}
		this.markHandBuilt();
		return back;
	}

	/** What `runner`'s chain made stands: its mind's conversation says so, under what was asked, so it does not do that again. */
	private settleChain(runner:ArcRunner<TCtx>):void {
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
			this._host.commit?.();
		}
	}

	public override toJSON():JsonValue {
		const save:WorldbuildingJSON = { steps: this.folded(), last: { ...this._last }, ...this._land ? { landmarks: this._land.toJSON() } : {} };
		return save as unknown as JsonValue;
	}

	/** The journal of a save, replayed through the host but for what the game saves itself; then the game rebuilds once. */
	public override load(json:JsonValue | undefined):void {
		const save = json as unknown as WorldbuildingJSON | undefined;
		this._journal = structuredClone(save?.steps ?? []);
		this._last = { ...save?.last };
		this._chains.clear();
		this._acts.clear();
		this._since = undefined;
		this._land?.load(save?.landmarks);
		const world = this.director.world;
		if (!world || this._journal.length === 0) {
			this.markHandBuilt();
			return;
		}
		// Each step finds the lots as it found them live: a stock thing it moves is still on its lot.
		this._journal.forEach((step, i) => {
			this.markHandBuilt(this._journal.slice(0, i), step);
			this.apply(step, world, true);
		});
		this.markHandBuilt();
		this._host.commit?.();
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
	private run(call:RunnerCall<TCtx>):ArcResult {
		const { verb, runner } = call;
		const fail = (reason:NamingText):ArcResult => ({ status: 'failed', verb, reason });
		const world = this.director.world;
		if (!this.canBuild(runner)) {
			return fail('only a gamemaster changes the world');
		}
		const made = this._made.get(runner.mind?.id ?? runner.id) ?? 0;
		if (made >= (this._options.steps ?? 24)) {
			return fail(`no more changes for now (${made} made): see what stands, then go on`);
		}
		if (!world) {
			return fail('this world cannot be changed (no withWorld)');
		}
		const step:BuildStep = { verb, args: { ...call.args } as Record<string, JsonValue>, seed: seedOf(verb, this._journal.length) };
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
		if (runner.mind) {
			this._acts.set(runner.id, [...this._acts.get(runner.id) ?? [], step]);
		}
		this._made.set(runner.mind?.id ?? runner.id, made + 1);
		this._changed = true;
		if (done.undo) {
			const ids = verb === 'move' ? [String(step.args.thing)] : idsOf(step);
			const built = { step, runner, found: new Map(ids.map((id) => [id, world.find(id)])), undo: done.undo };
			this._chains.set(runner.id, [...this._chains.get(runner.id) ?? [], built]);
			this._since?.built.push(built);
		}
		const ids = done.ids;
		return { status: 'ok', verb, reason: ids?.length ? `made ${ids.join(', ')}${done.note ? ` (${done.note})` : ''}` : undefined, ...ids?.length ? { value: ids.length > 1 ? ids : ids[0], restsOn: { made: ids[0] } } : {} };
	}

	/**
	 * Make `step` through the host: the things it names are found here, and the args keep their names, so a replay finds
	 * them again; new IDs are named and kept in its args, so a replay makes the same. `replay`: from a save, whose
	 * characters' specs may stand already and whose blocks ran before. `by`: who asked, whose authority counts.
	 */
	private apply(step:BuildStep, given:HostWorld<unknown>, replay:boolean, by?:ArcRunner<TCtx>):Applied {
		const host = this._host;
		// The ground is named too: its spots, the land's landmarks and zones, the host's places of the ground, and the points off anything.
		const world = withGround(given, this.spots(), this.landShown() ? this._land : undefined, this.groundPlaces(given));
		const args = step.args;
		// What the game's own save holds is not made again; a spawned character is still the library's to add.
		const saved = replay && !!host.isSavedByGame?.(step);
		if (saved && step.verb !== 'spawn') {
			return { ok: true };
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
		const kinds = this._host.getKinds?.() ?? {};
		const kind = kinds[String(args.kind)];
		const runs = step.verb === 'spawn' && !!kind && runsThrough(kind) && Array.isArray(args.through) && args.through.length > 0;
		// What a reply held to a schema fills in (`through=[]`) is not asked for; what runs through points is one, however many are asked for.
		delete args[runs ? 'count' : 'through'];
		const rewrite = (keys:readonly string[], word:(text:JsonValue)=>JsonValue):void => keys.forEach((key) => {
			if (args[key] !== undefined) {
				args[key] = Array.isArray(args[key]) ? args[key].map(word) : word(args[key]);
			}
		});
		const isUnsaid = (key:string):boolean => args[key] === undefined || args[key] === '' || (Array.isArray(args[key]) && args[key].length === 0);
		const isMe = (word:JsonValue | undefined):boolean => typeof word === 'string' && renameBase(word, (base) => (base === ME ? '' : base)) !== word;
		if (by && !by.embodied && NAMING.flatMap((key) => args[key] ?? []).some(isMe)) {
			// Asked for "here" or "in front of me", models write `me` for whom the gamemaster looks from.
			const vantage = by instanceof Gamemaster ? by.vantage : undefined;
			if (!vantage) {
				return { ok: false, reason: 'you have no body to place it by: name a place or a thing' };
			}
			const here = (word:JsonValue):JsonValue => (typeof word === 'string' ? renameBase(word, (base) => (base === ME ? vantage : base)) : word);
			rewrite(NAMING, here);
		}
		// A kind's name where no thing has it is the newest of that kind it made: a reply that spawns a Campfire, then
		// people facing the Campfire, means the one it named MeadowCampfire1.
		const newest = (word:JsonValue):JsonValue => (typeof word === 'string' ? renameBase(word, (base) => (kinds[base] && world.find(base) === undefined ? this._newest.get(base) ?? base : base)) : word);
		rewrite(NAMING, newest);
		// Put nowhere in particular, a thing goes by where the gamemaster looks from ("make a campfire" means here).
		const looksFrom = by instanceof Gamemaster && step.verb !== 'move' ? by.vantage : undefined;
		if (looksFrom && !runs && ANCHORS.every(isUnsaid)) {
			args.from = looksFrom;
		}
		// Put by nothing, a thing goes toward a side from where it stands, or is turned there. Toward a thing may mean beside it.
		if (step.verb === 'move' && args.back !== true && ANCHORS.every(isUnsaid)) {
			const target = isUnsaid('toward') ? undefined : (args.toward as string[]).find((word) => poseOf(world, word));
			if (target !== undefined) {
				return { ok: false, reason: (name) => `${name(target)} is a thing: by=${name(target)} puts it beside it, and from=${name(String(args.thing))}, toward=${name(target)} moves it that way` };
			}
			if (!['toward', 'facing', 'back_to'].every(isUnsaid)) {
				Object.assign(args, { from: args.thing, ...isUnsaid('toward') ? { distance: 0 } : {} });
			}
		}
		// On the ground is where a thing stands anyway (a model writes `on=Ground` for "on the ground in front of me"), and so
		// is on the place it lies in, by what else it is put from.
		const floor = isUnsaid('from') || isUnsaid('on') ? undefined : world.find(String(args.on));
		if (str(args.on)?.toLowerCase() === 'ground' || (floor !== undefined && this._host.getPlaces?.().some(({ id, width }) => width !== undefined && world.find(id) === floor))) {
			delete args.on;
		}
		const [from, on, thing, beside, under] = [args.from, args.on, args.thing, args.by, args.under].map(str);
		// A step replayed with its poses kept is put where it stood: nothing it named need still be there.
		const isPlaced = step.poses !== undefined && (replay || args.back === true);
		// What a load takes away again may be gone from the game's own save.
		const lost = saved || isPlaced || runs || (replay && step.verb === 'remove') ? undefined : [from, on, thing, beside, under].find((id) => id !== undefined && world.find(id) === undefined);
		if (lost !== undefined) {
			// A side written for a thing: it goes toward that side, from what else is named, else from where it stands or would go.
			const start = [from, on, beside, under].find((id) => id !== undefined && id !== lost) ?? (step.verb === 'move' ? thing : looksFrom);
			const isSide = lost !== thing && !!stepToward(world, lost, undefined, { point: [] });
			return { ok: false, reason: (name) => (isSide ? `${lost} is a side, not a thing: ${start === undefined ? 'say from=thing with' : `from=${name(start)},`} toward=${lost}` : `there is no ${name(lost)}`) };
		}
		const words = args.toward as string[] | undefined;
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
		const ask:SpotAsk = { from, toward: words, distance: paces as number | undefined, in: str(args.in), by: beside, under, on, against: against as SpotAsk['against'] };
		if (runs && !step.path) {
			const path = pathOf(world, (args.through as JsonValue[]).map(String));
			if (isRefusal(path)) {
				return { ok: false, reason: path };
			}
			step.path = path;
		}
		ask.path = step.path;
		const place = (own:readonly Shape[], count = 1):Placer => this.placer(step, world, { ask, face: face as FaceSpec | undefined, own, count });
		switch (step.verb) {
			case 'spawn':
				return this.spawn(step, world, place, replay, saved, by);
			case 'move':
				return made(place(this.shapeSource(world).shapesOf(thing!))(0), (at) => host.move!(thing!, at));
			case 'copy': {
				const named = str(args.as);
				const as = named === undefined ? this.freshID(String(args.thing).replace(/\d+$/, '')) : replay ? named : this.claimID(named);
				args.as = as;
				return { ...made(place(this.shapeSource(world).shapesOf(thing!))(0), (at) => host.copy!(thing!, as, at, step.seed)), ids: [as] };
			}
			case 'remove':
				return this.remove(thing!, by);
			case 'dig': {
				args.name = replay ? args.name : this.claimID(String(args.name));
				// An area begins where it is put, its near edge `distance` from what it is put from.
				const area = axesOf(world) ? areaShape(axesOf(world)!, num(args.width) ?? 1, num(args.depth) ?? 1) : [];
				const dug = this.placer(step, world, { ask: { ...ask, isByEdge: true }, face: face as FaceSpec | undefined, own: area, count: 1 })(0);
				return { ...made(dug, (at) => host.dig!({ id: String(args.name), width: num(args.width) ?? 1, depth: num(args.depth) ?? 1, at }, step.seed)), ids: [String(args.name)] };
			}
			default:
				return this.tune(String(args.dial), String(args.to));
		}
	}

	/**
	 * Where each of `count` things of `step` goes, by its index: on a replay where it stood ({@link BuildStep.poses}); else
	 * the spot `ask` names for one made of `own`, moved to its slot of the formation (a count with none is scattered),
	 * turned as `face` says there, stood on the ground, and settled by the game, which keeps it in the step. A spot of a
	 * scatter the game turns down is drawn again from its spares.
	 */
	private placer(step:BuildStep, world:HostWorld<unknown>, { ask, face, own, count }:{ ask:SpotAsk; face?:FaceSpec; own:readonly Shape[]; count:number }):Placer {
		const source = this.shapeSource(world);
		const start = ask.from === undefined ? undefined : poseOf(world, ask.from)?.point;
		const turnedAt = (point:Vec, offset?:Vec):Facing | undefined => face && faceAt(world, face, point, start, offset);
		const facingOf = (facing:Facing | undefined):Pick<Pose, 'facing' | 'up'> => (facing ? { facing: facing.forward, up: facing.up } : {});
		// Where it lands as it stands at rest, then again as it turns there, so its own shape reaches the right way.
		const rest = baseSpot(world, ask, own, {}, source);
		const spot = isRefusal(rest) ? rest : baseSpot(world, ask, own, facingOf(turnedAt(rest.point)), source);
		const shape = formationOf(step.args) ?? Formation.Scatter;
		const offsets = isRefusal(spot) || count < 2 ? [] : shape === Formation.Scatter
			? scatterOffsets(world, spot, count, num(step.args.paces) ?? scatterGap(axesOf(world)!, own), step.seed)
			: this.slots(world, step.args, count, face, ask.distance);
		let spare = count;
		const paces = num(step.args.paces);
		const asked = { ...this.asked(this.director.world!, ask), ...paces === undefined ? {} : { paces } };
		return (i) => {
			const kept = step.poses?.[i];
			if (kept) {
				return { ...kept, asked };
			}
			if (isRefusal(spot)) {
				return spot;
			}
			if (isRefusal(offsets)) {
				return offsets;
			}
			for (let slot = i; ; slot = spare++) {
				const offset = offsets[slot];
				const moved = offset ? add(spot.point, offset) : spot.point;
				const facing = turnedAt(moved, offset);
				const point = spot.isGrounded ? groundAt(world, moved, own, facingOf(facing)) : moved;
				const settled = this._host.settle?.({ point, facing, slide: spot.slide, asked: offset ? { ...asked, offset } : asked }, step) ?? { point, ...facing && { facing: facing.forward } };
				if (!isRefusal(settled) || shape !== Formation.Scatter || spare >= offsets.length) {
					if (isRefusal(settled)) {
						return settled;
					}
					(step.poses ??= [])[i] = settled;
					return { ...settled, asked: offset ? { ...asked, offset } : asked };
				}
			}
		};
	}

	/** What `ask` names, as the host's entities. */
	private asked(world:HostWorld<unknown>, ask:SpotAsk):Placement<unknown> {
		const find = (id:string | undefined):unknown => (id === undefined ? undefined : world.find(id));
		// A word that names no thing is a side.
		const toward = ask.toward?.map((word) => world.find(word) ?? word);
		const against = ask.against && { thing: find(ask.against.thing), side: ask.against.side };
		return { from: find(ask.from), toward, distance: ask.distance, in: ask.in, by: find(ask.by), under: find(ask.under), against, on: find(ask.on), ...ask.path ? { path: ask.path } : {} };
	}

	/** The host's places of the ground ({@link Worldbuilding.getGroundPlace}), each the rectangle it covers. */
	private groundPlaces(world:HostWorld<unknown>):GroundNames {
		return { find: (name) => {
			const place = this._host.getGroundPlace?.(name);
			return place && areaGround(place.point, place.width, place.depth, axesOf(world));
		} };
	}

	/** What each thing is made of (the game's shapes, else a box by what it is), and the crowd's spacing that scales those boxes. */
	private shapeSource(world:HostWorld<unknown>):ShapeSource {
		const spacing = internalsOf(this.director).worldVerbs.crowd?.spacing ?? 1;
		return {
			spacing,
			shapesOf: (id) => {
				const entity = world.find(id);
				const own = entity === undefined ? undefined : world.geometry?.getShapes?.(entity);
				const axes = axesOf(world);
				return own?.length ? own : axes ? defaultShapes(axes, spacing, this.director.character(id) ? 'character' : world.isItem?.(id) ? 'item' : 'thing') : [];
			},
		};
	}

	/**
	 * `count` of a kind: things and bodies through the host, and a character's kind then the director's, a block as each
	 * one's program. `saved`: the game's save holds them, so only the characters are added.
	 */
	private spawn(step:BuildStep, world:HostWorld<unknown>, place:(own:readonly Shape[], count:number)=>Placer, replay:boolean, saved:boolean, by?:ArcRunner<TCtx>):Applied {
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
		const count = countOf(args);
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
		const axes = axesOf(world);
		const placer = place(kind.shapes ?? (axes ? defaultShapes(axes, this.shapeSource(world).spacing, kind.type === 'character' ? 'character' : 'thing') : []), count);
		const params = Object.fromEntries(Object.keys(kind.params ?? {}).filter((key) => args[key] !== undefined).map((key) => [key, args[key] as StepArg]));
		const undos:[id:string, undo:()=>void][] = [];
		const undo = (kept?:ReadonlySet<string>):void => undos.reverse().filter(([id]) => !kept?.has(id)).forEach(([, u]) => u());
		const runners = internalsOf(this.director).runners;
		const feeling = str(args.feeling);
		const notes:string[] = [];
		for (const [i, id] of ids.entries()) {
			if (!saved) {
				const at = placer(i);
				const made = isRefusal(at) ? { ok: false, reason: at } : host.spawn!(name, id, at, step.seed + i, params);
				if (!made.ok) {
					undo();
					// By its kind: a reply may hold many spawns, and a bare reason does not say which.
					const why = made.reason;
					return { ...made, reason: (named) => `${name}: ${why === undefined ? 'not made' : showNamingText(why, named)}` };
				}
				// Kept in the step, so what it says it made, and a replay, go by that name.
				ids[i] = made.id ?? id;
				undos.push([ids[i], made.undo ?? (() => undefined)]);
				notes.push(...made.note ? [made.note] : []);
				this._newest.set(name, ids[i]);
			}
			if (kind.type === 'character' && !runners.specs.has(id)) {
				const own = this.characterSpec(kind, id, args);
				// From a save the director wires it with the rest; live, it joins now.
				if (replay) {
					runners.addSolo(id, own);
				}
				else {
					this.director.addCharacter(id, own);
					undos.push([id, () => this.director.removeCharacter(id)]);
					const character = this.director.character(id);
					if (character && isArc(args.arc)) {
						character.obey(structuredClone(args.arc));
					}
				}
			}
			if (kind.type === 'character' && feeling && !replay) {
				this.director.getFeelings()?.express(id, feeling);
			}
			if (kind.type === 'character' && !saved && isCountMap(args.carrying)) {
				const paid = pay(world, [{ from: null, to: id, give: args.carrying }]);
				if (!paid.ok) {
					undo();
					return paid;
				}
			}
		}
		notes.push(...left.length > 0 ? [`${name} takes no ${left.join(' or ')}: left out`] : []);
		return { ok: true, undo, ids, ...notes.length > 0 ? { note: notes.join('; ') } : {} };
	}

	/**
	 * Why `kind` cannot be spawned with `args`, or nothing: a param it does not declare or one out of its bounds, a part of a
	 * character it does not vary, and what the world lacks to carry one out (feelings, transfers).
	 */
	private refusal(name:string, kind:CharacterKind<TCtx> | ThingKind, args:Record<string, JsonValue>, world:HostWorld<unknown>):NamingText | undefined {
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
		const varies:readonly string[] = kind.type === 'character' ? kind.varies ?? [] : [];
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

	/** Each of `count`'s offset from where the rest land, when `args` give a formation; none otherwise (one on its own stands where it is put). */
	private slots(world:HostWorld<unknown>, args:Record<string, JsonValue>, count:number, face:FaceSpec | undefined, distance:number | undefined):Vec[] | NamingText {
		const shape = formationOf(args);
		const paces = num(args.paces);
		return shape && count > 1
			? formationOffsets(world, shape, count, paces && paces > 0 ? paces : FORMATION_PACES, Math.floor(num(args.ranks) ?? Math.ceil(Math.sqrt(count))), face, { from: str(args.from), toward: args.toward as string[] | undefined, distance })
			: [];
	}

	/**
	 * The spec of a character of `kind`, its template (`like`) laid over it, then what `args` vary: its role and traits,
	 * and its backstory as a pinned memory.
	 */
	private characterSpec(kind:CharacterKind<TCtx>, id:string, args:Record<string, JsonValue>):CharacterSpec<TCtx> {
		const { type, help, params, varies, ...own } = kind;
		const { help: about, ...template } = this._host.getTemplates?.()[str(args.like) ?? ''] ?? {};
		const spec = { ...own, ...template, identity: { ...own.identity, ...template.identity }, memories: [...own.memories ?? [], ...template.memories ?? []] };
		const { role, traits, backstory } = { role: str(args.role), traits: Array.isArray(args.traits) ? args.traits.map(String) : undefined, backstory: args.backstory === undefined ? undefined : readTextWithIDs(args.backstory) };
		return {
			...spec,
			// What it is, for `units.filter("Wolf")` and its row among those commanded.
			tags: [...new Set([...spec.tags ?? [], String(args.kind)])],
			identity: { ...spec.identity, ...role ? { role } : {}, ...traits ? { traits } : {} },
			memories: [...spec.memories, ...backstory ? [{ text: namingText(backstory), tags: ['backstory', id], pinned: true }] : []],
		};
	}

	/** A thing taken away, or a character `by` has authority over: its body by the host, then the character for good. */
	private remove(id:string, by:ArcRunner<TCtx> | undefined):Applied {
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

	/** A dial set to `to` as it reads it (its own `parse`, or {@link stockParse}); else refused with what it takes. */
	private tune(name:string, to:string):Applied {
		const dials = this._host.getDials!();
		const dial = dials[name];
		if (!dial) {
			const names = Object.keys(dials);
			return { ok: false, reason: names.length > 0 ? `no dial ${name}: ${names.join(', ')}` : 'this world has no dials' };
		}
		const value = dial.parse ? dial.parse(to) : stockParse(dial as Dial, to);
		return value === undefined ? { ok: false, reason: `${name} takes ${dial.takes ?? stockTakes(dial as Dial)}` } : dial.set(value);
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
			// A world may find it by a part of it (`CottageBench` as `Cottage`): only what was made by it has it.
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

	/** The journal as a save keeps it: the last setting of each dial, and nothing of what was made and then taken away. */
	private folded():BuildStep[] {
		const out:BuildStep[] = [];
		for (const step of this._journal) {
			const id = String(step.args.thing ?? '');
			if (step.verb === 'tune') {
				out.splice(0, out.length, ...out.filter((s) => s.verb !== 'tune' || s.args.dial !== step.args.dial));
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
function leaveOut<TCtx>(kind:CharacterKind<TCtx> | ThingKind, args:Record<string, JsonValue>):string[] {
	const varies:readonly string[] = kind.type === 'character' ? kind.varies ?? [] : [];
	const isEmpty = (part:string):boolean => isCountMap(args[part]) && Object.keys(args[part]).length === 0;
	const parts:string[] = [...Object.values(PersonaPart), ...kind.type === 'character' ? [] : ['like', 'arc']];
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

/** Acts as a line of a conversation: `(made Bench1; moved Cottage)`. */
function actsText(acts:readonly string[]):string {
	return `(${acts.join('; ')})`;
}

/** What `step` did: `made Bench1`, `moved Cottage`. */
function actOf(step:BuildStep):string {
	const { verb, args } = step;
	const thing = String(args.thing);
	switch (verb) {
		case 'spawn':
		case 'copy':
			return `made ${idsOf(step).join(', ')}`;
		case 'move':
			return args.back === true ? `put ${thing} back` : args.facing !== undefined && args.from === thing && num(args.distance) === 0 ? `turned ${thing}` : `moved ${thing}`;
		case 'remove':
			return `took away ${thing}`;
		case 'dig':
			return `dug ${String(args.name)}`;
		case 'zone':
			return `laid out ${String(args.name)}`;
		case 'road':
		case 'river':
			return `made a ${verb} from ${String(args.a)} to ${String(args.b)}`;
		case 'furnish':
			return `furnished ${placesOf(args).join(', ')}${args.part === undefined ? '' : ` ${String(args.part)}`}`;
		case 'clear':
			return `cleared ${placesOf(args).join(', ')}${exceptOf(args).length === 0 ? '' : ` but for ${exceptOf(args).join(', ')}`}`;
		default:
			return `set ${String(args.dial)} to ${String(args.to)}`;
	}
}

/** The places a `furnish` or a `clear` names, one or a list. */
function placesOf(args:Record<string, JsonValue>):string[] {
	return [args.place ?? []].flat().map(String);
}

/** The kinds a `clear` keeps, none or a list. */
function exceptOf(args:Record<string, JsonValue>):string[] {
	return [args.except ?? []].flat().map(String);
}

/** How many a `spawn` makes: `count`, at least 1. */
function countOf(args:Record<string, JsonValue>):number {
	return Math.max(1, Math.floor(num(args.count) ?? 1));
}

/** The {@link Formation} a `spawn` stands them in, when it gives one. */
function formationOf(args:Record<string, JsonValue>):Formation | undefined {
	return Object.values(Formation).find((f) => f === args.formation);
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

/** The pose `at` the game made something with, or the refusal of a place for it. */
function made(at:Settled<unknown> | NamingText, make:(at:Settled<unknown>)=>Made):Made {
	return isRefusal(at) ? { ok: false, reason: at } : make(at);
}

/** Whether `kind` may run through points. */
function runsThrough<TCtx>(kind:CharacterKind<TCtx> | ThingKind):boolean {
	return kind.type === 'thing' && !!kind.runsThrough;
}

/** The points round `thing` as they lie, north up, and how to close a shape. */
function ringOf(thing:string, n = RING_PACES):string[] {
	return [`Points round the ${thing}, north up, ${n} paces apart (any number works: ${thing}.north5_east5; to close a shape, end at the point it began at):`, `${thing}.north${n}_west${n}  ${thing}.north${n}  ${thing}.north${n}_east${n}`, `${thing}.west${n}  ${thing}  ${thing}.east${n}`, `${thing}.south${n}_west${n}  ${thing}.south${n}  ${thing}.south${n}_east${n}`];
}

/** A kind's params, each as an arg spec. */
function paramsOf(kind:SpawnKind):Record<string, ArgSpec> {
	return Object.fromEntries(Object.entries(kind.params ?? {}).map(([key, arg]) => [key, typeof arg === 'string' ? { kind: arg } : arg]));
}

/**
 * Where the places stand, in one line: each by the paces and the compass word from the first place, or from the place it lies
 * in (`the Archway (a landmark, 10 paces north of the Fountain)`); by its kind alone where the world has no axes or no pose for it.
 */
function placesRow(world:HostWorld<unknown> | undefined, places:readonly PlaceRow[], named:(id:string)=>string):string {
	const axes = axesOf(world);
	const pointOf = (id:string):Vec | undefined => world && poseOf(world, id)?.point;
	const items = places.map((place) => {
		const origin = places.find((other) => other.id === place.in) ?? places[0];
		const [here, there] = [pointOf(place.id), pointOf(origin.id)];
		const paces = here && there ? Math.round(distance(there, here)) : 0;
		const where = origin !== place && axes && here && there ? `${paces} ${paces === 1 ? 'pace' : 'paces'} ${bearingOf({ point: there }, { point: here }, axes, BearingMode.Absolute)} of the ${named(origin.id)}` : '';
		const about = [place.kind && `${/^[aeiou]/i.test(place.kind) ? 'an' : 'a'} ${place.kind}`, where].filter(Boolean).join(', ');
		return `the ${named(place.id)}${about && ` (${about})`}`;
	});
	return `Places and things: ${items.join('; ')}`;
}

/** What a kind's row in the gamemaster's prompt says: `- Tree: age 1 to 300, size small|large: help`. */
function kindRow<TCtx>(name:string, kind:CharacterKind<TCtx> | ThingKind):string {
	const takes = [...Object.entries(paramsOf(kind)).map(([key, spec]) => paramText(key, spec)), ...runsThrough(kind) ? ['through'] : [], ...kind.type === 'character' ? kind.varies ?? [] : []].join(', ');
	// Its help first, as models heed it better there: `- Tree: grows in open ground; takes age 1 to 300`.
	const said = [kind.help, takes && (kind.help ? `takes ${takes}` : takes)].filter(Boolean).join('; ');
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
function idsOf(step:BuildStep):string[] {
	const { ids, as, name } = step.args;
	return Array.isArray(ids) ? ids.map(String) : step.verb === 'copy' ? [String(as)] : step.verb === 'dig' ? [String(name)] : [];
}

/** The words that turn a switch on or off. */
const SWITCH = new Map([['true', true], ['on', true], ['yes', true], ['false', false], ['off', false], ['no', false]]);

/**
 * `to` as a stock dial reads it: `true` or `false` for one whose value is a boolean, one of its options, or a number in
 * its range snapped to its step; none for anything else (an empty `to` too).
 */
function stockParse(dial:Dial, to:string):Scalar | undefined {
	if (typeof dial.get() === 'boolean') {
		return SWITCH.get(to.toLowerCase());
	}
	if (dial.options) {
		return dial.options.includes(to) ? to : undefined;
	}
	const n = to.trim() === '' ? NaN : Number(to);
	const base = dial.min ?? 0;
	// Rounded to 12 digits, so steps of 0.1 do not land on 0.30000000000000004.
	const value = dial.step ? Number((base + Math.round((n - base) / dial.step) * dial.step).toPrecision(12)) : n;
	return Number.isFinite(value) && value >= (dial.min ?? -Infinity) && value <= (dial.max ?? Infinity) ? value : undefined;
}

/** What a stock dial takes, as a refusal says it. */
function stockTakes(dial:Dial):string {
	const options = dial.options ?? [];
	return typeof dial.get() === 'boolean' ? 'true or false'
		: options.length > 0 ? [options.slice(0, -1).join(', '), options.at(-1)].filter(Boolean).join(' or ')
			: `${dial.step === 1 ? 'whole ' : ''}${dial.min ?? '…'} to ${dial.max ?? '…'}`;
}

/** What a dial's row in the gamemaster's prompt says: `- wolf_hp: 40, takes 10 to 80; how hard wolves are to kill`. */
function dialRow(name:string, dial:Dial):string {
	const now = dial.show ? dial.show(dial.get()) : String(dial.get());
	return `- ${name}: ${now}, takes ${dial.takes ?? stockTakes(dial)}${dial.help ? `; ${dial.help}` : ''}`;
}

const str = (value:JsonValue | undefined):string | undefined => (typeof value === 'string' && value ? value : undefined);
const num = (value:JsonValue | undefined):number | undefined => (typeof value === 'number' ? value : undefined);

declare module '../director/ArcDirector.js' {
	interface ArcDirector<TCtx, TEntity> {
		/** {@link WorldbuildingFeature}: the world-building verbs over what `host` lets a gamemaster build. */
		withWorldbuilding(host:Worldbuilding<TEntity, TCtx>, options?:WorldbuildingOptions<TCtx>):this;
		getWorldbuilding():WorldbuildingFeature<TCtx> | undefined;
	}
}
export function withWorldbuilding<TCtx, TEntity>(this:ArcDirector<TCtx, TEntity>, host:Worldbuilding<TEntity, TCtx>, options:WorldbuildingOptions<TCtx> = {}):ArcDirector<TCtx, TEntity> {
	return this.configureFeature(WorldbuildingFeature<TCtx>, () => new WorldbuildingFeature<TCtx>(), (feature) => feature.configure(host as Worldbuilding<unknown, TCtx>, options));
}
