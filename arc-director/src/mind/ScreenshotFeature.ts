import { Gamemaster } from '../character/Gamemaster.js';
import type { ArcDirector } from '../director/ArcDirector.js';
import { Feature } from '../director/Feature.js';
import { isRecord, type JsonSchema, type JsonValue } from '../json.js';
import { compact, defined, range } from '../utils/collections.js';
import { wayToward } from '../world/formation.js';
import { poseOf } from '../world/lookup.js';
import { centroid } from '../world/vec.js';
import type { Vec } from '../world/world-types.js';
import { Side, type BuildStep } from '../world/worldbuilding-types.js';
import { Bearing } from '../perception/perception-types.js';
import { WorldbuildingFeature } from '../world/WorldbuildingFeature.js';
import { idsOf } from './ids.js';
import type { Mind } from './mind.js';
import type { ToolSpec } from './mind-types.js';
import { ShownAnswer } from './ShownAnswer.js';

/** What a screenshot frames, in the host's units and axes. */
export interface ScreenshotView {
	/** The middle of what it frames. */
	center:Vec;
	/** How far what it frames reaches from `center`, along the axis it reaches farthest on: 0 for one thing. */
	reach:number;
	/** The way from `center` it looks from, a unit direction in the host's axes; none for the host's own way. */
	from?:Vec;
	/** What the model wrote for the host's own args (`ScreenshotOptions.args`), by name. */
	args:{ readonly [name:string]:JsonValue };
}

export interface ScreenshotOptions {
	/** Draws the world as `view` frames it: the picture as a data URL, or none where the world is not drawn. */
	shoot:(view:ScreenshotView)=>string | undefined | Promise<string | undefined>;
	/** Args of the host's own, by name, each its JSON schema; its `description` is told the model beside the tool's (say, `indoors` to leave roofs out). */
	args?:{ readonly [name:string]:JsonSchema };
}

/** What a mind asks a screenshot to frame, in its own words: a thing `at`, and a side or thing to look `from`. */
export interface ScreenshotAsk {
	at?:string;
	from?:string;
}

/** Each bearing told from the one looking, as the sides of whom it looks from that it sums. */
const RELATIVE:{ readonly [bearing:string]:readonly string[] } = {
	[Bearing.Ahead]: [Side.Front], [Bearing.AheadRight]: [Side.Front, Side.Right], [Bearing.Right]: [Side.Right], [Bearing.BehindRight]: [Side.Back, Side.Right],
	[Bearing.Behind]: [Side.Back], [Bearing.BehindLeft]: [Side.Back, Side.Left], [Bearing.Left]: [Side.Left], [Bearing.AheadLeft]: [Side.Front, Side.Left],
};

/** Where a mind's newest request began in the worldbuilding journal: the line it was asked, and the journal's length then. */
interface RequestMark {
	heard:string | undefined;
	from:number;
}

/**
 * Screenshots (`withScreenshot`): the `screenshot` tool, a picture of the world the host draws (`shoot`), for a model that
 * sees. It frames `at`, a thing by the mind's name for it; else all the mind's director built, moved or took away since
 * the mind was last asked something (the worldbuilding journal since); else whom it looks from (a gamemaster's
 * vantage); `from` a side or a thing, else the host's own way. The host may add args of its own (`args`), which
 * `shoot` is handed. It is opt-in (`ToolSpec.isOptIn`): a kit names it, or a judge's `tools`.
 */
export class ScreenshotFeature<TEntity = unknown> extends Feature<TEntity> {
	/** By mind id. */
	private readonly _requests = new Map<string, RequestMark>();

	constructor(private _options:ScreenshotOptions) {
		super();
	}

	/** Shoots as `options` say from now on; a setting they leave out or hand as `undefined` keeps its value. */
	public configure(options:Partial<ScreenshotOptions>):this {
		this._options = { ...this._options, ...defined(options) };
		return this;
	}

	public override install():void {
		this.director.withTools((t) => t.add('screenshot', this.tool));
	}

	/** Marks where a new request to `mind` begins in the journal: what it builds from now on is what that request made. */
	public override prepare(mind:Mind<TEntity>):Promise<void> {
		const heard = mind.memory.lastHeard();
		const mark = this._requests.get(mind.id);
		if (!mark || mark.heard !== heard) {
			this._requests.set(mind.id, { heard, from: this.journal().length });
		}
		return Promise.resolve();
	}

	public get tool():ToolSpec<TEntity> {
		return {
			description: () => [
				'A picture of the world from above, as it is now: what was built since you were last asked, else around you. at: a name to look at instead. from: a side (west, behind) or a name to look from.',
				...Object.entries(this._options.args ?? {}).flatMap(([name, schema]) => (typeof schema.description === 'string' ? [`${name}: ${schema.description}`] : [])),
			].join(' '),
			parameters: () => ({ type: 'object', additionalProperties: false, properties: { at: { type: 'string' }, from: { type: 'string' }, ...this._options.args } }),
			offered: (mind) => mind.thinksWith.vision,
			isOptIn: true,
			handler: async (body, args, mind) => {
				// A tool's args are read from JSON.
				const row = (isRecord(args) ? args : {}) as { readonly [arg:string]:JsonValue };
				const word = (name:string):string | undefined => (typeof row[name] === 'string' && row[name].trim() !== '' ? row[name].trim() : undefined);
				const view = this.view(mind, { at: word('at'), from: word('from') });
				const own = Object.fromEntries(Object.keys(this._options.args ?? {}).flatMap((name) => (row[name] === undefined ? [] : [[name, row[name]]])));
				const picture = view && await this._options.shoot({ ...view, args: own });
				return picture ? new ShownAnswer({ ok: true }, [
					{ type: 'text', text: 'Your own view of the world from above, for you alone. Names are not drawn; judge by shapes.' },
					{ type: 'image_url', image_url: { url: picture } },
				]) : { error: 'nothing to see' };
			},
		};
	}

