import { isArc, isOrder, mapArgs, verbsInside, type Arc, type Step } from '../arc/arc-types.js';
import { mapValues, pickBy } from '../utils/collections.js';
import type { VerbRegistry } from '../arc/stock-verbs.js';
import { lex } from '../expr/lex.js';
import { lawGroup } from '../arc/laws.js';
import type { NameBook } from '../character/NameBook.js';
import { readIDList } from '../arc/id-list.js';

/**
 * Arcs, laws, watches and sight focus are stored in ids. A mind's model reads and writes its own names for characters,
 * so each mind turns its model's replies into ids and its prompts back into names, through the names its owner gave
 * ({@link NameBook}). These are code, read by their grammar; prose that names anyone is `TextWithIDs` (`character/text-with-ids.ts`).
 */

/** One word rewritten: a name to its id, or an id to a name. Any other word comes back unchanged. */
export type WordMap = (word:string)=>string;

/**
 * The ids behind the names `book` gave, in words its mind wrote ({@link NameBook.read}); behind its vague labels too,
 * unless `vague` is off (what a mind knows, not what it acts on).
 */
export function idsOf(book:NameBook, vague = true):WordMap {
	return (word) => (vague ? book.read(word) : book.resolve(word, false));
}

/**
 * `book`'s names for ids, as code shows them to its mind ({@link NameBook.inCode}); without vague labels unless `vague`
 * is on. An id it never named stays as it is.
 */
export function namesOf(book:NameBook, vague = true):WordMap {
	return (word) => (vague ? book.inCode(word) : book.peek(word, false) ?? word);
}

const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
/** A number, written in an expression as it is: a `def`'s param given 5 reads `me.hp > 5`. */
const NUMBER = /^-?\d+(\.\d+)?$/;

/**
 * `expr` with each identifier `map` knows rewritten, and each string literal `strings` knows (by default, as `map`
 * does; `(text) => text` leaves them as they are). Member names (`me.hp`) stay. A word that is no identifier is
 * written as a string literal, but a number in a name's place stays a number and a list of IDs (`[Guard1, Guard2]`)
 * stays a list. Text that does not lex is left alone.
 */
export function mapExpr(expr:string, map:WordMap, strings:WordMap = map):string {
	let toks;
	try {
		toks = lex(expr);
	}
	catch {
		return expr;
	}
	let out = '';
	let at = 0;
	toks.forEach((tok, n) => {
		const member = toks[n - 1]?.kind === 'dot' || toks[n - 1]?.kind === 'qdot';
		const word = tok.kind === 'str' ? strings(tok.raw) : tok.kind === 'ident' && !member ? map(tok.raw) : tok.raw;
		if (word === tok.raw) {
			return;
		}
		const quote = tok.kind === 'str' ? expr[tok.i] : '"';
		const written = tok.kind === 'ident' && (IDENT.test(word) || NUMBER.test(word) || readIDList(word))
			? word
			: quote + word.replaceAll('\\', '\\\\').replaceAll(quote, `\\${quote}`) + quote;
		out += expr.slice(at, tok.i) + written;
		at = tok.end ?? tok.i + tok.raw.length;
	});
	return out + expr.slice(at);
}

/** `arc` with every character it names rewritten by `map`, read by each verb's arg kinds. Prose is never touched. */
export function mapArc(arc:Arc, verbs:VerbRegistry, map:WordMap):Arc {
	return mapArgs(arc, verbs, (text, kind) => mapArg(kind, text, map));
}

/** The arg kinds a block an item or a control runs names someone in. */
export const NAMING_KINDS:readonly string[] = ['id', 'expr', 'watch'];

/**
 * `arc`, a block run for something in the world (an item's effect, a control's block), with the words it reads as whom
 * they stand for: each of `everywhere` wherever it names someone, each of `inIDs` (`me`, the item) where an `id` arg names
 * it, as an expression reads those by itself, but inside an order, whose `me` is the one who takes it. Strings and prose
 * are never touched.
 */
export function bindWords(arc:Arc, verbs:VerbRegistry, everywhere:ReadonlyMap<string, string>, inIDs:ReadonlyMap<string, string>):Arc {
	const word = (kind:string):WordMap => (w) => everywhere.get(w) ?? (kind === 'id' ? inIDs.get(w) : undefined) ?? w;
	const bound = (text:string, kind:string):string => (NAMING_KINDS.includes(kind) ? mapExpr(text, word(kind), (literal) => literal) : text);
	return arc.map((step) => {
		const [own] = mapArgs([{ ...step, args: pickBy(step.args, (value) => !isArc(value)) as Step['args'] }], verbs, bound);
		const inner = mapValues(pickBy(step.args, isArc) as { [key:string]:Arc }, (value, key) => bindWords(value, verbsInside(step, verbs, key), everywhere, isOrder(step) ? new Map() : inIDs));
		return { ...own!, args: { ...own!.args, ...inner } };
	});
}

function mapArg(kind:string, value:string, map:WordMap):string {
	if (kind === 'id') {
		// A model copies the stars of the prompt's `*starred*` names: `*SealedDoor*` and `*SealedDoor` are SealedDoor.
		const word = value.trim().replace(/^\*+(?=[^*])|(?<=[^*])\*+$/g, '');
		const whole = map(word);
		return whole !== word || word !== value.trim() ? whole : mapExpr(value, map);
	}
	if (kind === 'watch' || kind === 'expr') {
		return mapExpr(value, map);
	}
	if (kind === 'law') {
		return mapLawName(value, map);
	}
	return value;
}

/** A member's law is `Tom.flee`: its group, before the last `.`, is that member. */
export function mapLawName(name:string, map:WordMap):string {
	const group = lawGroup(name);
	return group ? map(group) + name.slice(group.length) : name;
}
