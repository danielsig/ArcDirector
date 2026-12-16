import { Channel } from '../arc/Channel.js';
import type { VerbDef } from '../arc/stock-verbs.js';
import type { NamingText } from '../character/text-with-ids.js';
import type { ModelChat } from '../director/ModelSlots.js';
import type { JsonSchemaResponseFormat } from '../inference/provider.js';
import { orList } from '../text.js';
import { extractJson, isRecord, type JsonValue } from '../json.js';
import { pacesToward } from '../perception/sight.js';
import { basicPluralize } from '../perception/stringifiers.js';
import { fromLattice, toLattice, type Axes } from '../world/axes.js';
import { unpair } from '../world/pairing.js';
import { distance } from '../world/vec.js';
import { poseOf } from '../world/lookup.js';
import { areaGround, Ground, type GroundNames } from '../world/points.js';
import { areaShape, rectsOf, type Footing } from '../world/placement.js';
import { RESERVED_TAGS, type HostWorld, type Outcome, type Vec } from '../world/world-types.js';
import { type BuildStep, type Formation, type IsClear, type Repel, type Worldbuilding } from '../world/worldbuilding-types.js';
import { Border, LINE_KINDS, On, WATER, type GroundFacts, type LandArea, type LandKind, type LandLine, type LandOptions, type LandSite, type LandZone } from './land-types.js';
import { LandPlan } from './LandPlan.js';
import { isEqual, mapValues, uniq } from '../utils/collections.js';

/** The verbs that lay out land: their steps are what the plan is rebuilt from. */
export const LAND_VERBS:readonly string[] = ['zone', On.Road, On.River];

/** How many landmarks a gamemaster is shown when nothing says. */
const SHOWN = 24;

/** What `border=` takes when nothing says: `cliff` only where a kind has an `elevation`. */
const BORDERS:readonly string[] = [Border.Cliff];

/** Paces round a road's or a river's line that the host may draw it over. */
const LINE_REACH = 8;

/** Paces apart the points off a place a refused `zone` offers in its stead are tried at, and how far out they go. */
const SPOT_STEP = 10;
const SPOT_REACH = 100;

/** How many grid zones a gamemaster is shown the lots of. */
const LOT_ZONES = 6;

/** How many lots with no stock thing a zone's line of lots names. */
const LOTS_BUILT = 5;

/** The lot a thing is named after (`OakhamLot3House`: `OakhamLot3`), as a host names its stock thing (`GridKind.fill`). */
const LOT_OF_THING = /^.*?Lot\d+/;

/** A landmark's name from the model: two words, each a capital and small letters (`RiverBank`). */
const TWO_WORDS = /^[A-Z][a-z]+[A-Z][a-z]+$/;

/** A landmark's name where the model gives none: `Pin` and a number. */
const PIN = /^Pin\d+$/;

/** The land plan's settings for a director (`withWorldbuilding`'s `land`), and how a gamemaster is told of it. */
export interface LandSurveyOptions extends LandOptions {
	/**
	 * What `border=` takes, as the host draws it. Default `cliff` alone, which is offered only where a
	 * kind has an `elevation`, and goes only round such a kind.
	 */
	borders?:readonly string[];
	/** How the list of kinds says the ground a fact of `needs` names, after "only on" (`coast`: `the coast`). Default: the fact and `land` (`flat land`). */
	factWords?:{ readonly [name:string]:string };
	/** How many sites a gamemaster is shown as landmarks: the nearest, those no zone holds first. Default 24. */
	shown?:number;
	/**
	 * How the landmarks are named as they are first shown: `model`, two words each that fit their ground (`RiverBank`),
	 * asked of the gamemaster's model in one request, with `Pin` and a number for any it names badly; `pins`, `Pin` and a
	 * number only. Default `model`.
	 */
	naming?:'model' | 'pins';
}

/** A place a gamemaster is told the landmarks from: as it knows it (`the Player`), and where it stands in the world. */
export interface LandRef {
	name:string;
	point:Vec;
}

/** What a {@link LandSurvey} reads of its world-building. */
export interface LandSurveyDeps {
	host:()=>Pick<Worldbuilding<unknown>, 'getGroundFacts' | 'land'>;
	axes:()=>Axes | undefined;
	/** The journal, oldest first. */
	steps:()=>readonly BuildStep[];
	/** Whether `name` is already something else's (a character, a thing, a kind), so no landmark takes it. */
	isTaken:(name:string)=>boolean;
	/** Whether a thing the host puts down itself keeps what repels ({@link Worldbuilding.land}). */
	isClear:IsClear;
	/**
	 * Whether something built stands within `reach` paces of the straight way from `from` to `to`, of the world (of
	 * `from` alone when both are the same point). A river goes round what is built.
	 */
	isBuiltAlong:(from:Vec, to:Vec, reach:number)=>boolean;
	/** The points of a line run by `formation` through the places `through` in `world`, `width` paces wide, for `step`, or why there is none. */
	runLine:(step:BuildStep, world:HostWorld<unknown>, formation:Formation, through:readonly string[], width:number)=>readonly Vec[] | NamingText;
}

