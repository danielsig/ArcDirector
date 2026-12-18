import { Feature, type PromptPart } from '../director/Feature.js';
import type { ArcDirector } from '../director/ArcDirector.js';
import { Gamemaster } from '../character/Gamemaster.js';
import { compact, defined, uniqBy } from '../utils/collections.js';
import { showNamingText } from '../character/text-with-ids.js';
import type { Mind } from './mind.js';
import { NAMES_OVER_NUMBERS } from './prompt.js';
import type { ToolSpec } from './mind-types.js';
import { ShownAnswer } from './ShownAnswer.js';
import { idsOf } from './ids.js';
import { isRecord, type JsonSchema, type JsonValue } from '../json.js';
import type { Axes } from '../world/axes.js';
import { axesOf, poseOf } from '../world/lookup.js';
import { toLattice } from '../world/axes.js';
import { centroid, distance } from '../world/vec.js';
import { RESERVED_TAGS, type Vec } from '../world/world-types.js';
import { clusterMarks, DEFAULT_FAR, DEFAULT_YOU_SYMBOL, distinctMarks, drawMapPicture, formatLegend, frameOf, isInView, mapView, MapForm, MapLabel, parseMapFloor, parseMapZoom, shareOf, type Landmark, type MapDrawing, type MapOptions, type MapView, type Mark } from './map.js';
import { colorClass, mapSVG, namedAreas, traceColors, type MapBox, type SVGThing } from './map-svg.js';
import { rectsOf } from '../world/placement.js';

/** A mind's own name on its map. */
const YOU = 'you';
/** The least radius a landmark is drawn with on an SVG map, in paces, so a thing of no size is still a circle. */
const LEAST_RADIUS = 0.5;
/**
 * What an SVG map is introduced by: told it is exact, a model takes its shapes and sizes from it; told it is its own, it
 * does not take it for something someone sent and talk about it.
 */
const SVG_ABOUT = 'Your own map, drawn for you alone: nobody sent it and nobody else sees it (SVG, exact: take every shape and size from it; 1 unit is 1 pace, x runs east and y south, so north is up; each id is the name of that thing; class says what it is; a path with no fill-rule is the line a thing runs along, as svg= takes one):';

/** Who a mind looks at the map as, and from where. */
export interface Viewpoint {
	id:string;
	point:Vec;
	axes:Axes;
}

/** A look at the map as SVG: its text, introduced, what each landmark with a text says, and the floor it shows ({@link MapView.floor}). */
export interface MapSVGLook {
	svg:string;
	about:{ [key:string]:string };
	floor?:number;
}

/** What a look at the map is of, besides its zoom: what the mind calls the thing at its middle, else itself, and the floor, else that one's. */
export interface MapAsk {
	at?:string;
	floor?:number;
}

/** A look at the map: the picture (none without a canvas), the names on it, what each landmark with a text says, and the floor it shows ({@link MapView.floor}). */
export interface MapLook {
	picture?:string;
	/** Some marks are drawn as one letter, which `legend` says the names at. */
	hasClusters:boolean;
	legend:string;
	about:{ [key:string]:string };
	floor?:number;
}

/**
 * A map of the land a mind looks at as it thinks: the `see_map` tool. The host says what is where (`withMap`), and each
 * mind gets it about itself in its own names: as SVG text by default, for any model, and the whole of it in a
 * gamemaster's prompt besides; or as a picture with a legend beside it, for a model that sees ({@link MapForm}).
 */
export class MapFeature<TEntity = unknown> extends Feature<TEntity> {
	/** The SVG map each mind that has it in its prompt is about to be shown, by mind id. */
	private readonly _prompted = new Map<string, string>();

	constructor(private _options:MapOptions = {}) {
		super();
	}

	/** Draw the map as `options` say from now on; a setting they leave out or hand as `undefined` keeps its value. */
	public configure(options:MapOptions):this {
		this._options = { ...this._options, ...defined(options) };
		return this;
	}

	/** The whole map as SVG, for a mind shown it in its prompt ({@link MapOptions.isInPrompt}). */
	public override async prepare(mind:Mind<TEntity>):Promise<void> {
		if (this.formOf(mind) !== MapForm.SVG || !(this._options.isInPrompt?.(mind.thinkThread()) ?? mind.owner instanceof Gamemaster)) {
			return;
		}
		const look = await this.svgLook(mind, 0).catch(() => undefined);
		if (look) {
			this._prompted.set(mind.id, look.svg);
		}
	}

	public override promptPart(mind:Mind<TEntity>):PromptPart {
		if (this.formOf(mind) === MapForm.Picture) {
			return { youSymbol: this.you };
		}
		const map = this._prompted.get(mind.id);
		this._prompted.delete(mind.id);
		return map ? { map } : {};
	}