	/**
	 * What a screenshot for `mind` frames, as `ask` says in its words: `at` (a thing), else what was built since it was
	 * last asked, else whom it looks from; and `from` which way (a side, or a thing). None where nothing stands; throws
	 * when `at` names nothing in the world, or `from` no side or thing.
	 */
	public view(mind:Mind<TEntity>, { at, from }:ScreenshotAsk = {}):Omit<ScreenshotView, 'args'> | undefined {
		const points = at === undefined ? this.builtFor(mind) : [this.thingAt(mind, at)];
		const framed = points.length > 0 ? points : compact([this.vantageOf(mind)]);
		if (framed.length === 0) {
			return undefined;
		}
		const axes = range(Math.min(...framed.map((point) => point.length)));
		const low = axes.map((axis) => Math.min(...framed.map((point) => point[axis]!)));
		const high = axes.map((axis) => Math.max(...framed.map((point) => point[axis]!)));
		const center = axes.map((axis) => (low[axis]! + high[axis]!) / 2);
		return { center, reach: Math.max(...axes.map((axis) => (high[axis]! - low[axis]!) / 2)), ...from === undefined ? {} : { from: this.wayFrom(mind, from, center) } };
	}

	/**
	 * The way from `center` toward `word`: a compass bearing or the host's own side, a bearing told from whom `mind`
	 * looks from (`ahead`, `behind_left`: its vantage's facing), or `mind`'s name for a thing.
	 */
	private wayFrom(mind:Mind<TEntity>, word:string, center:Vec):Vec {
		const { world } = this.director;
		const looker = this.lookerOf(mind);
		const words = RELATIVE[word.toLowerCase()] ?? [idsOf(mind.persona.names)(word) ?? word.toLowerCase()];
		const way = world && wayToward(world, words, center, looker === undefined ? undefined : poseOf(world, looker));
		if (!way) {
			throw new Error(`No side or thing called ${word}.`);
		}
		return way;
	}

	private thingAt(mind:Mind<TEntity>, name:string):Vec {
		const id = idsOf(mind.persona.names)(name);
		const point = id === undefined ? undefined : this.pointOf(id);
		if (!point) {
			throw new Error(`Nothing called ${name} is in the world.`);
		}
		return point;
	}

	/** Every point the steps built since `mind` was last asked touched: where they put things, the lines they ran, where what they moved stood and stands. */
	private builtFor(mind:Mind<TEntity>):Vec[] {
		const from = this._requests.get(mind.id)?.from;
		return from === undefined ? [] : this.journal().slice(from).flatMap((step) => this.pointsOf(step));
	}

	private pointsOf(step:BuildStep):Vec[] {
		const named = Object.values(step.args).flat().filter((value) => typeof value === 'string').map((id) => this.pointOf(id));
		return [...step.poses?.map((pose) => pose.point) ?? [], ...step.path ?? [], ...step.was ? [step.was.point] : [], ...compact(named)];
	}

	/** Whom `mind` looks from: a gamemaster's vantage, else its own body. */
	private lookerOf(mind:Mind<TEntity>):string | undefined {
		return mind.owner instanceof Gamemaster ? mind.owner.vantage : mind.thinkThread();
	}

	/** Where `mind` looks from: whom it looks from, else the middle of those it commands. */
	private vantageOf(mind:Mind<TEntity>):Vec | undefined {
		const id = this.lookerOf(mind);
		return (id === undefined ? undefined : this.pointOf(id)) ?? centroid(compact((mind.owner.characters ?? []).map((character) => this.pointOf(character.id))));
	}

	private pointOf(id:string):Vec | undefined {
		const { world } = this.director;
		return world && poseOf(world, id)?.point;
	}

	private journal():readonly BuildStep[] {
		return this.director.getFeature(WorldbuildingFeature)?.journal ?? [];
	}
}

declare module '../director/ArcDirector.js' {
	interface ArcDirector<TEntity> {
		/**
		 * {@link ScreenshotFeature}: the `screenshot` tool, the world as the host draws it (`shoot`), framing what a mind's
		 * director built for its newest request, or what it names. Opt-in: a kit names it, or a judge's `tools`.
		 */
		withScreenshot(options:ScreenshotOptions):this;
		getScreenshot():ScreenshotFeature<TEntity> | undefined;
	}
}
export function withScreenshot<TEntity>(this:ArcDirector<TEntity>, options:ScreenshotOptions):ArcDirector<TEntity> {
	return this.configureFeature(ScreenshotFeature<TEntity>, () => new ScreenshotFeature<TEntity>(options), (screenshot) => screenshot.configure(options));
}
