/** `ids` as an arg that takes several writes them, by ID, so no world need know their names: `[Guard1, Guard2]`. */
export function showIDList(ids:readonly string[]):string {
	return `[${ids.join(', ')}]`;
}

/** The IDs an arg is, written by {@link showIDList}; none for any other text. */
export function readIDList(text:string):string[] | undefined {
	return /^\[\s*\w+(\s*,\s*\w+)*\s*\]$/.test(text) ? text.slice(1, -1).split(',').map((id) => id.trim()) : undefined;
}