	public override install():void {
		this.director.withTools((t) => t.add('see_map', this.tool));
	}

	/** The `see_map` tool, for a mind whose model sees: what `install` registers, and what a solo character is given. */
	public get tool():ToolSpec<TEntity> {
		const zoom:JsonSchema = { type: 'number', minimum: 0, maximum: 1 };
		const canLookAt = (mind:Mind<TEntity>):boolean => this.reach(mind) > 0;
		const isSVG = (mind:Mind<TEntity>):boolean => this.formOf(mind) === MapForm.SVG;
		const { floorOf } = this._options;
		const floorAbout = (mind:Mind<TEntity>):string => {
			const home = floorOf && this.viewpoint(mind);
			return !floorOf ? '' : ` floor: the number of a floor to look at instead of yours${home ? ` (${floorOf(home.point)})` : ''}.`;
		};
		return {
			description: (mind) => `Map of the land: every named person, place, and thing on it, and where. Look here before you ask where something is. Look here before you \`wander\`. Never ask where something is until this cannot find it. zoom 1 is close around you, 0 is far.${canLookAt(mind) ? ' at: a name to look at instead of around you.' : ''}${floorAbout(mind)}`,
			parameters: (mind) => ({ type: 'object', additionalProperties: false, properties: { zoom, ...canLookAt(mind) && { at: { type: 'string' } }, ...floorOf && { floor: { type: 'integer' } } } }),
			offered: (mind) => isSVG(mind) || mind.thinksWith.vision,
			handler: (body, args, mind) => {
				const at = isRecord(args) && typeof args.at === 'string' && args.at.trim() !== '' && canLookAt(mind) ? args.at.trim() : undefined;
				const ask = { at, floor: floorOf && parseMapFloor(args) };
				return isSVG(mind) ? this.answerSVG(mind, parseMapZoom(args), ask) : this.answer(mind, parseMapZoom(args), ask);
			},
		};
	}

