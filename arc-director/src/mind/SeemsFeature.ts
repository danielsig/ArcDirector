import type { ArcRunner } from '../character/arc-runner.js';
import { evaluate, textOf } from '../expr/eval.js';
import { entityName, ExprError, ScoldReason, type Catalog, type EvalCtx, type ExprVal } from '../expr/expr-types.js';
import { fillTextHoles, needsFilling } from '../expr/holes.js';
import { internalsOf } from '../internals.js';
import { sightTier } from '../perception/sight.js';
import { SightFeature } from '../perception/SightFeature.js';
import { distance } from '../world/vec.js';
import type { ArcDirector } from '../director/ArcDirector.js';
import { AsyncWatchesFeature } from '../director/AsyncWatchesFeature.js';
import { Feature, type WatchKernels } from '../director/Feature.js';
import { sectionsOf, type PromptSections } from '../director/prompt-sections.js';
import type { Mind } from './mind.js';
import { defined, uniq } from '../utils/collections.js';

/** Most memories `seems` reads for each name in its question, from the asking mind's own memory. */
const RECALLED = 3;

/** What `seems` is asked, and by whom: what `withSeems`' sections read. */
export interface SeemsAsk<TEntity = unknown> {
	runner:ArcRunner<TEntity>;
	mind?:Mind<TEntity>;
	/** The question, its holes filled: `Cliff seems too high to climb`. */
	question:string;
	/** What it names, by id, with the asker's name for each. */
	named:readonly { id:string; name:string }[];
}

/** What `seems` reads before it answers: each default a switch, `true` unless set `false`, then the game's own. */
export interface SeemsOptions<TEntity = unknown> extends PromptSections<SeemsAsk<TEntity>> {
	/** What the host says each named thing is (`getDescription`, what `examine` reads). */
	examine?:boolean;
	/** How the asker sees each named thing now. */
	sight?:boolean;
	/** Up to three of the asker's own memories of each named thing; never another's, so what a mind does not know never reaches it. */
	recall?:boolean;
}

/**
 * `seems`: a watch function that asks the System One a yes-or-no question about what is happening now, in either form:
 * `seems(Cliff, "too high to climb")` (a subject and what it seems) and `seems("Bob can't climb Cliff")` (one
 * sentence). Anyone may write it, game devs, a gamemaster and every mind. It is an async watch: it reads its last answer
 * at once, false before the first, and asks again as `withAsyncWatches` lets it.
 */
export class SeemsFeature<TEntity = unknown> extends Feature<TEntity> {
	private _options:SeemsOptions<TEntity> = {};

	public configure(options:SeemsOptions<TEntity>):this {
		this._options = { ...this._options, ...defined(options) };
		return this;
	}

	public override install():void {
		this.director.configureFeature(AsyncWatchesFeature<TEntity>, () => new AsyncWatchesFeature<TEntity>());
	}

	public override watchKernels(runner:ArcRunner<TEntity>):WatchKernels {
		return { functions: { seems: (args, ctx) => this.seems(runner, args, ctx) } };
	}

	/** Its last answer to what `args` ask, as a bool; the question asked again once due. */
	private seems(runner:ArcRunner<TEntity>, args:ExprVal[], ctx:EvalCtx):ExprVal {
		const text = (value:ExprVal | undefined):string => {
			const raw = value === undefined ? '' : textOf(value);
			return needsFilling(raw) ? fillTextHoles(raw, (code) => textOf(evaluate(code, ctx.catalog).value)) : raw;
		};
		const question = (args.length >= 2 ? `${text(args[0])} seems ${text(args[1])}` : text(args[0])).trim();
		if (!question) {
			throw new ExprError('seems asks something: seems(Cliff, "too high to climb") or seems("Bob can\'t climb Cliff")', ScoldReason.Misuse);
		}
		const watches = this.director.getFeature(AsyncWatchesFeature<TEntity>)!;
		return { kind: 'bool', value: watches.answer(`${runner.id}\n${question}`, () => this.answer(this.askOf(runner, question, ctx.catalog))) === true };
	}

