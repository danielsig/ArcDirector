import { Channel } from '../arc/Channel.js';
import type { VerbDef } from '../arc/stock-verbs.js';
import type { NamingText } from '../character/text-with-ids.js';
import type { JsonValue } from '../json.js';
import { basicPluralize } from '../perception/stringifiers.js';
import { groundAxes, type Axes } from '../world/axes.js';
import { unpair } from '../world/pairing.js';
import { Ground, type GroundNames } from '../world/points.js';
import { add, dot } from '../world/vec.js';
import type { Outcome, Vec } from '../world/world-types.js';
import type { BuildStep, Worldbuilding } from '../world/worldbuilding-types.js';
import type { GroundFacts, LandArea, LandKind, LandOptions, LandRoad, LandSite, LandZone } from './land-types.js';
import { LandPlan } from './LandPlan.js';

/** The verbs that lay out land: their steps are what the plan is rebuilt from. */
export const LAND_VERBS:readonly string[] = ['zone', 'road'];

/** How many landmarks a gamemaster is shown when nothing says. */
const SHOWN = 24;

/** What `border=` takes when nothing says. */
const BORDERS:readonly string[] = ['wall', 'fence'];

/** Paces round a road's line that the host may draw it over. */
const ROAD_REACH = 8;

/** The land plan's settings for a director (`withWorldbuilding`'s `land`), and how a gamemaster is told of it. */
export interface LandSurveyOptions extends LandOptions {
	/** What `border=` takes, as the host draws it. Default `wall` and `fence`. */
	borders?:readonly string[];
	/** How the list of kinds says the ground a fact of `needs` names, after "only on" (`coast`: `the coast`). Default: the fact and `land` (`flat land`). */
	factWords?:Readonly<Record<string, string>>;
	/** How many sites a gamemaster is shown as landmarks: the nearest, those no zone holds first. Default 24. */
	shown?:number;
}

/** What a {@link LandSurvey} reads of its world-building. */
export interface LandSurveyDeps {
	host:()=>Pick<Worldbuilding<unknown>, 'getGroundFacts' | 'land'>;
	axes:()=>Axes | undefined;
	/** The journal, oldest first. */
	steps:()=>readonly BuildStep[];
}

/** A plan's zones by name and its roads, as they stood. */
interface Laid {
	zones:ReadonlyMap<string, LandZone>;
	roads:readonly LandRoad[];
}

/** A land step done: what takes it back, and the zone it made. */
export interface LandLaid extends Outcome {
	undo?:()=>void;
	ids?:string[];
}

/**
 * The land plan as a gamemaster works it: its sites shown as named landmarks with the ground the host says they have,
 * `zone` and `road` checked against them and laid, and the host told where to draw again. The plan is rebuilt from the
 * journal's land steps; the landmarks' names are kept, as they were given (`Pin` and a number, from 1 up, the nearest
 * first as each is first shown), so a name in a conversation keeps its landmark. Landmarks and zones are places the
 * other world-building verbs put things by, as they do by a thing ({@link find}).
 */
export class LandSurvey implements GroundNames {
	private readonly _options:LandSurveyOptions;
	private readonly _deps:LandSurveyDeps;
	private _plan:LandPlan;
	private readonly _names = new Map<number, string>();
	private readonly _sites = new Map<string, number>();

	constructor(options:LandSurveyOptions, deps:LandSurveyDeps) {
		this._options = options;
		this._deps = deps;
		this._plan = new LandPlan(options);
	}

	public get plan():LandPlan {
		return this._plan;
	}

	/** `zone` and `road`, as a gamemaster reads them. */
	public verbDefs():Record<string, VerbDef & { channel:typeof Channel.None }> {
		return {
			zone: {
				args: { name: 'string', kind: 'string', at: 'string[]', size: 'string?', in: 'string?', border: 'string?' },
				help: `lays out land of a kind, grown from the landmark at= names (a list grows one zone across them); size ${orList(this._plan.sizes)}; in=a zone it is a district of, grown inside it; border=${orList(this._options.borders ?? BORDERS)} walls its edge, with gates where roads cross: zone(Oakham, kind=town, at=StoneFord, size=medium, border=wall); zone(Greenwood, kind=forest, at=[OakHollow, BirchGlade], size=large)`,
				channel: Channel.None,
			},
			road: {
				args: { a: 'string', b: 'string' },
				help: 'a road between two zones or landmarks; through a border it makes a gate: road(Oakham, Greenwood)',
				channel: Channel.None,
			},
		};
	}

