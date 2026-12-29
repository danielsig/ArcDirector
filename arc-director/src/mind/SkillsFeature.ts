import { wordsOf } from '../text.js';
import { cosine } from '../memory/store.js';
import { basicPluralize } from '../perception/stringifiers.js';
import { Feature, type PromptPart } from '../director/Feature.js';
import type { ArcDirector } from '../director/ArcDirector.js';
import type { Mind } from './mind.js';
import { recallQuery } from './MindMemory.js';
import { showArc } from './prompt.js';
import { maxBy } from '../utils/collections.js';

/** How many skills a request shows whole, the most named first, so one that names two things gets both how-tos. */
const SHOWN = 2;

/** One how-to a mind is shown whole when what it was just asked names it: how to build a castle, raise an army, make a person. */
export interface Skill {
	/** What it makes or does, in a few words: the line it gets among the others that fit. */
	help:string;
	/** Words or phrases besides its name that bring it up (`fort`, `stronghold`); plurals come by themselves. */
	when?:readonly string[];
	/** How to do it, in a few short sentences. */
	text:string;
	/** One Arc that does it, written as Arc text; shown in the format the mind writes. Name things in it after no one real: a small model copies an example's names. */
	example?:string;
	/** Whether only its words bring it up, never its meaning: for one whose title is near any request (a quest). */
	isByWordsOnly?:boolean;
	/** The verbs a mind must have to be shown it (`spawn`). */
	needs?:readonly string[];
	/** Verbs that do what it teaches whole: a mind with any of them is not shown it (a town house by house, where `zone` lays one out). */
	replacedBy?:readonly string[];
}

/** How {@link SkillsFeature.withMeaning} picks by meaning. */
export interface MeaningOptions {
	/** How near (cosine) a line must be to a skill's title to bring it up. */
	cutoff:number;
}

/**
 * How-tos (`withSkills((s) => s.add('castle', { … }))`), kept apart from memory: a long how-to among short memories
 * would win every search by its many words. The newest line someone else said to it picks the skills it names most (by
 * name or a `when` word, as a whole word or phrase, plural too), up to two shown whole, each example in the mind's own
 * format, while that line is the newest; a line that names none shows none. The others it names are listed by name, and
 * `recall` finds any skill by name or `when` word.
 */
export class SkillsFeature<TEntity = unknown> extends Feature<TEntity> {
	private readonly _skills = new Map<string, Skill>();
	private _meaning:MeaningOptions | undefined;
	/** The director's kept vectors, another Map once another model embeds: what the two below are by. */
	private _by:ReadonlyMap<string, number[]> | undefined;
	/** Each skill's title (`name: help. when words`) embedded, made once a skill is added. */
	private _vectors:Promise<Map<string, number[]>> | undefined;
	/** The skill each line naming none by its words means, by the line, once embedded. */
	private readonly _meant = new Map<string, string | undefined>();

	/** `skill` as `name` (the same name replaces it). */
	public add(name:string, skill:Skill):this {
		this._skills.set(name, skill);
		this._vectors = undefined;
		this._meant.clear();
		return this;
	}

	/**
	 * Also picks a skill by meaning, where the newest line names none by its words ("somewhere safe to hide" brings the
	 * castle): that line and each skill's title (its name, help and `when` words) embedded by the director's embedding
	 * model, the nearest skill at `cutoff` or above. Without an embedding model, words alone. The cutoff is the model's.
	 */
	public withMeaning(options:MeaningOptions):this {
		this._meaning = options;
		this._meant.clear();
		return this;
	}

	public getSkills():ReadonlyMap<string, Skill> {
		return this._skills;
	}