	/**
	 * Whether `question`, a yes-or-no question in its own words (`Has the Player been cruel to the crew?`), is so as
	 * `runner` sees it now: asked as `seems` asks, at once, reading the same sections. A story's judge.
	 */
	public async ask(runner:ArcRunner<TEntity>, question:string):Promise<boolean> {
		const catalog = this.director.catalogOf(runner);
		return this.answer(catalog ? this.askOf(runner, question, catalog) : { runner, mind: runner.mind, question, named: [] });
	}

	/** `question` as `runner` asks it, with what it names as `catalog` reads each capitalized word. */
	private askOf(runner:ArcRunner<TEntity>, question:string, catalog:Catalog):SeemsAsk<TEntity> {
		const named = new Map<string, string>();
		for (const word of question.match(/\b[A-Z][A-Za-z0-9]*\b/g) ?? []) {
			// Read as a watch reads the word: a name a listed thing answers to is the list of those.
			const value = evaluate(word, catalog).value;
			const entity = value?.kind === 'entity' ? value.value : value?.kind === 'list' && value.value.length === 1 && value.value[0].kind === 'entity' ? value.value[0].value : undefined;
			if (entity && !named.has(entity.id)) {
				named.set(entity.id, entityName(entity));
			}
		}
		return { runner, mind: runner.mind, question, named: [...named].map(([id, name]) => ({ id, name })) };
	}

	/** The System One's yes or no, from what the sections say; the asker's chat model where it has no System One. */
	private async answer(ask:SeemsAsk<TEntity>):Promise<boolean> {
		const { runner, question } = ask;
		const director = this.director;
		const own = internalsOf(director).systemOneOf(runner) ?? director.getModel(runner.mind?.setting('model'))?.name;
		if (!own) {
			return false;
		}
		const state = sectionsOf(await this.defaults(ask), this._options, ask).join('\n');
		const { name } = await director.models.pick(own, state, question, { yes: 'yes, it seems so', no: 'no, it does not seem so' }, runner.mind?.setting('model'));
		return name === 'yes';
	}

	/** The library's sections, each switched off `undefined`: what the host says each named thing is, how the asker sees it, what it remembers of it. */
	private async defaults({ runner, mind, named }:SeemsAsk<TEntity>):Promise<{ [key:string]:string | undefined }> {
		const { examine = true, sight = true, recall = true } = this._options;
		const world = this.director.world;
		const self = world?.find(runner.voice.id);
		const said = examine && world?.getDescription && self !== undefined
			? named.flatMap(({ id, name }) => {
				const text = world.getDescription!(self, (other) => mind?.nameOf(other) ?? other, id);
				return text ? [`${name}: ${text}`] : [];
			})
			: [];
		const body = runner.body;
		const look = sight && body !== undefined ? this.director.getFeature(SightFeature)?.seenBy(body) : undefined;
		const seen = look ? named.flatMap(({ id, name }) => {
			const o = look.objects.find((object) => object.id === id);
			return o ? [`${name}: seen ${sightTier(o.clarity) === 'clear' ? 'clearly' : sightTier(o.clarity) === 'dim' ? 'dimly' : 'vaguely'}, ${Math.round(distance(o.point, look.self.point))} paces away`] : [];
		}) : [];
		const memories = recall && mind ? (await Promise.all(named.map(({ id }) => mind.memory.recalledFor((name) => name(id), RECALLED)))).flat() : [];
		return {
			examine: said.length > 0 ? `What they are:\n${said.join('\n')}` : undefined,
			sight: seen.length > 0 ? `What you see:\n${seen.join('\n')}` : undefined,
			recall: memories.length > 0 ? `What you remember:\n${uniq(memories).join('\n')}` : undefined,
		};
	}
}

declare module '../director/ArcDirector.js' {
	interface ArcDirector<TEntity> {
		/** {@link SeemsFeature}, on every director: `withSeems({ recall: false, add: { weather: (ask) => weather.now } })`. */
		withSeems(options:SeemsOptions<TEntity>):this;
		getSeems():SeemsFeature<TEntity> | undefined;
	}
}
export function withSeems<TEntity>(this:ArcDirector<TEntity>, options:SeemsOptions<TEntity>):ArcDirector<TEntity> {
	return this.configureFeature(SeemsFeature<TEntity>, () => new SeemsFeature<TEntity>(), (feature) => feature.configure(options));
}