	/**
	 * What a gamemaster reads of the land round `from` (a point of the world; none: the plan's middle), which it knows as
	 * `where` (`the Player`): the nearest landmarks, those no zone holds first, a line each with its ground and its
	 * neighbors among them, by rows from north to south; and the kinds it may lay out. `canSpawn`: it puts things down too.
	 */
	public lines(from:Vec | undefined, where:string, canSpawn:boolean):string[] {
		const kinds = Object.entries(this._options.kinds ?? {});
		const count = this._options.shown ?? SHOWN;
		const near = this._plan.nearestSites(from ? this.toPlan(from) : [0, 0], count * 2);
		const shown = new Set([...near.filter((site) => !this.holderOf(site)), ...near.filter((site) => this.holderOf(site))].slice(0, count));
		// Named nearest first, so the nearest have the shortest names.
		const sites = near.filter((site) => shown.has(site));
		sites.forEach((site) => this.nameOf(site.id));
		const ids = new Set(sites.map((site) => site.id));
		const line = (site:LandSite):string => {
			const holder = this.holderOf(site);
			const facts = [...this.groundOf(site.id).facts, ...holder ? [`in ${holder}`] : []];
			const next = Object.entries(site.neighbors).filter(([, id]) => ids.has(id)).map(([side, id]) => `${this.nameOf(id)} ${side}`);
			return `- ${this.nameOf(site.id)}${facts.length > 0 ? ` (${facts.join(', ')})` : ''}${next.length > 0 ? `: ${next.join(', ')}` : ''}`;
		};
		const row = (site:LandSite):number[] => [...unpair(site.id)].reverse();
		const rows = [...sites].sort((a, b) => row(a)[0] - row(b)[0] || row(a)[1] - row(b)[1]);
		return [
			`The land round ${where}: lay out ${kinds.slice(0, 3).map(([name]) => basicPluralize(name)).join(', ')} and the like with zone, and join them with road.${canSpawn ? ' spawn is for single things and small ground.' : ''}`,
			'Landmarks (named spots of the land, each with its ground and what lies next to it each way):',
			...rows.map(line),
			'Land kinds (the only words zone kind= takes):',
			...kinds.map(([name, kind]) => `- ${name}${[kind.help, kind.needs?.length ? `only on ${this.needText(kind.needs)}` : ''].filter(Boolean).join(', ').replace(/^(?=.)/, ': ')}`),
		];
	}

	/**
	 * Lays out `step` (`zone` or `road`) and has the host draw what changed. Live, its args are checked first, and the sites
	 * they come to are kept in it, so a replay asks nothing. Refused by the host, the plan is as it was.
	 */
	public apply(step:BuildStep, replay:boolean):LandLaid {
		const refused = replay ? undefined : step.verb === 'zone' ? this.readZone(step) : this.readRoad(step);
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
		return { ok: true, undo: () => this.rebuild(this._deps.steps().filter((other) => other !== step)), ...step.verb === 'zone' ? { ids: [String(step.args.name)] } : {} };
	}