/** A plan's zones by name and its lines, as they stood. */
interface Laid {
	zones:ReadonlyMap<string, LandZone>;
	lines:readonly LandLine[];
}

/** A land step done: what takes it back, the zone it made, and its lots. */
export interface LandLaid extends Outcome {
	undo?:()=>void;
	ids?:string[];
	note?:string;
}

/**
 * The land plan as a gamemaster works it: its sites shown as named landmarks with the ground the host says they have,
 * `zone`, `road` and `river` checked against them and laid, and the host told where to draw again. The plan is rebuilt
 * from the journal's land steps. A landmark is named as it is first shown, by the model ({@link nameSites}) or `Pin` and a
 * number (from 1 up, the nearest first), and keeps its name for good, saves included, so a name in a conversation keeps
 * its landmark. Landmarks and zones are places the other world-building verbs put things by, as they do by a thing
 * ({@link find}); `zone`, `road` and `river` take any such place in turn: a zone grows from a landmark's site or the cell
 * holding any other place, and a river runs to a landmark or the site nearest any other place. A road runs right up to
 * each of its two places, the way one would walk between them ({@link LINE_KINDS}), round what is built. It is refused
 * when no way goes round. A river is kept off what is built where it can be. A grid zone's lots are places too, each the rectangle it covers; one built on by hand ({@link setHandBuilt}) takes no fill.
 */
export class LandSurvey implements GroundNames {
	private readonly _options:LandSurveyOptions;
	private readonly _deps:LandSurveyDeps;
	private _plan:LandPlan;
	private readonly _names = new Map<number, string>();
	private readonly _sites = new Map<string, number>();
	private _handBuilt = new Set<string>();
	/** The point of the world the landmarks were last shown round: a river runs on to just past them. */
	private _shownAt:Vec | undefined;

	constructor(options:LandSurveyOptions, deps:LandSurveyDeps) {
		this._options = options;
		this._deps = deps;
		this._plan = new LandPlan(options);
	}

	public get plan():LandPlan {
		return this._plan;
	}

	/** `zone`, `road` and `river`, as a gamemaster reads them. */
	public verbDefs():{ [verb:string]:VerbDef } {
		return {
			zone: {
				args: { name: 'string', kind: 'string', at: 'string[]', size: 'string?', in: 'string?', ...this.borders().length > 0 ? { border: 'string?' } : {} },
				help: `lays out land of a kind, grown from each at= place (a list grows one zone across them); size: ${this.sizeHelp()}; in=a zone it is a district of, grown inside it${this.borderHelp()}: ${this.zoneExamples().join('; ')}; zone again by its name moves it`,
				channels: Channel.None,
			},
			road: {
				args: { a: 'string', b: 'string' },
				help: 'a road between two places; through a border it makes a gate, across a river a bridge: road(ZoneA, ZoneB)',
				channels: Channel.None,
			},
			river: {
				args: { a: 'string', b: 'string', past: 'string?' },
				help: 'a river from where it rises to where it ends; both ends run on to water or off the land; past=a place it runs through on the way: river(ZoneA, ZoneB, past=PlaceA)',
				channels: Channel.None,
			},
		};
	}

	/** `zone` called with the game's own kinds and borders: at one place with a border, and across two. */
	private zoneExamples():string[] {
		const [first = 'kind', second = first] = Object.keys(this._options.kinds ?? {});
		const [border] = this.borders();
		return [`zone(ZoneA, kind=${first}, at=PlaceA, size=medium${border ? `, border=${border}` : ''})`, `zone(ZoneB, kind=${second}, at=[PlaceB, PlaceC], size=large)`];
	}

