/** What a mind knows about the world: host-authored articles, which `recall` searches beside memory. Leftover sight English is not a name. */

import { wordKey, wordsOf } from '../text.js';
import { DEFAULT_SIGHT, formatSight } from '../perception/sight.js';
import { Axes } from '../world/axes.js';
import { basicPluralize, crowdsOf } from '../perception/stringifiers.js';
import { Grouping, type SeenObject } from '../perception/perception-types.js';
import { nothingFoundThen } from './prompt.js';

export interface KnowledgeEntry {
	/** Capitalized name used in arcs (`Tree`, `ThingA`). */
	name:string;
	/** Leftover or spoken English (`trees`, `house`, `forest`). */
	aliases?:string[];
	text:string;
	/**
	 * A thing a character carries. When the article comes up for being said or heard, it also says whether this
	 * mind carries one, so talk ("take this FireMushroom") sits next to the truth.
	 */
	item?:boolean;
}

/** Leftover crowd type plus spoken names for being inside that crowd. */
export interface CrowdKnowledgeSpec {
	name:string;
	tag:string;
	inside:string[];
	unitName?:string;
}

export type KnowledgeSource<TEntity = unknown> =
	| readonly KnowledgeEntry[]
	| ((body:TEntity)=>readonly KnowledgeEntry[]);

/** Articles one `recall` returns, so they do not crowd out memories. */
export const KNOW_CAP = 2;
const INDEX_CAP = 48;
const MIN_TOKEN = 3;

type ItemLike = { id:string; tags?:readonly string[] };

/**
 * Whether one of `items` is what `entry` is about: its id equals the name or an alias, or a tag equals the name. A tag
 * is a kind many items share (`mushroom`), so it only matches an article named for that kind, never another item's
 * alias: a MoonMushroom tagged `mushroom` is not the FireMushroom whose alias is `mushroom`.
 */
export function isAboutItem(entry:KnowledgeEntry, items:readonly ItemLike[]):boolean {
	const name = wordKey(entry.name);
	const keys = new Set([name, ...(entry.aliases ?? []).map(wordKey)]);
	return items.some((item) => keys.has(wordKey(item.id)) || (item.tags ?? []).some((tag) => wordKey(tag) === name));
}

/** `- Name: article` for each article whose name or alias equals an item id or tag. Empty when nothing matches. */
export function receivedArticles(entries:readonly KnowledgeEntry[], items:readonly ItemLike[]):string {
	return entries
		.filter((entry) => entry.text.trim() !== '' && isAboutItem(entry, items))
		.map((entry) => `- ${entry.name.trim()}: ${entry.text.trim()}`)
		.join('\n');
}

/**
 * `Name: article` for every article whose name `text` mentions as a whole word, so a failure explains
 * itself (`Bridge is raised` brings the Bridge article). Names only: aliases are plain English and
 * would match ordinary words. Empty when nothing matches.
 */
export function articlesNamedIn(entries:readonly KnowledgeEntry[], text:string):string {
	const words = new Set(text.split(/[^A-Za-z0-9_]+/));
	return entries
		.filter((entry) => words.has(entry.name.trim()) && entry.text.trim() !== '')
		.map((entry) => `${entry.name.trim()}: ${entry.text.trim()}`)
		.join('\n');
}

/**
 * Articles whose name or alias `text` mentions as a whole word or phrase, most mentions first, at most `cap`.
 * How talk brings up the facts behind it: "10 gold or items of equal value" brings the article aliased `10 gold`.
 */
export function mentionedArticles(entries:readonly KnowledgeEntry[], text:string, cap:number):KnowledgeEntry[] {
	const said = ` ${wordsOf(text)} `;
	return entries
		.map((entry) => ({
			entry,
			hits: [entry.name, ...(entry.aliases ?? [])].filter((key) => wordsOf(key) !== '' && said.includes(` ${wordsOf(key)} `)).length,
		}))
		.filter((row) => row.hits > 0 && row.entry.text.trim() !== '')
		.sort((a, b) => b.hits - a.hits)
		.slice(0, Math.max(0, cap))
		.map((row) => row.entry);
}

export function knowledgePages<TEntity>(
	src:KnowledgeSource<TEntity> | undefined,
	body:TEntity | undefined,
):KnowledgeEntry[] {
	if (!src) {
		return [];
	}
	if (typeof src === 'function') {
		if (body === undefined) {
			return [];
		}
		return [...src(body)];
	}
	return [...src];
}

/**
 * What `recall` knows for `query`: the best `cap` articles by name, alias, or word, each `Name (aliases): text`. An
 * empty query lists the topics instead, and one that matches nothing says a plain word is not a name: a note, no
 * article. `[]` when there is nothing to know.
 */