	/**
	 * What `mind` sees of the map at `zoom`, about itself or centered on what it calls `at`, of the floor `ask` says or
	 * that one's ({@link MapOptions.floorOf}); undefined where it has none. Throws when `at` is nothing in the world, or
	 * not within reach.
	 */
	public async look(mind:Mind<TEntity>, zoom:number, ask:MapAsk = {}):Promise<MapLook | undefined> {
		const placed = await this.viewOf(mind, zoom, ask);
		if (!placed?.drawing) {
			return undefined;
		}
		const { home, view, drawing } = placed;
		const shown = drawing.landmarks.flatMap((mark) => {
			const point = mark.id === home.id ? undefined : this.pointOf(mark.id);
			return point && this.isOnFloor(view, point) ? { ...mark, ...shareOf(view, point, home.axes) } : [];
		}).filter(isInView).map((mark) => ({ ...mark, name: this.labelOf(mind, mark) }));
		const self = { name: YOU, symbol: this.you, ...shareOf(view, home.point, home.axes) };
		const all = distinctMarks([...this.isOnFloor(view, home.point) ? [self] : [], ...shown.map(({ name, symbol, x, y }) => ({ name, symbol, x, y }))]).filter(isInView);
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
			...view.floor !== undefined && { floor: view.floor },
		};
	}

	/**
	 * What `mind` sees of the map at `zoom` as SVG, about itself or centered on what it calls `at`, of one floor as
	 * {@link look}; undefined where it has none: the host's colors traced into areas, and a circle named as the mind calls
	 * it for each landmark the host draws and each thing the mind knows by name, and `you` where it looks from, wherever the world
	 * says each is. Throws as {@link look}.
	 */
	public async svgLook(mind:Mind<TEntity>, zoom:number, ask:MapAsk = {}):Promise<MapSVGLook | undefined> {
		const placed = await this.viewOf(mind, zoom, ask);
		if (!placed) {
			return undefined;
		}
		const { home, view, drawing } = placed;
		const [from, to] = [toLattice(view.from, home.axes), toLattice(view.to, home.axes)];
		const box = { x: from[0], y: from[1], width: to[0] - from[0], height: to[1] - from[1] };
		const traced = traceColors(drawing?.colors ?? [], box).map(({ color, loops }) => ({ kind: drawing?.kinds?.[color] ?? colorClass(color), loops }));
		const marks = uniqBy<Omit<Landmark, 'symbol'>, string>([...drawing?.landmarks ?? [], ...mind.persona.names.ids().map((id) => ({ id })), { id: home.id }], ({ id }) => id);
		const shown = marks.flatMap((mark):(SVGThing & { text?:Landmark['text']; spots:Vec[] })[] => {
			const point = this.pointOf(mark.id);
			const spot = point && toLattice(point, home.axes);
			if (!spot || spot[0] < box.x || spot[0] > box.x + box.width || spot[1] < box.y || spot[1] > box.y + box.height || !this.isOnFloor(view, point)) {
				return [];
			}
			const name = mark.id === home.id ? YOU : this.labelOf(mind, mark);
			const isCharacter = this.attached && !!this.director.character(mark.id);
			const parts = this.partsOf(mark.id, home.axes);
			// A thing of one box (a room, a house, a table) is drawn as a rectangle: a circle would reach past its sides.
			const rect = this.groundOf(mark, home.axes) ?? (!isCharacter && parts.length === 1 && parts[0]!.isBox ? parts[0]!.box : undefined);
			const middles = parts.map(({ box: { x, y, width, height } }) => [x + width / 2, y + height / 2]);
			const line = mark.line?.map((at) => toLattice(at, home.axes));
			return [{ name, kind: mark.kind ?? (isCharacter ? 'character' : undefined), point: spot, radius: Math.max(LEAST_RADIUS, this.sizeOf(mark.id)), ...rect && { box: rect }, ...line && { line }, ...line && mark.width && { width: mark.width }, text: mark.text, spots: [spot, ...middles, ...(mark.spots ?? []).map((at) => toLattice(at, home.axes))] }];
		});
		// A landmark lying in land of its own kind (a road, a river) is that land, drawn as a path of its name; a line's land is left out, the line drawn instead.
		const lined = new Set(shown.flatMap(({ name, line }) => (line ? [name] : [])));
		const areas = namedAreas(traced, shown.flatMap(({ name, kind, spots }) => (kind === undefined ? [] : [{ name, kind, spots }]))).filter(({ name }) => name === undefined || !lined.has(name));
		const lands = new Set(areas.map((area) => area.name));
		const things = shown.filter((thing) => !lands.has(thing.name));
		return {
			svg: `${SVG_ABOUT}\n${mapSVG(box, areas, things)}`,
			about: Object.fromEntries(things.flatMap(({ name, text }) => (text === undefined ? [] : [[name, showNamingText(text, (other) => mind.nameOf(other))]]))),
			...view.floor !== undefined && { floor: view.floor },
		};
	}

	/**
	 * Where `mind` looks from, the view at `zoom` about itself or what it calls `at` (with the corners the host drew, if it
	 * gives them) and of the floor asked, else of the floor at its middle, and the host's drawing; none where it has no
	 * viewpoint, or `at` is out of its reach. Throws when `at` is nothing the map shows, or out of reach.
	 */
	private async viewOf(mind:Mind<TEntity>, zoom:number, { at, floor }:MapAsk):Promise<{ home:Viewpoint; view:MapView; drawing?:MapDrawing } | undefined> {
		const home = this.viewpoint(mind);
		if (!home) {
			return undefined;
		}
		const target = at === undefined || at.toLowerCase() === YOU ? undefined : idsOf(mind.persona.names)(at);
		const center = target === undefined ? home.point : this.pointOf(target);
		const isInReach = center && (target === undefined || distance(center, home.point) <= this.reach(mind));
		const { floorOf } = this._options;
		const view = isInReach ? { ...mapView(center, home.axes, zoom, { near: this._options.near, far: this.far(mind) }), at: target, ...floorOf && { floor: floor ?? floorOf(center) } } : undefined;
		const drawing = view && await this._options.draw?.(mind.thinkThread(), view);
		if (target !== undefined && (!view || (this._options.draw && !drawing))) {
			throw new Error(`Your map shows no ${mind.persona.names.peek(target) ?? at}.`);
		}
		return view && { home, view: { ...view, from: drawing?.from ?? view.from, to: drawing?.to ?? view.to }, drawing };
	}

	/** Whether `point` is on the floor `view` shows: anywhere, where the world has one floor. */
	private isOnFloor(view:MapView, point:Vec):boolean {
		return view.floor === undefined || this._options.floorOf?.(point) === view.floor;
	}

	/** How `mind` is shown the map ({@link MapOptions.form}). */
	private formOf(mind:Mind<TEntity>):MapForm {
		const form = this._options.form ?? MapForm.SVG;
		return typeof form === 'function' ? form(mind.thinkThread()) : form;
	}

	/** Where `mind` looks from: its voice, else the middle of everyone it thinks for, or a gamemaster's vantage. */
	protected viewpoint(mind:Mind<TEntity>):Viewpoint | undefined {
		const id = mind.owner instanceof Gamemaster ? mind.owner.vantage : mind.thinkThread();
		const axes = axesOf(this.director.world);
		const point = id === undefined ? undefined : this.pointOf(id) ?? centroid(compact((mind.owner.characters ?? []).map((character) => this.pointOf(character.id))));
		return point && axes && id !== undefined ? { id, point, axes } : undefined;
	}

	private labelOf(mind:Mind<TEntity>, { id, label, kind }:Omit<Landmark, 'symbol'>):string {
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

	/** For each shape the world gives thing `id`: the rectangle it covers on the map, and whether it is a box. Empty when it gives none. */
	protected partsOf(id:string, axes:Axes):{ box:MapBox; isBox:boolean }[] {
		const world = this.attached ? this.director.world : undefined;
		const entity = world?.geometry && world.find(id);
		const pose = entity === undefined ? undefined : world!.geometry!.getPose(entity);
		const shapes = entity === undefined ? undefined : world!.geometry!.getShapes?.(entity);
		if (!pose || !shapes?.length) {
			return [];
		}
		return rectsOf(axes, pose, shapes).map(([west, south, east, north], i) => ({ box: { x: west, y: -north, width: east - west, height: north - south }, isBox: shapes[i]!.type === 'box' }));
	}

	/** The rectangle on the map between the two corners the host gives a landmark; undefined when it gives none. */
	private groundOf({ from, to }:Omit<Landmark, 'symbol'>, axes:Axes):MapBox | undefined {
		if (!from || !to) {
			return undefined;
		}
		const [[x1, y1], [x2, y2]] = [toLattice(from, axes), toLattice(to, axes)];
		return { x: Math.min(x1!, x2!), y: Math.min(y1!, y2!), width: Math.abs(x2! - x1!), height: Math.abs(y2! - y1!) };
	}

	/** How far the thing `id` reaches from its middle ({@link Pose.size}); 0 where the world does not say. */
	protected sizeOf(id:string):number {
		const world = this.attached ? this.director.world : undefined;
		return (world && poseOf(world, id)?.size) ?? 0;
	}

	/** How far from itself `mind` may center the map. */
	private reach(mind:Mind<TEntity>):number {
		return this._options.reach?.(mind.thinkThread()) ?? this.far(mind);
	}

	/** How far `mind`'s farthest map shows each way. */
	private far(mind:Mind<TEntity>):number {
		const { far = DEFAULT_FAR } = this._options;
		return typeof far === 'number' ? far : far(mind.thinkThread());
	}

	private get you():string {
		return this._options.you?.trim() || DEFAULT_YOU_SYMBOL;
	}

	/** `see_map`'s answer as SVG: the map shown as text beside it. */
	private async answerSVG(mind:Mind<TEntity>, zoom:number, ask:MapAsk):Promise<JsonValue | ShownAnswer> {
		let look;
		try {
			look = await this.svgLook(mind, zoom, ask);
		}
		catch (err) {
			return { ok: false, zoom, reason: err instanceof Error ? err.message : String(err) };
		}
		if (!look) {
			return { ok: false, zoom, reason: 'no map' };
		}
		return new ShownAnswer({ ok: true, zoom, ...look.floor !== undefined && { floor: look.floor }, ...Object.keys(look.about).length > 0 && { about: look.about } }, [{ type: 'text', text: look.svg }]);
	}

	private async answer(mind:Mind<TEntity>, zoom:number, ask:MapAsk):Promise<JsonValue | ShownAnswer> {
		let look;
		try {
			look = await this.look(mind, zoom, ask);
		}
		catch (err) {
			return { ok: false, zoom, reason: err instanceof Error ? err.message : String(err) };
		}
		if (!look) {
			return { ok: false, zoom, reason: 'no map' };
		}
		const { picture, hasClusters, legend, about, floor } = look;
		const answer = { ok: true, zoom, ...floor !== undefined && { floor }, legend, ...Object.keys(about).length > 0 && { about } };
		return picture ? new ShownAnswer(answer, [
			{ type: 'text', text: `Your own map, drawn for you alone. Its legend is drawn beside it${hasClusters ? '; a lowercase letter marks several things close together, listed in the tool result' : ''}. ${NAMES_OVER_NUMBERS}` },
			{ type: 'image_url', image_url: { url: picture } },
		]) : answer;
	}
}

declare module '../director/ArcDirector.js' {
	interface ArcDirector<TEntity> {
		/** {@link MapFeature}. */
		withMap(options:MapOptions):this;
		getMap():MapFeature<TEntity> | undefined;
	}
}
export function withMap<TEntity>(this:ArcDirector<TEntity>, options:MapOptions):ArcDirector<TEntity> {
	return this.configureFeature(MapFeature<TEntity>, () => new MapFeature<TEntity>(options), (map) => map.configure(options));
}