	/**
	 * What a gamemaster reads of the land round the first of `refs` (none: the plan's middle, round `you`): the nearest
	 * landmarks, those no zone holds first, a line each with its ground (its height as `level 2` where it is not 0), its
	 * paces and compass way from each of `refs`, and its neighbors among them, by rows from north to south; and the kinds it
	 * may lay out. `canSpawn`: it puts things down too.
	 */
	public lines(refs:readonly LandRef[], canSpawn:boolean):string[] {
		const kinds = Object.entries(this._options.kinds ?? {});
		this._shownAt = refs[0]?.point;
		const sites = this.shownFrom(this._shownAt);
		const axes = this._deps.axes();
		const away = (site:LandSite):string => (!axes ? '' : refs.map(({ name, point }) => {
			const at = this.toWorld(site.point);
			return distance(point, at) < 1 ? '' : `, ${pacesToward(point, at, axes)} of ${name}`;
		}).join(''));
		// Named nearest first, so the nearest have the shortest names.
		sites.forEach((site) => this.nameOf(site.id));
		const row = (site:LandSite):number[] => [...unpair(site.id)].reverse();
		const rows = [...sites].sort((a, b) => row(a)[0] - row(b)[0] || row(a)[1] - row(b)[1]);
		const ids = new Set(sites.map((site) => site.id));
		return [
			`The land round ${refs[0]?.name ?? 'you'}: lay out ${kinds.slice(0, 3).map(([name]) => basicPluralize(name)).join(', ')} and the like with zone, join them with road, and run water with river.${canSpawn ? ' spawn is for single things and small ground.' : ''}`,
			'Landmarks (named spots of the land, each with its ground and what lies next to it each way):',
			...rows.map((site) => `- ${this.siteLine(site, ids, (id) => this.nameOf(id), away(site))}`),
			...this.lotLines(),
			'Land kinds (the only words zone kind= takes):',
			...kinds.map(([name, kind]) => `- ${name}${[kind.help, kind.needs?.length ? `only on ${this.needText(kind.needs)}` : ''].filter(Boolean).join(', ').replace(/^(?=.)/, ': ')}`),
		];
	}

	/**
	 * Names the landmarks {@link lines} would first show round `from`, by asking the model on `chat` in one request for a
	 * name of two words each that fits its ground (`RiverBank`), unless the options say `pins`. A name that is not two
	 * words, or is another's, is left out, and that landmark takes `Pin` and a number as it is shown; a failed request
	 * leaves them all so.
	 */
	public async nameSites(from:Vec | undefined, chat:ModelChat):Promise<void> {
		if (this._options.naming === 'pins') {
			return;
		}
		const sites = this.shownFrom(from);
		const fresh = sites.filter((site) => !this._names.has(site.id));
		if (fresh.length === 0) {
			return;
		}
		let names:unknown;
		try {
			const res = await chat({ messages: [{ role: 'user', content: this.namingAsk(fresh, sites) }], responseFormat: namesFormat(fresh.length), enableReasoning: false });
			const reply = extractJson(res.content ?? '');
			names = isRecord(reply) ? reply.names : undefined;
		}
		catch {
			return;
		}
		if (!Array.isArray(names)) {
			return;
		}
		fresh.forEach((site, i) => {
			const name = names[i];
			if (typeof name === 'string' && TWO_WORDS.test(name) && !this.isTaken(name)) {
				this.give(site.id, name);
			}
		});
	}

	/**
	 * Lays out `step` (`zone`, `road` or `river`) and has the host draw what changed. Live, its args are checked first, the places
	 * they name found in `world`, and the sites and points they come to kept in it, so a replay asks nothing, wherever those places
	 * have gone since. Refused by the host, the plan is as it was.
	 */
	public apply(step:BuildStep, replay:boolean, world:HostWorld<unknown>):LandLaid {
		const refused = replay ? undefined : step.verb === 'zone' ? this.readZone(step, world) : this.readLine(step, world);
		if (refused) {
			return { ok: false, reason: refused };
		}
		const was = laidOf(this._plan);
		try {
			lay(this._plan, step);
		}
		catch (error) {
			this.rebuild(this._deps.steps());
			return { ok: false, reason: error instanceof Error ? error.message : String(error) };
		}
		const drawn = this.draw(was);
		if (!drawn.ok) {
			this.rebuild(this._deps.steps());
			return drawn;
		}
		const lots = step.verb === 'zone' ? this.lotsText(String(step.args.name)) : undefined;
		return { ok: true, undo: () => this.rebuild(this._deps.steps().filter((other) => other !== step)), ...step.verb === 'zone' ? { ids: [String(step.args.name)] } : {}, ...lots && { note: `lots ${lots}` } };
	}

	/** The plan laid out anew from the land steps of `steps`, but those it cannot lay, and drawn again where it changed. */
	public rebuild(steps:readonly BuildStep[]):void {
		const was = laidOf(this._plan);
		this._plan = new LandPlan(this._options);
		this._plan.setHandBuilt(this._handBuilt);
		for (const step of steps.filter((one) => LAND_VERBS.includes(one.verb))) {
			try {
				lay(this._plan, step);
			}
			catch {
				// A step the plan cannot lay as it now stands (a district of a zone since laid inside it) is left out.
			}
		}
		this.draw(was);
	}

	/**
	 * Marks the lots `places` name (a lot, or a point off one: `OakhamLot3.north2`) and those `things` are named after
	 * (`OakhamLot3House`) as built on by hand, and those no longer named as not, and has the host draw again the lots
	 * whose fill that changed.
	 */
	public setHandBuilt(places:readonly string[], things:readonly string[] = []):Outcome {
		const was = this._handBuilt;
		this._handBuilt = new Set([...places.map((word) => word.split('.')[0]), ...things.flatMap((thing) => thing.match(LOT_OF_THING) ?? [])]);
		this._plan.setHandBuilt(this._handBuilt);
		const changed = uniq([...was, ...this._handBuilt]).filter((name) => was.has(name) !== this._handBuilt.has(name)).flatMap((name) => this._plan.getLot(name) ?? []);
		const host = this._deps.host();
		return changed.length > 0 && host.land ? host.land(spanOf(changed), this._plan, this._deps.isClear) : { ok: true };
	}

