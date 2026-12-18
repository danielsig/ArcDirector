import { showNamingText } from '../character/text-with-ids.js';
import { Feature, type PromptPart } from '../director/Feature.js';
import type { ArcDirector } from '../director/ArcDirector.js';
import { bagOf } from '../expr/prev.js';
import { internalsOf } from '../internals.js';
import type { Mind } from './mind.js';
import { recallQuery } from './MindMemory.js';
import { articlesNamedIn, isAboutItem, knowledgeFor, knowledgePages, mentionedArticles, receivedArticles, type KnowledgeSource } from './knowledge.js';
import { nothingFoundThen } from './prompt.js';

/** Articles shown per thought for names said or heard. */
export const DEFAULT_MENTION_CAP = 2;
/** Thoughts before an article shown for a mention may be shown again. */
const MENTION_REPEAT = 5;
/** `recall`'s description where the world has articles, for a mind with `verbs`. */
function knowledgeRecall(verbs:{ has(name:string):boolean }):string {
	return `Search what you remember (what you were told, saw, or did) and what you know of the world (places, items, people, who sells or makes what, how things work). Query a name or keyword your goal needs (ItemA, PlaceA), or a plain word to learn its Capitalized name. Empty query lists the topics you know. It answers any question. If it finds nothing, ${nothingFoundThen(verbs)}.`;
}

/** What `withKnowledge` takes. */
export type KnowledgeOptions<TEntity = unknown> = {
	/** The articles, a list or one from a character's body. */
	pages:KnowledgeSource<TEntity>;
	/** Most articles shown per thought for names said or heard. Default {@link DEFAULT_MENTION_CAP}; 0 shows none. */
	mentions?:number;
};

/**
 * What minds know of the world (`withKnowledge({ pages })`): articles `recall` searches beside memory, and
 * brings up unasked when a name is said or heard, when the last verb failed on one, and for what just came into a
 * character's hands. Talk carries the outside facts a mind lacks, where its own reasoning would only feed its fixation.
 */
export class KnowledgeFeature<TEntity = unknown> extends Feature<TEntity> {
	private _mentions = DEFAULT_MENTION_CAP;
	/** Per mind: its thoughts so far, and the thought each article was last shown on for being mentioned. */
	private readonly _minds = new WeakMap<Mind<TEntity>, { thoughts:number; shownOn:Map<string, number> }>();

	private _pages:KnowledgeSource<TEntity>;

	constructor(options:KnowledgeOptions<TEntity>) {
		super();
		this._pages = options.pages;
		this.configure(options);
	}

	public configure({ pages, mentions = this._mentions }:KnowledgeOptions<TEntity>):this {
		this._pages = pages;
		this._mentions = mentions;
		return this;
	}

	public override promptPart(mind:Mind<TEntity>):PromptPart {
		const marks = this._minds.get(mind) ?? { thoughts: 0, shownOn: new Map<string, number>() };
		this._minds.set(mind, marks);
		marks.thoughts += 1;
		return { mentioned: this.mentioned(mind, marks), lastResultArticles: this.failureArticles(mind), section: this.received(mind), recallKnows: this.hasPages(mind) };
	}

	/** Whether the world `mind` looks from has articles: only then does `recall` promise what the world knows. */
	private hasPages(mind:Mind<TEntity>):boolean {
		return knowledgePages(this._pages, internalsOf(mind).worldBody()).length > 0;
	}

	/** `recall` searches what the world knows too, where the world `mind` looks from has articles. */
	public override recallDescription(mind:Mind<TEntity>):string | undefined {
		return this.hasPages(mind) ? knowledgeRecall(mind.owner.activeVerbs()) : undefined;
	}

	/** The articles `recall` finds beside memory: rows as memories are; a note (its topics, no such name) apart. */
	public override recalled(mind:Mind<TEntity>, args:unknown, body:TEntity):{ rows:readonly string[]; note?:string } | undefined {
		const know = knowledgeFor(knowledgePages(this._pages, body), recallQuery(args), mind.owner.activeVerbs());
		return typeof know === 'string' ? { rows: [], note: know } : { rows: know };
	}

	/**
	 * Articles for names said or heard lately. Item articles always say whether this mind carries one. The article text
	 * itself is not repeated within a few thoughts.
	 */
	private mentioned(mind:Mind<TEntity>, marks:{ thoughts:number; shownOn:Map<string, number> }):string {
		const talked = mind.memory.talkedOf().join('\n');
		const body = this._mentions > 0 && talked.trim() ? internalsOf(mind).worldBody() : undefined;
		if (body === undefined) {
			return '';
		}
		const me = mind.voice.catalog?.()?.me;
		const bag = me ? bagOf(me) : undefined;
		const lines:string[] = [];
		for (const entry of mentionedArticles(knowledgePages(this._pages, body), talked, Infinity)) {
			if (lines.length >= this._mentions) {
				break;
			}
			const name = entry.name.trim();
			const carried = entry.item && bag ? ` (${isAboutItem(entry, bag) ? 'you carry one' : 'you carry none'})` : '';
			if (marks.thoughts - (marks.shownOn.get(name) ?? -Infinity) > MENTION_REPEAT) {
				marks.shownOn.set(name, marks.thoughts);
				lines.push(`- ${name}${carried}: ${entry.text.trim()}`);
			}
			else if (carried) {
				lines.push(`- ${name}${carried}.`);
			}
		}
		return lines.join('\n');
	}

	/**
	 * Articles for what stopped the last verb. A small model looks up its goal, not its obstacle; this does the obstacle's
	 * lookup for it, when it is stuck on it and only then.
	 */
	private failureArticles(mind:Mind<TEntity>):string {
		const reason = mind.lastResult?.reason && mind.lastResult.status !== 'ok' ? showNamingText(mind.lastResult.reason, (id) => mind.nameOf(id)) : undefined;
		const body = reason ? internalsOf(mind).worldBody() : undefined;
		return reason && body !== undefined ? articlesNamedIn(knowledgePages(this._pages, body), reason) : '';
	}

	/** Articles for what came into the voice's hands since its last thought. */
	private received(mind:Mind<TEntity>):string {
		const voice = mind.voice;
		const me = voice.prevMe ? voice.catalog?.()?.me : undefined;
		if (!me || !voice.prevMe) {
			return '';
		}
		const pages = knowledgePages(this._pages, internalsOf(mind).worldBody());
		if (pages.length === 0) {
			return '';
		}
		const prev = new Set(bagOf(voice.prevMe).map((item) => item.id));
		const articles = receivedArticles(pages, bagOf(me).filter((item) => !prev.has(item.id)));
		return articles ? `What you know about what you just received:\n${articles}` : '';
	}
}

declare module '../director/ArcDirector.js' {
	interface ArcDirector<TEntity> {
		/** {@link KnowledgeFeature}: `withKnowledge({ pages, mentions: 1 })`. */
		withKnowledge(options:KnowledgeOptions<TEntity>):this;
		getKnowledge():KnowledgeFeature<TEntity> | undefined;
	}
}
export function withKnowledge<TEntity>(this:ArcDirector<TEntity>, options:KnowledgeOptions<TEntity>):ArcDirector<TEntity> {
	return this.configureFeature(KnowledgeFeature<TEntity>, () => new KnowledgeFeature<TEntity>(options), (knowledge) => knowledge.configure(options));
}
