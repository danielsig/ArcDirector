import { Channel } from '../arc/Channel.js';
import type { VerbDef } from '../arc/stock-verbs.js';
import type { NamingText } from '../character/text-with-ids.js';
import type { ModelChat } from '../director/ModelSlots.js';
import type { JsonSchemaResponseFormat } from '../inference/provider.js';
import { extractJson, isRecord, type JsonValue } from '../json.js';
import { basicPluralize } from '../perception/stringifiers.js';
import { fromLattice, toLattice, type Axes } from '../world/axes.js';
import { unpair } from '../world/pairing.js';
import { poseOf } from '../world/lookup.js';
import { areaGround, Ground, type GroundNames } from '../world/points.js';
import type { HostWorld, Outcome, Vec } from '../world/world-types.js';
import type { BuildStep, Worldbuilding } from '../world/worldbuilding-types.js';
import { Border, On, type GroundFacts, type LandArea, type LandKind, type LandLine, type LandOptions, type LandSite, type LandZone } from './land-types.js';
import { LandPlan } from './LandPlan.js';

/** The verbs that lay out land: their steps are what the plan is rebuilt from. */
export const LAND_VERBS:readonly string[] = ['zone', On.Road, On.River];

/** How many landmarks a gamemaster is shown when nothing says. */
const SHOWN = 24;

/** What `border=` takes when nothing says: `cliff` only where a kind has an `elevation`. */
const BORDERS:readonly string[] = ['wall', 'fence', Border.Cliff];

/** Paces round a road's or a river's line that the host may draw it over. */
const LINE_REACH = 8;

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
	 * What `border=` takes, as the host draws it. Default `wall`, `fence` and `cliff`. `cliff` is offered only where a
	 * kind has an `elevation`, and goes only round such a kind.
	 */
	borders?:readonly string[];
	/** How the list of kinds says the ground a fact of `needs` names, after "only on" (`coast`: `the coast`). Default: the fact and `land` (`flat land`). */
	factWords?:Readonly<Record<string, string>>;
	/** How many sites a gamemaster is shown as landmarks: the nearest, those no zone holds first. Default 24. */
	shown?:number;
	/**
	 * How the landmarks are named as they are first shown: `model`, two words each that fit their ground (`RiverBank`),
	 * asked of the gamemaster's model in one request, with `Pin` and a number for any it names badly; `pins`, `Pin` and a
	 * number only. Default `model`.
	 */
	naming?:'model' | 'pins';
}

/** What a {@link LandSurvey} reads of its world-building. */
export interface LandSurveyDeps {
	host:()=>Pick<Worldbuilding<unknown>, 'getGroundFacts' | 'land'>;
	axes:()=>Axes | undefined;
	/** The journal, oldest first. */
	steps:()=>readonly BuildStep[];
	/** Whether `name` is already something else's (a character, a thing, a kind), so no landmark takes it. */
	isTaken:(name:string)=>boolean;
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
 * holding any other place, and a road or a river runs to a landmark or the site nearest any other place. A grid zone's
 * lots are places too, each the rectangle it covers; one built on by hand ({@link setHandBuilt}) takes no fill.
 */
export class LandSurvey implements GroundNames {
	private readonly _options:LandSurveyOptions;
	private readonly _deps:LandSurveyDeps;
	private _plan:LandPlan;
	private readonly _names = new Map<number, string>();
	private readonly _sites = new Map<string, number>();
	private _handBuilt = new Set<string>();

	constructor(options:LandSurveyOptions, deps:LandSurveyDeps) {
		this._options = options;
		this._deps = deps;
		this._plan = new LandPlan(options);
	}

	public get plan():LandPlan {
		return this._plan;
	}

	/** `zone`, `road` and `river`, as a gamemaster reads them. */
	public verbDefs():Record<string, VerbDef & { channel:typeof Channel.None }> {
		return {
			zone: {
				args: { name: 'string', kind: 'string', at: 'string[]', size: 'string?', in: 'string?', border: 'string?' },
				help: `lays out land of a kind, grown from each at= place (a list grows one zone across them); size: ${this.sizeHelp()}; in=a zone it is a district of, grown inside it${this.borderHelp()}: zone(Oakham, kind=town, at=StoneFord, size=medium, border=wall); zone(Greenwood, kind=forest, at=[OakHollow, BirchGlade], size=large)`,
				channel: Channel.None,
			},
			road: {
				args: { a: 'string', b: 'string' },
				help: 'a road between two places; through a border it makes a gate, across a river a bridge: road(Oakham, Greenwood)',
				channel: Channel.None,
			},
			river: {
				args: { a: 'string', b: 'string', past: 'string?' },
				help: 'a river from a place down to another, never uphill; past=a place it runs through on the way: river(Greenwood, Lake, past=Oakham)',
				channel: Channel.None,
			},
		};
	}