	/**
	 * Where a named landmark, a zone or a lot lies, as a place to put things by: a landmark is a point; a zone is its middle
	 * and the ground round it each way its {@link LandPlan.coreOf} reaches; a lot its middle and its rectangle. None for
	 * any other word.
	 */
	public find(name:string):Ground | undefined {
		const lot = this._plan.getLot(name);
		const axes = this._deps.axes();
		if (lot) {
			const [width, depth] = [0, 1].map((k) => lot.max[k] - lot.min[k] + 1);
			const middle = [0, 1].map((k) => lot.min[k] + [width, depth][k] / 2);
			return areaGround(this.toWorld(middle), width, depth, axes);
		}
		const site = this._sites.get(name);
		const zone = this._plan.getZone(name);
		const core = zone ? this._plan.coreOf(zone) : site === undefined ? undefined : { point: this._plan.getSite(site).point, reach: 0 };
		return core && new Ground({ point: this.toWorld(core.point) }, [{ type: 'sphere', radius: core.reach }]);
	}

	/** The landmarks' names, for a save. */
	public toJSON():{ [name:string]:number } {
		return Object.fromEntries(this._sites);
	}

	/** An empty plan, drawn so, and the landmarks named as a save says, before its steps are replayed. */
	public load(names:{ readonly [name:string]:number } = {}):void {
		this._handBuilt = new Set();
		this.rebuild([]);
		this._names.clear();
		this._sites.clear();
		Object.entries(names).forEach(([name, id]) => this.give(id, name));
	}

	/** The sites a gamemaster is shown round `from` (none: the plan's middle), nearest first: those no zone holds first, then the rest. */
	private shownFrom(from:Vec | undefined):LandSite[] {
		const count = this._options.shown ?? SHOWN;
		const near = this._plan.nearestSites(from ? this.toPlan(from) : [0, 0], count * 2);
		const shown = new Set([...near.filter((site) => !this.holderOf(site)), ...near.filter((site) => this.holderOf(site))].slice(0, count));
		return near.filter((site) => shown.has(site));
	}

	/** The lots of the grid zones, a line a zone, as {@link lotsText} says them; none without one. */
	private lotLines():string[] {
		const zones = uniq(this._plan.lots().map((lot) => lot.zone)).slice(0, LOT_ZONES);
		return zones.length === 0 ? [] : [
			`Lots (the plots of a grid zone, places like any other: in=${this._plan.lots()[0].name} puts a thing on one, and takes the place of its stock thing):`,
			...zones.map((zone) => `- ${zone}: ${this.lotsText(zone)}`),
		];
	}

	/**
	 * `OakhamLot1 to OakhamLot24, each with a stock House but those built on or crossed by a road or a river
	 * (OakhamLot3); OakhamLot9 a Well`: the lots of `zone`, each run of numbers once, and its square apart; none for no lots.
	 */
	private lotsText(zone:string):string | undefined {
		const lots = this._plan.lots().filter((lot) => lot.zone === zone);
		if (lots.length === 0) {
			return undefined;
		}
		const kind = this._options.kinds?.[this._plan.getZone(zone)!.kind];
		const fills = uniq(kind?.layout === 'grid' ? kind.fill ?? [] : []);
		const square = lots.find((lot) => lot.isSquare && lot.fill !== undefined);
		const bare = lots.filter((lot) => lot.fill === undefined).map((lot) => lot.name);
		const numbers = lots.map((lot) => Number(lot.name.slice(`${zone}Lot`.length)));
		const runs = numbers.filter((n, i) => numbers[i - 1] !== n - 1).map((n) => {
			const end = numbers.findIndex((m, i) => m >= n && numbers[i + 1] !== m + 1);
			return numbers[end] === n ? `${zone}Lot${n}` : `${zone}Lot${n} to ${zone}Lot${numbers[end]}`;
		});
		const stock = fills.length === 0 ? '' : `, each with a stock ${orList(fills)}${bare.length > 0 ? ` but those built on or crossed by a road or a river (${bare.slice(0, LOTS_BUILT).join(', ')}${bare.length > LOTS_BUILT ? ', …' : ''})` : ''}`;
		return `${runs.join(', ')}${stock}${square ? `; ${square.name} a ${square.fill}` : ''}`;
	}

