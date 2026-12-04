/** Whether `text` names `word` as a whole word: `Wool` in "2 Wool.", not in "Woolly". */
export function namesWord(text:string, word:string):boolean {
	return new RegExp(`(?<![A-Za-z0-9_])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9_])`).test(text);
}

/** `iron gate`, `iron_gate` or `iron-gate` as `IronGate`. */
export function pascalCase(name:string):string {
	return name
		.split(/[\s_-]+/)
		.filter(Boolean)
		.map((w) => w.charAt(0).toUpperCase() + w.slice(1))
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