export function knowledgeFor(entries:readonly KnowledgeEntry[], query:string, verbs:{ has(name:string):boolean }, cap = KNOW_CAP):string[] | string {
	const q = query.replace(/\s+/g, ' ').trim();
	if (!q || q === '*' || /^list$/i.test(q)) {
		const names = entries.map((e) => e.name.trim()).filter(Boolean);
		if (names.length === 0) {
			return [];
		}
		const more = names.length > INDEX_CAP ? '…' : '';
		return `Topics: ${names.slice(0, INDEX_CAP).join(', ')}${more}. Recall one for more.`;
	}
	if (entries.length === 0) {
		return [];
	}
	const tokens = tokenize(q);
	const hits = entries
		.map((entry) => ({ entry, score: scoreEntry(entry, q, tokens) }))
		.filter((row) => row.score > 0)
		.sort((a, b) => b.score - a.score || a.entry.name.localeCompare(b.entry.name))
		.slice(0, cap);
	if (hits.length === 0) {
		return `Nothing you know is called "${q}". A plain word is not a name: recall its Capitalized name if you know it, else ${nothingFoundThen(verbs)}.`;
	}
	return hits.map((row) => formatEntry(row.entry));
}

function formatEntry(entry:KnowledgeEntry):string {
	const aka = (entry.aliases ?? []).map((a) => a.trim()).filter(Boolean);
	const head = aka.length > 0 ? `${entry.name} (${aka.join(', ')})` : entry.name;
	return `${head}: ${entry.text.trim()}`;
}

function tokenize(query:string):string[] {
	return wordsOf(query).split(' ').filter((t) => t.length >= MIN_TOKEN);
}

function scoreEntry(entry:KnowledgeEntry, query:string, tokens:string[]):number {
	const ql = wordsOf(query);
	const name = wordsOf(entry.name);
	const aliases = (entry.aliases ?? []).map(wordsOf);
	const text = wordsOf(entry.text);
	let score = 0;
	if (name === ql) {
		score += 100;
	}
	if (aliases.includes(ql)) {
		score += 80;
	}
	if (name.includes(ql) || aliases.some((a) => a.includes(ql) || ql.includes(a))) {
		score += 25;
	}
	for (const token of tokens) {
		if (name === token || aliases.includes(token)) {
			score += 50;
		}
		else if (name.includes(token) || aliases.some((a) => a.includes(token))) {
			score += 20;
		}
		else if (text.includes(token)) {
			score += 4;
		}
	}
	return score;
}

const CARDINALS:[number, number][] = [
	[0, -6],
	[0, 6],
	[-6, 0],
	[6, 0],
];

/** Leftover crowd article from `formatSight` on a bunch around you. */
export function crowdKnowledge(spec:CrowdKnowledgeSpec):KnowledgeEntry {
	const name = spec.name.trim();
	const tag = spec.tag.trim();
	const inside = spec.inside.map((s) => s.trim()).filter(Boolean);
	const unitName = spec.unitName ?? DEFAULT_SIGHT.unitName;
	const objects = crowdAround(tag);
	const self = { id: 'You', point: [0, 0], facing: [0, -1] };
	const leftover = firstClause(formatSight({ self, objects }, { unitName, axes: Axes.Plane, nearWithin: 0, groupers: { [Grouping.Crowds]: crowdsOf({ '*': '{plural}' }) } }));
	const around = formatSight({ self, objects }, { unitName, axes: Axes.Plane, groups: [] }).trim();
	const y = inside[0] ?? leftover;
	const yRest = inside.slice(1);
	const yPhrase = yRest.length > 0 ? `${aPlace(y)} (${yRest.join(', ')})` : aPlace(y);
	const aliases = uniqueAliases(name, [basicPluralize(tag), leftover, ...inside]);
	return {
		name,
		aliases,
		text: [
			`Leftover sight for a bunch of ${name}: ${leftover}.`,
			`Sight leftover "${leftover}" is not a binding — watches use ${name} (${name}.nearby(), never ${leftover}.nearby()).`,
			`Being surrounded by a bunch of ${name} is being inside ${yPhrase}.`,
			`One is surrounded by ${name} when ${name} is in all directions, like leftover: ${around}`,
		].join(' '),
	};
}

function crowdAround(tag:string):SeenObject[] {
	return CARDINALS.map((point, i) => ({
		id: `${tag}_${i}`,
		point,
		tags: [tag],
		count: 2,
		label: tag,
		movable: true,
	}));
}

function firstClause(paragraph:string):string {
	const head = paragraph.split('.')[0]?.trim() ?? '';
	return head || paragraph.replace(/\.+$/g, '').trim();
}

function aPlace(name:string):string {
	if (/^(a|an|the)\b/i.test(name)) {
		return name;
	}
	return /^[aeiou]/i.test(name) ? `an ${name}` : `a ${name}`;
}

function uniqueAliases(name:string, words:string[]):string[] {
	const seen = new Set([wordKey(name)]);
	const out:string[] = [];
	for (const raw of words) {
		const w = raw.trim();
		if (!w) {
			continue;
		}
		const key = wordKey(w);
		if (seen.has(key)) {
			continue;
		}
		seen.add(key);
		out.push(w);
	}
	return out;
}