	/** `SpotA (flat, river, level 2, in ZoneA), 30 paces south of you: SpotB north, SpotC east`: `site` by `name`, its ground, how far it is (`away`), and those of `ids` beside it. */
	private siteLine(site:LandSite, ids:ReadonlySet<number>, name:(id:number)=>string, away = ''):string {
		const holder = this.holderOf(site);
		const { facts: ground, height } = this.groundOf(site.id);
		const facts = [...ground, ...height !== 0 ? [`level ${height}`] : [], ...holder ? [`in ${holder}`] : []];
		const next = Object.entries(site.neighbors).filter(([, id]) => ids.has(id)).map(([side, id]) => `${name(id)} ${side}`);
		return `${name(site.id)}${facts.length > 0 ? ` (${facts.join(', ')})` : ''}${away}${next.length > 0 ? `: ${next.join(', ')}` : ''}`;
	}

	/** What asks the model to name `fresh`, a line each by its number (`#1`), beside the others of `shown` by their names. */
	private namingAsk(fresh:readonly LandSite[], shown:readonly LandSite[]):string {
		const numbers = new Map(fresh.map((site, i) => [site.id, `#${i + 1}`]));
		const ids = new Set(shown.filter((site) => numbers.has(site.id) || this._names.has(site.id)).map((site) => site.id));
		const used = [...this._plan.zones.map((zone) => zone.name), ...shown.flatMap((site) => this._names.get(site.id) ?? [])];
		return [
			`Name these spots of a land for its map. Each name is two English words written as one, each word starting with a capital letter (LikeThis), that fit the spot's ground and what lies next to it. Make every name easy to tell from the others, with no digits${used.length > 0 ? `, and use none of these names, which are taken: ${used.join(', ')}` : ''}.`,
			...fresh.map((site) => this.siteLine(site, ids, (id) => numbers.get(id) ?? this._names.get(id)!)),
			`Reply with only the ${fresh.length} names, in this order, as {"names": ["…", "…"]}.`,
		].join('\n');
	}

	/** Whether `name` is a landmark's, a zone's or a land kind's, in any case, or the world's for something else. */
	private isTaken(name:string):boolean {
		const lower = name.toLowerCase();
		return [...this._sites.keys(), ...this._plan.zones.map((zone) => zone.name), ...Object.keys(this._options.kinds ?? {})].some((other) => other.toLowerCase() === lower)
			|| this._deps.isTaken(name);
	}

	/** Site `id` named `name` for good. */
	private give(id:number, name:string):void {
		this._names.set(id, name);
		this._sites.set(name, id);
	}

	/** `tiny (16 paces across), small (45), …`: each size word, and the paces across a square of its area. */
	private sizeHelp():string {
		return this._plan.sizes.map((size, i) => {
			const across = Math.round(Math.sqrt(this._plan.getSize(size)!));
			return `${size} (${i === 0 ? `${across} paces across` : across})`;
		}).join(', ');
	}

	/** What `border=` takes: `cliff` only where a kind has an `elevation`. */
	private borders():readonly string[] {
		const isStepped = this.steppedKinds().length > 0;
		return (this._options.borders ?? BORDERS).filter((border) => isStepped || border !== Border.Cliff);
	}

	/** The kinds whose land stands above or below the land round it. */
	private steppedKinds():string[] {
		return Object.entries(this._options.kinds ?? {}).filter(([, kind]) => kind.elevation).map(([name]) => name);
	}

	/** `zone`'s help on `border=`, after a `; `: what each border does where roads cross. */
	private borderHelp():string {
		const borders = this.borders();
		const runs = borders.filter((border) => border !== Border.Cliff);
		return [
			...runs.length > 0 ? [`border=${orList(runs)} runs round its edge, with gates where roads cross`] : [],
			...borders.includes(Border.Cliff) ? ['border=cliff is a sheer step, stairs where roads cross'] : [],
		].map((help) => `; ${help}`).join('');
	}