	/**
	 * What a gamemaster reads of the land round `from` (a point of the world; none: the plan's middle), which it knows as
	 * `where` (`the Player`): the nearest landmarks, those no zone holds first, a line each with its ground (its height
	 * as `level 2` where it is not 0) and its neighbors among them, by rows from north to south; and the kinds it may lay
	 * out. `canSpawn`: it puts things down too.
	 */
	public lines(from:Vec | undefined, where:string, canSpawn:boolean):string[] {
		const kinds = Object.entries(this._options.kinds ?? {});
		const sites = this.shownFrom(from);
		// Named nearest first, so the nearest have the shortest names.
		sites.forEach((site) => this.nameOf(site.id));
		const row = (site:LandSite):number[] => [...unpair(site.id)].reverse();
		const rows = [...sites].sort((a, b) => row(a)[0] - row(b)[0] || row(a)[1] - row(b)[1]);
		const ids = new Set(sites.map((site) => site.id));
		return [
			`The land round ${where}: lay out ${kinds.slice(0, 3).map(([name]) => basicPluralize(name)).join(', ')} and the like with zone, join them with road, and run water with river.${canSpawn ? ' spawn is for single things and small ground.' : ''}`,
			'Landmarks (named spots of the land, each with its ground and what lies next to it each way):',
			...rows.map((site) => `- ${this.siteLine(site, ids, (id) => this.nameOf(id))}`),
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
		const changed = [...new Set([...was, ...this._handBuilt])].filter((name) => was.has(name) !== this._handBuilt.has(name)).flatMap((name) => this._plan.getLot(name) ?? []);
		const host = this._deps.host();
		return changed.length > 0 && host.land ? host.land(spanOf(changed), this._plan) : { ok: true };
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
	public toJSON():Record<string, number> {
		return Object.fromEntries(this._sites);
	}

	/** An empty plan, drawn so, and the landmarks named as a save says, before its steps are replayed. */
	public load(names:Readonly<Record<string, number>> = {}):void {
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
		const zones = [...new Set(this._plan.lots().map((lot) => lot.zone))].slice(0, LOT_ZONES);
		return zones.length === 0 ? [] : [
			`Lots (the plots of a grid zone, places like any other: in=${this._plan.lots()[0].name} puts a thing on one, and takes the place of its stock thing):`,
			...zones.map((zone) => `- ${zone}: ${this.lotsText(zone)}`),
		];
	}

	/**
	 * `OakhamLot1 to OakhamLot24, each with a stock House or Well but those built on or crossed by a road or a river
	 * (OakhamLot3)`: the lots of `zone`, each run of numbers once, none for no lots.
	 */
	private lotsText(zone:string):string | undefined {
		const lots = this._plan.lots().filter((lot) => lot.zone === zone);
		if (lots.length === 0) {
			return undefined;
		}
		const kind = this._options.kinds?.[this._plan.getZone(zone)!.kind];
		const fills = [...new Set(kind?.layout === 'grid' ? kind.fill : [])];
		const bare = lots.filter((lot) => lot.fill === undefined).map((lot) => lot.name);
		const numbers = lots.map((lot) => Number(lot.name.slice(`${zone}Lot`.length)));
		const runs = numbers.filter((n, i) => numbers[i - 1] !== n - 1).map((n) => {
			const end = numbers.findIndex((m, i) => m >= n && numbers[i + 1] !== m + 1);
			return numbers[end] === n ? `${zone}Lot${n}` : `${zone}Lot${n} to ${zone}Lot${numbers[end]}`;
		});
		const stock = fills.length === 0 ? '' : `, each with a stock ${orList(fills)}${bare.length > 0 ? ` but those built on or crossed by a road or a river (${bare.slice(0, LOTS_BUILT).join(', ')}${bare.length > LOTS_BUILT ? ', …' : ''})` : ''}`;
		return `${runs.join(', ')}${stock}`;
	}

	/** `RiverBank (flat, river, level 2, in Oakham): Ford north, Ridge east`: `site` by `name`, its ground, and those of `ids` beside it. */
	private siteLine(site:LandSite, ids:ReadonlySet<number>, name:(id:number)=>string):string {
		const holder = this.holderOf(site);
		const { facts: ground, height } = this.groundOf(site.id);
		const facts = [...ground, ...height !== 0 ? [`level ${height}`] : [], ...holder ? [`in ${holder}`] : []];
		const next = Object.entries(site.neighbors).filter(([, id]) => ids.has(id)).map(([side, id]) => `${name(id)} ${side}`);
		return `${name(site.id)}${facts.length > 0 ? ` (${facts.join(', ')})` : ''}${next.length > 0 ? `: ${next.join(', ')}` : ''}`;
	}

	/** What asks the model to name `fresh`, a line each by its number (`#1`), beside the others of `shown` by their names. */
	private namingAsk(fresh:readonly LandSite[], shown:readonly LandSite[]):string {
		const numbers = new Map(fresh.map((site, i) => [site.id, `#${i + 1}`]));
		const ids = new Set(shown.filter((site) => numbers.has(site.id) || this._names.has(site.id)).map((site) => site.id));
		const used = [...this._plan.zones.map((zone) => zone.name), ...shown.flatMap((site) => this._names.get(site.id) ?? [])];
		return [
			`Name these spots of a land for its map. Each name is two English words written as one, each word starting with a capital letter (RiverBank, DeepForest, SandyCoast), that fit the spot's ground and what lies next to it. Make every name easy to tell from the others, with no digits${used.length > 0 ? `, and use none of these names, which are taken: ${used.join(', ')}` : ''}.`,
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
			return `no border ${String(args.border)}: ${orList(borders)}`;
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
	 * Why a `road` or a `river` cannot run as its args say, or nothing, with the sites it runs through kept in it: from
	 * `a` to `b`, by `past` on the way when it names one. A river takes no step up.
	 */
	private readLine(step:BuildStep, world:HostWorld<unknown>):NamingText | undefined {
		const { verb, args } = step;
		const ends = [args.a, args.b].map(String);
		if (ends[0] === ends[1]) {
			return `a ${verb} joins two places: name another`;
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
		const rise = verb === On.River ? 0 : Infinity;
		let way:number[] = [];
		for (const stop of stops.slice(1)) {
			const leg = this._plan.route(way.length > 0 ? [way.at(-1)!] : stops[0]!, stop!, (point) => this.groundAt(point).height, rise);
			if (leg.length === 0) {
				return `no way ${rise === 0 ? 'downhill ' : ''}from ${ends[0]}${past === undefined ? '' : ` past ${past}`} to ${ends[1]}`;
			}
			way = [...way, ...leg.slice(way.length > 0 ? 1 : 0)];
		}
		step.sites = way;
		return undefined;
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

	/** `: Pin2, Pin5 or Pin9 would do`: the named landmarks nearest the first of `words` that names a place, that `kind` may take and no zone holds. */
	private fitting(kind:LandKind, words:readonly string[], world:HostWorld<unknown>):string {
		const first = words.map((word) => this.placeOf(word, world)).find((place) => place !== undefined);
		const landmark = [...this._sites.values()][0];
		const near = first?.point ?? (landmark === undefined ? [0, 0] : this._plan.getSite(landmark).point);
		const away = (site:LandSite):number => (site.point[0] - near[0]) ** 2 + (site.point[1] - near[1]) ** 2;
		const fit = [...this._sites.values()].map((id) => this._plan.getSite(id))
			.filter((site) => !this.holderOf(site) && (kind.needs ?? []).every((fact) => this.groundOf(site.id).facts.includes(fact)))
			.sort((a, b) => away(a) - away(b) || a.id - b.id)
			.slice(0, 3)
			.map((site) => this.nameOf(site.id));
		return fit.length > 0 ? `: ${orList(fit)} would do` : ': no landmark shown fits it';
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
			if (!before || !now || JSON.stringify(before) !== JSON.stringify(now)) {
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
		return host.land(spanOf(areas), plan);
	}
}

/** `step`, a `zone`, a `road` or a `river`, laid out on `plan` with the sites and points it keeps. */
function lay(plan:LandPlan, { verb, args, sites = [], points = [] }:BuildStep):void {
	if (verb === 'zone') {
		const [parent, border] = [str(args.in), str(args.border)];
		plan.zone({ name: String(args.name), kind: String(args.kind), size: String(args.size), ...sites.length > 0 ? { at: sites } : {}, ...points.length > 0 ? { points } : {}, ...parent ? { in: parent } : {}, ...border ? { border } : {} });
	}
	else {
		plan.line({ on: verb === On.River ? On.River : On.Road, from: String(args.a), to: String(args.b), sites });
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

/** `a, b or c`. */
function orList(words:readonly string[]):string {
	return [words.slice(0, -1).join(', '), words.at(-1)].filter(Boolean).join(' or ');
}

const str = (value:JsonValue | undefined):string | undefined => (typeof value === 'string' && value ? value : undefined);
