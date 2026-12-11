import { Feature, type PromptPart } from '../director/Feature.js';
import type { ArcDirector } from '../director/ArcDirector.js';
import { Gamemaster } from '../character/Gamemaster.js';
import { compact, defined } from '../utils/collections.js';
import { showNamingText } from '../character/text-with-ids.js';
import type { Mind } from './mind.js';
import type { ToolSpec } from './mind-types.js';
import { ShownAnswer } from './ShownAnswer.js';
import { idsOf } from './ids.js';
import { isRecord, type JsonSchema, type JsonValue } from '../json.js';
import type { Axes } from '../world/axes.js';
import { axesOf, poseOf } from '../world/lookup.js';
import { centroid, distance } from '../world/vec.js';
import { RESERVED_TAGS, type Vec } from '../world/world-types.js';
import { clusterMarks, DEFAULT_FAR, DEFAULT_YOU_SYMBOL, distinctMarks, drawMapPicture, formatLegend, frameOf, isInView, mapView, MapLabel, parseMapZoom, shareOf, type Landmark, type MapOptions, type Mark } from './map.js';

/** A mind's own name on its map. */
const YOU = 'you';

/** Who a mind looks at the map as, and from where. */
export interface Viewpoint {
	id:string;
	point:Vec;
	axes:Axes;
}

/** A look at the map: the picture (none without a canvas), the names on it, and what each landmark with a text says. */
export interface MapLook {
	picture?:string;
	/** Some marks are drawn as one letter, which `legend` says the names at. */
	hasClusters:boolean;
	legend:string;
	about:{ [key:string]:string };
}

/**
 * A map of the land a mind looks at as it thinks: the `see_map` tool, for minds whose model sees images. The host says
 * what is where (`withMap`), and each mind gets it drawn about itself, with a legend of its own names beside it.
 */
export class MapFeature<TCtx = unknown> extends Feature<TCtx> {
	constructor(private _options:MapOptions) {
		super();
	}

	/** Draw the map as `options` say from now on; a setting they leave out or hand as `undefined` keeps its value. */
	public configure(options:MapOptions):this {
		this._options = { ...this._options, ...defined(options) };
		return this;
	}

	public override promptPart():PromptPart {
		return { youSymbol: this.you };
	}

	public override install():void {
		this.director.withTools((t) => t.add('see_map', this.tool));
	}

	/** The `see_map` tool, for a mind whose model sees: what `install` registers, and what a solo character is given. */
	public get tool():ToolSpec<TCtx> {
		const zoom:JsonSchema = { type: 'number', minimum: 0, maximum: 1 };
		const canLookAt = (mind:Mind<TCtx>):boolean => this.reach(mind) > 0;
		return {
			description: (mind) => `Map of the land: every named person, place, and thing on it, and where. Look here before you ask where something is. Look here before you wander. Never ask where something is until this cannot find it. zoom 1 is close around you, 0 is far.${canLookAt(mind) ? ' at: a name to look at instead of around you.' : ''}`,
			parameters: (mind) => ({ type: 'object', additionalProperties: false, properties: { zoom, ...canLookAt(mind) && { at: { type: 'string' } } } }),
			offered: (mind) => mind.thinksWith.vision,
			handler: (ctx, args, mind) => this.answer(mind, parseMapZoom(args), isRecord(args) && typeof args.at === 'string' && args.at.trim() !== '' && canLookAt(mind) ? args.at.trim() : undefined),
		};
	}

