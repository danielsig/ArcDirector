/**
 * What a game changes in a prompt the library builds for one question (`withSeems`, `withChoose`, the critic's): each
 * library default is a typed switch, `true` unless set `false`, so a misspelled one is an error and a default added
 * later never collides with a game's own section. One shape for every such prompt.
 */
export interface PromptSections<TAsk> {
	/**
	 * The game's own sections by name, after the defaults (nearest the question), in key order; the name heads the
	 * section (`weather: rainy`). One that answers `undefined` is left out. Ports keep it as an ordered list of pairs.
	 */
	add?:Readonly<Record<string, (ask:TAsk)=>string | undefined>>;
	/**
	 * Only when `add` is not enough: the whole list, in its own order, from the defaults by name (a default switched off is
	 * `undefined` there). Empty entries are dropped. Set `add` or `replace`, not both.
	 */
	replace?:(ask:TAsk, defaults:Readonly<Record<string, string | undefined>>)=>readonly (string | undefined)[];
}

/** The sections of one prompt: `defaults` (each switched off already `undefined`), then what `options` adds or replaces. */
export function sectionsOf<TAsk>(defaults:Readonly<Record<string, string | undefined>>, options:PromptSections<TAsk>, ask:TAsk):string[] {
	if (options.add && options.replace) {
		throw new Error('ArcDirector: a prompt takes add or replace, not both');
	}
	const list = options.replace
		? options.replace(ask, defaults)
		: [...Object.values(defaults), ...Object.entries(options.add ?? {}).map(([name, section]) => {
			const text = section(ask);
			return text === undefined ? undefined : `${name}: ${text}`;
		})];
	return list.filter((text):text is string => !!text?.trim());
}