	/** Why `zone` cannot be laid out as its args say, or nothing, with its size kept in it, and the sites of the landmarks `at` names and the points of its other places. */
	private readZone(step:BuildStep, world:HostWorld<unknown>):NamingText | undefined {
		const { args } = step;
		const name = String(args.name);
		const kinds = this._options.kinds ?? {};
		const kind = kinds[String(args.kind)];
		const sizes = this._plan.sizes;
		const borders = this.borders();
		const parent = str(args.in);
		const size = str(args.size) ?? sizes[Math.floor(sizes.length / 2)];
		if (this._sites.has(name)) {
			return `${name} is a landmark: give the zone a name of its own`;
		}
		if (!kind) {
			return `no land kind ${String(args.kind)}: ${Object.keys(kinds).join(', ')}`;
		}
		if (!sizes.includes(size)) {
			return `no size ${size}: ${orList(sizes)}`;
		}
		if (str(args.border) && !borders.includes(String(args.border))) {
			return borders.length > 0 ? `no border ${String(args.border)}: ${orList(borders)}` : 'border= is not for this land: leave it out';
		}
		if (args.border === Border.Cliff && !kind.elevation) {
			return `border=cliff goes only round a kind that stands above or below the land round it: ${orList(this.steppedKinds())}`;
		}
		if (parent !== undefined && (this._plan.isInside(parent, name) || !this._plan.getZone(parent))) {
			return parent === name ? 'a zone is no district of itself' : this._plan.getZone(parent) ? `${name} cannot be a district of its own district ${parent}` : `there is no zone ${parent}`;
		}
		const words = [args.at ?? []].flat().map(String).filter(Boolean);
		if (words.length === 0 && parent === undefined) {
			return `at= names the place it grows from${this.fitting(kind, words, world)}`;
		}
		const sites:number[] = [];
		const points:Vec[] = [];
		for (const word of words) {
			const place = this.placeOf(word, world);
			if (!place) {
				return `there is no place ${word}${this.fitting(kind, words, world)}`;
			}
			const holder = this._plan.at(place.point).zone;
			if (holder !== undefined && holder !== parent && !this._plan.isInside(holder, name)) {
				return this._plan.getZone(word) ? `${word} is a zone: in=${word} lays this out inside it` : `${word} is ${holder}'s land${this.fitting(kind, words, world)}`;
			}
			const missing = (kind.needs ?? []).filter((fact) => !this.groundAt(place.point).facts.includes(fact));
			if (missing.length > 0) {
				return `${String(args.kind)} goes only on ${this.needText(kind.needs!)}, and ${word} is not ${orList(missing)}${this.fitting(kind, words, world)}`;
			}
			if (place.site === undefined) {
				points.push(place.point);
			}
			else {
				sites.push(place.site);
			}
		}
		args.size = size;
		step.sites = sites;
		step.points = points;
		return undefined;
	}

	/**
	 * Why a `road` or a `river` cannot run as its args say, or undefined, with the way it runs then kept in the step. How
	 * the way is found is its kind's ({@link LINE_KINDS}): a kind with a formation follows the points that formation finds
	 * for it. Any other runs over the sites from `a` to `b`, by `past` when it names one, and never up a step.
	 */
	private readLine(step:BuildStep, world:HostWorld<unknown>):NamingText | undefined {
		const { verb, args } = step;
		const ends = [args.a, args.b].map(String);
		if (ends[0] === ends[1]) {
			return `a ${verb} joins two places: name another`;
		}
		const formation = LINE_KINDS[verb]!.formation;
		if (formation !== undefined) {
			const way = this._deps.runLine(step, world, formation, ends, this._options.lineWidth ?? 1);
			if (typeof way === 'string' || typeof way === 'function') {
				return way;
			}
			step.points = way.map((point) => this.toPlan(point).map((v) => v + 0));
			return undefined;
		}
		const past = str(args.past);
		const words = [ends[0], ...past === undefined ? [] : [past], ends[1]];
		const stops = words.map((word) => {
			const zone = this._plan.getZone(word);
			const place = zone ? undefined : this.placeOf(word, world);
			return zone ? this._plan.sitesOf(zone) : place && [place.site ?? this._plan.nearestSites(place.point, 1)[0].id];
		});
		const lost = words.find((word, i) => !stops[i]);
		if (lost !== undefined) {
			return `there is no place ${lost}`;
		}
		let way:number[] = [];
		for (const stop of stops.slice(1)) {
			const leg = this._plan.route(way.length > 0 ? [way.at(-1)!] : stops[0]!, stop!, (point) => this.groundAt(point).height, 0);
			if (leg.length === 0) {
				return `no way downhill from ${ends[0]}${past === undefined ? '' : ` past ${past}`} to ${ends[1]}`;
			}
			way = [...way, ...leg.slice(way.length > 0 ? 1 : 0)];
		}
		step.sites = this.runOn(way);
		return undefined;
	}

	/**
	 * River `way` run on downhill from both ends to water or just past the landmarks shown last, where it does not end
	 * in water already: round zones and what is built, and over none of its own sites.
	 */
	private runOn(way:readonly number[]):number[] {
		const shown = new Set(this.shownFrom(this._shownAt).map((site) => site.id));
		const isEnd = (id:number):boolean => !shown.has(id) || this.groundOf(id).facts.includes(WATER);
		const ends = uniq([...shown].flatMap((id) => [id, ...Object.values(this._plan.getSite(id).neighbors)])).filter((id) => isEnd(id) && !way.includes(id));
		const spacing = this._plan.spacing;
		const cost = (open:number):((from:number, id:number)=>number) => (from, id) => {
			const point = this._plan.getSite(id).point;
			return id !== open && way.includes(id) ? Infinity : this._plan.at(point).zone !== undefined || this._deps.isBuiltAlong(this.toWorld(point), this.toWorld(point), spacing / 2) ? spacing : 0;
		};
		const height = (point:Vec):number => this.groundAt(point).height;
		const [first, last] = [way[0], way.at(-1)!];
		const up = isEnd(first) ? [first] : this._plan.route(ends, [first], height, 0, cost(first));
		const down = isEnd(last) ? [last] : this._plan.route([last], ends, height, 0, cost(last));
		return [...up.slice(0, -1), ...way, ...down.slice(1)];
	}