	/**
	 * What `mind` sees of the map at `zoom`, about itself or centered on what it calls `at`; undefined where it has none.
	 * Throws when `at` is nothing in the world, or not within reach.
	 */
	public async look(mind:Mind<TCtx>, zoom:number, at?:string):Promise<MapLook | undefined> {
		const home = this.viewpoint(mind);
		if (!home) {
			return undefined;
		}
		const target = at === undefined || at.toLowerCase() === YOU ? undefined : idsOf(mind.persona.names)(at);
		const center = target === undefined ? home.point : this.pointOf(target);
		const isInReach = center && (target === undefined || distance(center, home.point) <= this.reach(mind));
		const view = isInReach ? { ...mapView(center, home.axes, zoom, this._options), at: target } : undefined;
		const drawing = view && await this._options.draw(mind.thinkThread(), view);
		if (target !== undefined && !drawing) {
			throw new Error(`Your map shows no ${mind.persona.names.peek(target) ?? at}.`);
		}
		if (!view || !drawing) {
			return undefined;
		}
		const shown = drawing.landmarks.flatMap((mark) => {
			const point = mark.id === home.id ? undefined : this.pointOf(mark.id);
			return point ? { ...mark, ...shareOf(view, point, home.axes) } : [];
		}).filter(isInView).map((mark) => ({ ...mark, name: this.labelOf(mind, mark) }));
		const self = { name: YOU, symbol: this.you, ...shareOf(view, home.point, home.axes) };
		const all = distinctMarks([self, ...shown.map(({ name, symbol, x, y }) => ({ name, symbol, x, y }))]).filter(isInView);
		const frame = frameOf(drawing.colors, all);
		const marks = all.map((mark) => ({ ...mark, x: (mark.x - frame.x) / frame.size, y: (mark.y - frame.y) / frame.size }));
		const groups = [...marks.filter(({ name }) => name === self.name).map((mark) => [mark]), ...clusterMarks(marks.filter(({ name }) => name !== self.name), this._options.cluster)];
		const [lone, clusters] = [groups.flatMap((group) => (group.length === 1 ? group : [])), groups.filter((group) => group.length > 1)];
		const picture = await drawMapPicture(frame, drawing.colors, lone, clusters, this._options);
		const namesOf = (list:readonly Mark[]):string[] => list.map(({ name }) => name);
		return {
			picture,
			hasClusters: clusters.length > 0,
			legend: picture ? formatLegend(namesOf(lone), clusters.map(namesOf)) : formatLegend(namesOf(marks)),
			about: Object.fromEntries(shown.flatMap(({ name, text }) => (text === undefined ? [] : [[name, showNamingText(text, (other) => mind.nameOf(other))]]))),
		};
	}

	/** Where `mind` looks from: its voice, else the middle of everyone it thinks for, or a gamemaster's vantage. */
	protected viewpoint(mind:Mind<TCtx>):Viewpoint | undefined {
		const id = mind.owner instanceof Gamemaster ? mind.owner.vantage : mind.thinkThread();
		const axes = axesOf(this.director.world);
		const point = id === undefined ? undefined : this.pointOf(id) ?? centroid(compact((mind.owner.characters ?? []).map((character) => this.pointOf(character.id))));
		return point && axes && id !== undefined ? { id, point, axes } : undefined;
	}

	private labelOf(mind:Mind<TCtx>, { id, label, kind }:Landmark):string {
		const { names } = mind.persona;
		const character = this.attached ? this.director.character(id) : undefined;
		switch (label) {
			case MapLabel.ID:
				return id;
			case MapLabel.Kind:
				return names.vague(id, kind ?? (character ? 'Figure' : 'Something'), !!character);
			default:
				return names.peek(id) === undefined ? mind.seen({ id, tags: character && [...character.tags, RESERVED_TAGS.character] }, false) : mind.nameOf(id);
		}
	}

	protected pointOf(id:string):Vec | undefined {
		const { world } = this.director;
		return world && poseOf(world, id)?.point;
	}

	/** How far from itself `mind` may center the map. */
	private reach(mind:Mind<TCtx>):number {
		return this._options.reach?.(mind.thinkThread()) ?? this._options.far ?? DEFAULT_FAR;
	}

	private get you():string {
		return this._options.you?.trim() || DEFAULT_YOU_SYMBOL;
	}

	private async answer(mind:Mind<TCtx>, zoom:number, at?:string):Promise<JsonValue | ShownAnswer> {
		let look;
		try {
			look = await this.look(mind, zoom, at);
		}
		catch (err) {
			return { ok: false, zoom, reason: err instanceof Error ? err.message : String(err) };
		}
		if (!look) {
			return { ok: false, zoom, reason: 'no map' };
		}
		const { picture, hasClusters, legend, about } = look;
		const answer = { ok: true, zoom, legend, ...Object.keys(about).length > 0 && { about } };
		return picture ? new ShownAnswer(answer, [
			{ type: 'text', text: `The map. Its legend is drawn beside it; ${hasClusters ? 'a lowercase letter marks several things close together, listed in the tool result. Names' : 'names'} only, no coordinates.` },
			{ type: 'image_url', image_url: { url: picture } },
		]) : answer;
	}
}

declare module '../director/ArcDirector.js' {
	interface ArcDirector<TCtx, TEntity> {
		/** {@link MapFeature}. */
		withMap(options:MapOptions):this;
		getMap():MapFeature<TCtx> | undefined;
	}
}
export function withMap<TCtx>(this:ArcDirector<TCtx>, options:MapOptions):ArcDirector<TCtx> {
	return this.configureFeature(MapFeature<TCtx>, () => new MapFeature<TCtx>(options), (map) => map.configure(options));
}