	/** What the newest line means, where its words name no skill. */
	public override async prepare(mind:Mind<TEntity>):Promise<void> {
		const line = mind.memory.lastHeard();
		const by = this.director.models.vectors;
		if (this._by !== by) {
			this._by = by;
			this._vectors = undefined;
			this._meant.clear();
		}
		if (!this._meaning || line === undefined || this._meant.has(line) || this.named(mind, line).length > 0) {
			return;
		}
		try {
			const skills = [...this._skills].filter(([, skill]) => !skill.isByWordsOnly);
			this._vectors ??= this.director.models.embed(skills.map(([name, skill]) => `${name}: ${skill.help}. ${(skill.when ?? []).join(', ')}`))
				.then((titles) => new Map(skills.map(([name], i) => [name, titles[i]!])));
			const [vectors, [said]] = await Promise.all([this._vectors, this.director.models.embed([line])]);
			const best = maxBy([...vectors].map(([name, vector]) => ({ name, score: cosine(said!, vector) })), (row) => row.score);
			this._meant.set(line, best && best.score >= this._meaning.cutoff ? best.name : undefined);
		}
		catch {
			// No embedding model: words alone.
			this._vectors = undefined;
		}
	}

	public override promptPart(mind:Mind<TEntity>):PromptPart | undefined {
		// Only what it was asked last: a request that names no skill shows none, so a skill for an earlier request ("make a
		// house") is not followed for a later one ("fix the furniture").
		const line = mind.memory.lastHeard();
		const named = line === undefined ? [] : this.named(mind, line);
		const meant = line === undefined ? undefined : this._meant.get(line);
		const fit = named.length > 0 ? named : meant && this.canUse(mind, meant) ? [meant] : [];
		const [whole, rest] = [fit.slice(0, SHOWN), fit.slice(SHOWN)];
		const others = rest.length > 0 ? `\nOther skills that fit: ${rest.join(', ')}. recall one to read it.` : '';
		return whole.length > 0 ? { section: `${whole.map((name) => this.shown(mind, name)).join('\n')}${others}` } : undefined;
	}

	/** Whether `mind` has every verb skill `name` needs, and none it is replaced by. */
	private canUse(mind:Mind<TEntity>, name:string):boolean {
		const verbs = mind.owner.activeVerbs();
		const skill = this._skills.get(name);
		return (skill?.needs ?? []).every((verb) => verbs.has(verb)) && !(skill?.replacedBy ?? []).some((verb) => verbs.has(verb));
	}

	/** The skills `recall` finds: by name or `when` word in the query. */
	public override recalled(mind:Mind<TEntity>, args:unknown):{ rows:readonly string[] } | undefined {
		const rows = this.named(mind, recallQuery(args)).map((name) => this.shown(mind, name));
		return rows.length > 0 ? { rows } : undefined;
	}

	/** The skills `text` names that `mind` can use, most named first. */
	private named(mind:Mind<TEntity>, text:string):string[] {
		const said = ` ${wordsOf(text)} `;
		return [...this._skills]
			.filter(([name]) => this.canUse(mind, name))
			.map(([name, skill]) => ({ name, hits: [name, ...skill.when ?? []].map(wordsOf).filter((key) => key && [key, basicPluralize(key)].some((form) => said.includes(` ${form} `))).length }))
			.filter((row) => row.hits > 0)
			.sort((a, b) => b.hits - a.hits)
			.map((row) => row.name);
	}

	/** Skill `name` as the prompt shows it. */
	private shown(mind:Mind<TEntity>, name:string):string {
		const skill = this._skills.get(name)!;
		const example = skill.example ? `\nFor example:\n${showArc(skill.example, mind.owner.activeVerbs(), mind.arcFormat)}` : '';
		return `Skill, ${name} (${skill.help}): ${skill.text}${example}`;
	}
}

declare module '../director/ArcDirector.js' {
	interface ArcDirector<TEntity> {
		/** {@link SkillsFeature}: `withSkills((s) => s.add('castle', { help, when, text, example }))`. */
		withSkills(build:(skills:SkillsFeature<TEntity>)=>SkillsFeature<TEntity>):this;
		getSkills():SkillsFeature<TEntity> | undefined;
	}
}
export function withSkills<TEntity>(this:ArcDirector<TEntity>, build:(skills:SkillsFeature<TEntity>)=>SkillsFeature<TEntity>):ArcDirector<TEntity> {
	return this.configureFeature(SkillsFeature<TEntity>, () => new SkillsFeature<TEntity>(), build);
}