	/**
	 * Where place `word` lies on the plan: a landmark's site and point, else the place's point (its middle, for one with
	 * an extent) to the whole pace, never -0, which a save keeps as 0. None for no place.
	 */
	private placeOf(word:string, world:HostWorld<unknown>):{ point:Vec; site?:number } | undefined {
		const site = this._sites.get(word);
		if (site !== undefined) {
			return { point: this._plan.getSite(site).point, site };
		}
		const point = poseOf(world, word)?.point;
		return point && { point: this.toPlan(point).map((k) => Math.floor(k) + 0) };
	}

	/**
	 * `: Yard.south40, Pin5 or Pin9 would do`: what `kind` may take and no zone holds nearest the first of `words` that names a
	 * place: a point off it ({@link spotBy}), then the named landmarks.
	 */
	private fitting(kind:LandKind, words:readonly string[], world:HostWorld<unknown>):string {
		const [word, first] = words.map((one) => [one, this.placeOf(one, world)] as const).find(([, place]) => place) ?? [];
		const landmark = [...this._sites.values()][0];
		const near = first?.point ?? (landmark === undefined ? [0, 0] : this._plan.getSite(landmark).point);
		const spots = first ? [this.spotBy(kind, word!, first.point)].filter((spot) => spot !== undefined) : [];
		const away = (site:LandSite):number => (site.point[0] - near[0]) ** 2 + (site.point[1] - near[1]) ** 2;
		const fit = [...spots, ...[...this._sites.values()].map((id) => this._plan.getSite(id))
			.filter((site) => !this.holderOf(site) && (kind.needs ?? []).every((fact) => this.groundOf(site.id).facts.includes(fact)))
			.sort((a, b) => away(a) - away(b) || a.id - b.id)
			.slice(0, 3 - spots.length)
			.map((site) => this.nameOf(site.id))];
		return fit.length > 0 ? `: ${orList(fit)} would do` : ': no landmark shown fits it';
	}

	/** `Yard.south40`: the nearest point off place `word`, at `point` of the plan, {@link SPOT_STEP} paces at a time each of eight ways, that `kind` may take and no zone holds. */
	private spotBy(kind:LandKind, word:string, point:Vec):string | undefined {
		for (let paces = SPOT_STEP; paces <= SPOT_REACH; paces += SPOT_STEP) {
			for (const [east, south] of [[0, -1], [1, 0], [0, 1], [-1, 0], [1, -1], [1, 1], [-1, 1], [-1, -1]]) {
				const [dx, dy] = [east, south].map((k) => Math.round(k * paces * (east && south ? Math.SQRT1_2 : 1)));
				const at = [point[0] + dx, point[1] + dy];
				if (this._plan.at(at).zone === undefined && (kind.needs ?? []).every((fact) => this.groundAt(at).facts.includes(fact))) {
					return `${word}.${[dy && `${dy < 0 ? 'north' : 'south'}${Math.abs(dy)}`, dx && `${dx < 0 ? 'west' : 'east'}${Math.abs(dx)}`].filter(Boolean).join('_')}`;
				}
			}
		}
		return undefined;
	}

	/** The innermost zone that holds `site`. */
	private holderOf(site:LandSite):string | undefined {
		return this._plan.at(site.point).zone;
	}

	/** The name site `id` is shown by: the one it was given, else `Pin` and the next number, counting the `Pin` names only. */
	private nameOf(id:number):string {
		const given = this._names.get(id);
		if (given !== undefined) {
			return given;
		}
		let n = [...this._sites.keys()].filter((name) => PIN.test(name)).length + 1;
		// A number another took (a thing the world calls Pin3) is skipped.
		while (this.isTaken(`Pin${n}`)) {
			n += 1;
		}
		this.give(id, `Pin${n}`);
		return `Pin${n}`;
	}

	/**
	 * What a thing at `point`, of the world, repels: `repels`, each tag of them its lot's grid names at what the grid
	 * gives ({@link GridKind.repels}); a tag it does not repel it still does not.
	 */
	public repelsAt(point:Vec, repels?:{ readonly [tag:string]:Repel }):{ readonly [tag:string]:Repel } | undefined {
		const sample = this._plan.at(this.toPlan(point));
		const kind = sample.lot === undefined ? undefined : this._options.kinds?.[sample.kind];
		const grid = kind?.layout === 'grid' ? kind.repels : undefined;
		return grid && repels ? mapValues(repels, (repel, tag) => grid[tag] ?? repel) : repels;
	}

