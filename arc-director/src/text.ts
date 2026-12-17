/** Whether `text` names `word` as a whole word: `Wool` in "2 Wool.", not in "Woolly". */
export function namesWord(text:string, word:string):boolean {
	return new RegExp(`(?<![A-Za-z0-9_])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9_])`).test(text);
}

/**
 * `iron gate`, `iron_gate` or `iron-gate` as `IronGate`: letters and digits only, so it reads as one name in code
 * (`Traveler's pack` is `TravelersPack`).
 */
export function pascalCase(name:string):string {
	return name
		.replace(/['’]/g, '')
		.split(/[^\p{L}\p{N}]+/u)
		.filter(Boolean)
		.map(upperFirst)
		.join('');
}

/**
 * `text` as its words, lowercase and one space apart, however cased, joined, spaced or punctuated: `NightGuild`,
 * `night-guild` and `Night Guild.` all read `night guild`, `Guard2` reads `guard 2`, and `1,2,3` reads `1 2 3`, not `123`.
 */
export function wordsOf(text:string):string {
	return text
		.replace(/(?<=\p{Ll})(?=\p{Lu})|(?<=\p{L})(?=\p{N})|(?<=\p{N})(?=\p{L})/gu, ' ')
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]+/gu, ' ')
		.trim();
}

/**
 * What a name is matched as: its words ({@link wordsOf}) with no space between two letters, so `firewood`,
 * `FireWood` and `Fire Wood` share one key, while numbers stay apart: `Guard2` is `guard 2`, `1,2,3` is `1 2 3`.
 */
export function wordKey(text:string):string {
	return wordsOf(text).replace(/(?<=\p{L}) (?=\p{L})/gu, '');
}

/** Whether two names or lines are the same words ({@link wordKey}): `Night Guild` and `NightGuild`. */
export function sameWords(a:string, b:string):boolean {
	return wordKey(a) === wordKey(b);
}

/** `text` with its first letter in capitals: `iron gate` as `Iron gate`. */
export function upperFirst(text:string):string {
	return text.charAt(0).toUpperCase() + text.slice(1);
}

/** `text` with its first letter in lowercase: `IronGate` as `ironGate`. */
export function lowerFirst(text:string):string {
	return text.charAt(0).toLowerCase() + text.slice(1);
}

/** `text` a tab deeper, each line: a block under the line that names it. */
export function indented(text:string):string {
	return text.replace(/^/gm, '\t');
}

/** `a, b or c`. */
export function orList(words:readonly string[]):string {
	return [words.slice(0, -1).join(', '), words.at(-1)].filter(Boolean).join(' or ');
}