	/** The plan laid out anew from the land steps of `steps`, but those it cannot lay, and drawn again where it changed. */
	public rebuild(steps:readonly BuildStep[]):void {
		const was = laidOf(this._plan);
		this._plan = new LandPlan(this._options);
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
	 * Where a named landmark or a zone lies, as a place to put things by: a landmark is a point; a zone is its middle and the
	 * ground round it each way its {@link LandPlan.coreOf} reaches. None for any other word.
	 */
	public find(name:string):Ground | undefined {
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
		this.rebuild([]);
		this._names.clear();
		this._sites.clear();
		Object.entries(names).forEach(([name, id]) => {
			this._names.set(id, name);
			this._sites.set(name, id);
		});
	}

	/** Why `zone` cannot be laid out as its args say, or nothing, with its size and the sites its `at` names kept in it. */
	private readZone(step:BuildStep):NamingText | undefined {
		const { args } = step;
		const name = String(args.name);
		const kinds = this._options.kinds ?? {};
		const kind = kinds[String(args.kind)];
		const sizes = this._plan.sizes;
		const borders = this._options.borders ?? BORDERS;
		const parent = str(args.in);
		const size = str(args.size) ?? sizes[Math.floor((sizes.length - 1) / 2)];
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
		if (parent !== undefined && (this._plan.isInside(parent, name) || !this._plan.getZone(parent))) {
			return parent === name ? 'a zone is no district of itself' : this._plan.getZone(parent) ? `${name} cannot be a district of its own district ${parent}` : `there is no zone ${parent}`;
		}
		const words = [args.at ?? []].flat().map(String).filter(Boolean);
		if (words.length === 0 && parent === undefined) {
			return `at= names the landmark it grows from${this.fitting(kind, words)}`;
		}
		const sites:number[] = [];
		for (const word of words) {
			const id = this._sites.get(word);
			if (id === undefined) {
				return this._plan.getZone(word) ? `${word} is a zone: in=${word} lays this out inside it` : `there is no landmark ${word}${this.fitting(kind, words)}`;
			}
			const missing = (kind.needs ?? []).filter((fact) => !this.groundOf(id).facts.includes(fact));
			if (missing.length > 0) {
				return `${String(args.kind)} goes only on ${this.needText(kind.needs!)}, and ${word} is not ${orList(missing)}${this.fitting(kind, words)}`;
			}
			const holder = this.holderOf(this._plan.getSite(id));
			if (holder !== undefined && holder !== parent && !this._plan.isInside(holder, name)) {
				return `${word} is ${holder}'s land${this.fitting(kind, words)}`;
			}
			sites.push(id);
		}
		args.size = size;
		step.sites = sites;
		return undefined;
	}

	/** Why `road` cannot run as its args say, or nothing, with the sites it runs through kept in it. */
	private readRoad(step:BuildStep):NamingText | undefined {
		const ends = [step.args.a, step.args.b].map(String);
		if (ends[0] === ends[1]) {
			return 'a road joins two places: name another';
		}
		const [from, to] = ends.map((word) => {
			const zone = this._plan.getZone(word);
			const site = this._sites.get(word);
			return zone ? this._plan.sitesOf(zone) : site === undefined ? undefined : [site];
		});
		const lost = ends.find((word, i) => ![from, to][i]);
		if (lost !== undefined || !from || !to) {
			return `there is no zone or landmark ${lost}`;
		}
		const way = this._plan.route(from, to, (point) => this.groundAt(point).height);
		if (way.length === 0) {
			return `no way from ${ends[0]} to ${ends[1]}`;
		}
		step.sites = way;
		return undefined;
	}

	/** `: Pin2, Pin5 or Pin9 would do`: the named landmarks nearest the first of `words` that names one, that `kind` may take and no zone holds. */
	private fitting(kind:LandKind, words:readonly string[]):string {
		const first = words.map((word) => this._sites.get(word)).find((id) => id !== undefined) ?? [...this._sites.values()][0];
		const near = first === undefined ? [0, 0] : this._plan.getSite(first).point;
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

	/** The name site `id` is shown by: the one it was given, else the next `Pin` number. */
	private nameOf(id:number):string {
		let name = this._names.get(id);
		if (name === undefined) {
			name = `Pin${this._names.size + 1}`;
			this._names.set(id, name);
			this._sites.set(name, id);
		}
		return name;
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
		if (!axes) {
			return point.slice(0, 2);
		}
		const [east, north] = groundAxes(axes);
		return [dot(point, east), -dot(point, north)];
	}

	/** {@link toPlan} undone, on the ground. */
	private toWorld([x, y]:Vec):Vec {
		const axes = this._deps.axes();
		if (!axes) {
			return [x, y];
		}
		const [east, north] = groundAxes(axes);
		return add(east.map((v) => v * x), north, -y);
	}

	/** Has the host draw again where the plan differs from `was`: the zones and roads that changed. */
	private draw(was:Laid):Outcome {
		const plan = this._plan;
		const areas:LandArea[] = [];
		for (const name of new Set([...was.zones.keys(), ...plan.zones.map((zone) => zone.name)])) {
			const [before, now] = [was.zones.get(name), plan.getZone(name)];
			if (!before || !now || JSON.stringify(before) !== JSON.stringify(now)) {
				[before, now].forEach((zone) => zone && areas.push(plan.areaOf(zone)));
			}
		}
		const [old, roads] = [was.roads, plan.roads].map((list) => new Set(list.map((road) => JSON.stringify(road))));
		for (const road of [...was.roads.filter((r) => !roads.has(JSON.stringify(r))), ...plan.roads.filter((r) => !old.has(JSON.stringify(r)))]) {
			areas.push({ min: [0, 1].map((k) => Math.min(...road.points.map((p) => p[k])) - ROAD_REACH), max: [0, 1].map((k) => Math.max(...road.points.map((p) => p[k])) + ROAD_REACH) });
		}
		const host = this._deps.host();
		if (areas.length === 0 || !host.land) {
			return { ok: true };
		}
		return host.land({ min: [0, 1].map((k) => Math.min(...areas.map((area) => area.min[k]))), max: [0, 1].map((k) => Math.max(...areas.map((area) => area.max[k]))) }, plan);
	}
}

/** `step`, a `zone` or a `road`, laid out on `plan` with the sites it keeps. */
function lay(plan:LandPlan, { verb, args, sites = [] }:BuildStep):void {
	if (verb === 'zone') {
		const [parent, border] = [str(args.in), str(args.border)];
		plan.zone({ name: String(args.name), kind: String(args.kind), size: String(args.size), ...sites.length > 0 ? { at: sites } : {}, ...parent ? { in: parent } : {}, ...border ? { border } : {} });
	}
	else {
		plan.road({ from: String(args.a), to: String(args.b), sites });
	}
}

function laidOf(plan:LandPlan):Laid {
	return { zones: new Map(plan.zones.map((zone) => [zone.name, zone])), roads: [...plan.roads] };
}

/** `a, b or c`. */
function orList(words:readonly string[]):string {
	return [words.slice(0, -1).join(', '), words.at(-1)].filter(Boolean).join(' or ');
}

const str = (value:JsonValue | undefined):string | undefined => (typeof value === 'string' && value ? value : undefined);
