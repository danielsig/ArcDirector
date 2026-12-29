import { Feature, type PromptPart } from '../director/Feature.js';
import type { ArcDirector } from '../director/ArcDirector.js';
import { defined } from '../utils/collections.js';
import type { Mind } from './mind.js';
import type { ToolSpec } from './mind-types.js';
import { NAMES_OVER_NUMBERS } from './prompt.js';

/** Default introduction placed ahead of a host-rendered SVG so a model judges shapes directly without reading raw coordinates aloud. */
const DEFAULT_INTRO = `Your own geometric view of what is in front of you, drawn for you alone: nobody sent it and nobody else sees it (SVG, exact: take every shape and proportion from it; each id names a part and class says what it is). ${NAMES_OVER_NUMBERS}`;

/** One rendered SVG perception returned by {@link SVGPerceptionOptions.render}. */
export interface SVGPerception {
	/** The SVG markup (`<svg ...>...</svg>`). */
	svg:string;
	/** Optional introduction placed ahead of `svg` for this thought, overriding {@link SVGPerceptionOptions.intro}. */
	intro?:string;
}

/** How {@link SVGPerceptionFeature} draws and places host-provided SVG perceptions (items, weapons, floorplans, diagrams, target overlays). */
export interface SVGPerceptionOptions {
	/** Renders the SVG view for `id` (the character, collective or gamemaster thinking), or undefined when nothing should be shown. */
	render:(id:string)=>SVGPerception | string | undefined | Promise<SVGPerception | string | undefined>;
	/** Default introduction placed ahead of the SVG; defaults to a concise geometric-reading hint. */
	intro?:string;
	/** Whether `id` receives the SVG directly in its prompt (`true` for all minds by default). */
	isInPrompt?:(id:string)=>boolean;
	/** Optional opt-in tool name (for example `'see_diagram'`); when set, minds whose kit names it can fetch the SVG on demand. */
	tool?:string;
	/** Description shown for the opt-in tool when `tool` is set. */
	toolDescription?:string;
}

/**
 * Host-rendered SVG perception (`withSVGPerception`): lets any text-only or multimodal mind perceive arbitrary 2D
 * vector geometry — crafted items, weapon silhouettes, floorplans, blueprints, or overlaid target vs. current shapes —
 * in the same high-salience prompt slot as {@link MapFeature} (`PromptPart.map`), without requiring a vision model.
 */
export class SVGPerceptionFeature<TEntity = unknown> extends Feature<TEntity> {
	/** Prompt text prepared for each mind's upcoming thought, by mind id. */
	private readonly _prompted = new Map<string, string>();

	constructor(private _options:SVGPerceptionOptions) {
		super();
	}

	/** Draws as `options` say from now on; a setting left out or handed as `undefined` keeps its value. */
	public configure(options:Partial<SVGPerceptionOptions>):this {
		this._options = { ...this._options, ...defined(options) };
		return this;
	}

	public override install():void {
		if (this._options.tool) {
			this.director.withTools((t) => t.add(this._options.tool!, this.tool));
		}
	}

	public override async prepare(mind:Mind<TEntity>):Promise<void> {
		const id = mind.thinkThread();
		if (this._options.isInPrompt && !this._options.isInPrompt(id)) {
			this._prompted.delete(mind.id);
			return;
		}
		const shown = await this.renderFor(id);
		if (shown) {
			const intro = (shown.intro ?? this._options.intro ?? DEFAULT_INTRO).trim();
			this._prompted.set(mind.id, intro ? `${intro}\n${shown.svg}` : shown.svg);
		}
		else {
			this._prompted.delete(mind.id);
		}
	}

	public override promptPart(mind:Mind<TEntity>):PromptPart | undefined {
		const map = this._prompted.get(mind.id);
		this._prompted.delete(mind.id);
		return map ? { map } : undefined;
	}

	/** Opt-in on-demand tool registered when {@link SVGPerceptionOptions.tool} is configured. */
	public get tool():ToolSpec<TEntity> {
		return {
			description: () => this._options.toolDescription ?? 'Inspect the current SVG geometric view of the object or layout in front of you.',
			parameters: () => ({ type: 'object', additionalProperties: false, properties: {} }),
			isOptIn: true,
			handler: async (body, args, mind) => {
				void body;
				void args;
				const shown = await this.renderFor(mind.thinkThread());
				if (!shown) {
					return { error: 'nothing to inspect' };
				}
				const intro = (shown.intro ?? this._options.intro ?? DEFAULT_INTRO).trim();
				// Plain text, so the model reads the SVG as drawn and not escaped inside a JSON string.
				return intro ? `${intro}\n${shown.svg}` : shown.svg;
			},
		};
	}

	private async renderFor(id:string):Promise<SVGPerception | undefined> {
		try {
			const raw = await this._options.render(id);
			if (typeof raw === 'string') {
				const svg = raw.trim();
				return svg ? { svg } : undefined;
			}
			if (raw && raw.svg.trim()) {
				return { ...raw, svg: raw.svg.trim() };
			}
		}
		catch {
			// A failing host render should never abort a mind's thought.
		}
		return undefined;
	}
}

declare module '../director/ArcDirector.js' {
	interface ArcDirector<TEntity> {
		/**
		 * {@link SVGPerceptionFeature}: injects host-rendered SVG geometry (weapons, crafted objects, floorplans,
		 * diagrams, target overlays) into minds' prompts (`PromptPart.map`) without needing a vision model.
		 */
		withSVGPerception(options:SVGPerceptionOptions):this;
		getSVGPerception():SVGPerceptionFeature<TEntity> | undefined;
	}
}

export function withSVGPerception<TEntity>(this:ArcDirector<TEntity>, options:SVGPerceptionOptions):ArcDirector<TEntity> {
	return this.configureFeature(SVGPerceptionFeature<TEntity>, () => new SVGPerceptionFeature<TEntity>(options), (feature) => feature.configure(options));
}