	/** The roads and rivers laid, as repelling goes ({@link Repel}): as wide as drawn, tagged `road` or `river`; nothing stands in one whose kind stops anyone (a river). */
	public getFootings():Footing[] {
		const axes = this._deps.axes();
		const across = this._options.lineWidth ?? 1;
		return !axes ? [] : this._plan.lines().filter((line) => line.on !== On.Border).map((line) => {
			const path = line.points.map((point) => this.toWorld(point));
			return { pose: { point: path[0]! }, rects: rectsOf(axes, { point: path[0]! }, areaShape(axes, across, across), path), tags: [line.on], ...!!LINE_KINDS[line.on]?.stops?.length && { repels: { [RESERVED_TAGS.landmark]: 0, [RESERVED_TAGS.character]: 0 } } };
		});
	}

	/** `needs` as the list of kinds says them: `flat land and the coast`. */
	private needText(needs:readonly string[]):string {
		return needs.map((fact) => this._options.factWords?.[fact] ?? `${fact} land`).join(' and ');
	}

	private groundOf(id:number):GroundFacts {
		return this.groundAt(this._plan.getSite(id).point);
	}

	/** What the host says of the ground at a point of the plan; flat and of no facts where it says nothing. */
	private groundAt(point:Vec):GroundFacts {
		return this._deps.host().getGroundFacts?.(this.toWorld(point)) ?? { height: 0, facts: [] };
	}

	/** A point of the world as the plan's `[x, y]`, `-y` north. */
	private toPlan(point:Vec):Vec {
		const axes = this._deps.axes();
		return axes ? toLattice(point, axes) : point.slice(0, 2);
	}

	/** {@link toPlan} undone, on the ground. */
	private toWorld(point:Vec):Vec {
		const axes = this._deps.axes();
		return axes ? fromLattice(point, axes) : point.slice(0, 2);
	}

	/** Has the host draw again where the plan differs from `was`: the zones, roads and rivers that changed. */
	private draw(was:Laid):Outcome {
		const plan = this._plan;
		const areas:LandArea[] = [];
		for (const name of new Set([...was.zones.keys(), ...plan.zones.map((zone) => zone.name)])) {
			const [before, now] = [was.zones.get(name), plan.getZone(name)];
			if (!before || !now || !isEqual(before, now)) {
				[before, now].forEach((zone) => zone && areas.push(plan.areaOf(zone)));
			}
		}
		const now = plan.lines();
		const [old, lines] = [was.lines, now].map((list) => new Set(list.map((line) => JSON.stringify(line))));
		for (const line of [...was.lines.filter((l) => !lines.has(JSON.stringify(l))), ...now.filter((l) => !old.has(JSON.stringify(l)))]) {
			areas.push({ min: [0, 1].map((k) => Math.min(...line.points.map((p) => p[k])) - LINE_REACH), max: [0, 1].map((k) => Math.max(...line.points.map((p) => p[k])) + LINE_REACH) });
		}
		const host = this._deps.host();
		if (areas.length === 0 || !host.land) {
			return { ok: true };
		}
		return host.land(spanOf(areas), plan, this._deps.isClear);
	}
}

/** `step`, a `zone`, a `road` or a `river`, laid out on `plan` with the sites and points it keeps. */
function lay(plan:LandPlan, { verb, args, sites = [], points = [] }:BuildStep):void {
	if (verb === 'zone') {
		const [parent, border] = [str(args.in), str(args.border)];
		plan.zone({ name: String(args.name), kind: String(args.kind), size: String(args.size), ...sites.length > 0 ? { at: sites } : {}, ...points.length > 0 ? { points } : {}, ...parent ? { in: parent } : {}, ...border ? { border } : {} });
	}
	else {
		const ends = { from: String(args.a), to: String(args.b) };
		plan.line(verb === On.River ? { on: On.River, ...ends, sites } : { on: On.Road, ...ends, points });
	}
}

function laidOf(plan:LandPlan):Laid {
	return { zones: new Map(plan.zones.map((zone) => [zone.name, zone])), lines: plan.lines() };
}

/** The reply to {@link LandSurvey.nameSites}' request: `count` names. */
function namesFormat(count:number):JsonSchemaResponseFormat {
	return {
		name: 'landmark_names',
		schema: { type: 'object', additionalProperties: false, required: ['names'], properties: { names: { type: 'array', items: { type: 'string' }, minItems: count, maxItems: count } } },
		strict: true,
	};
}

/** The smallest area holding all of `areas`. */
function spanOf(areas:readonly LandArea[]):LandArea {
	return { min: [0, 1].map((k) => Math.min(...areas.map((area) => area.min[k]))), max: [0, 1].map((k) => Math.max(...areas.map((area) => area.max[k]))) };
}

const str = (value:JsonValue | undefined):string | undefined => (typeof value === 'string' && value ? value : undefined);
