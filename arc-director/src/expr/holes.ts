/**
 * Holes in quoted text (14 section 2a): `"Halt, {Stranger}!"`, `"I see {count(others.filter("Wolf"))} wolves"`. What a
 * hole holds is code, read as JavaScript reads a template's `${}`: quotes inside it are its own. `\{` is a brace and no
 * hole; a `$` before one is plain text (`"That'll be ${cost}"` reads `That'll be $5`). A hole is filled as its step runs.
 */

/** Where `text` at `i` (a quote) ends its quoted run, past the closing quote; holes inside it skipped whole. */
function quotedEnd(text:string, i:number):number {
	const quote = text[i];
	for (let j = i + 1; j < text.length; j++) {
		if (text[j] === '\\') {
			j += 1;
		}
		else if (text[j] === '{') {
			j = holeEnd(text, j) - 1;
		}
		else if (text[j] === quote) {
			return j + 1;
		}
	}
	return text.length;
}

/** Where a hole that opens at `i` (a `{`) would end, past its `}`: braces counted, quoted runs inside it skipped; the end of `text` when it never closes. */
function holeEnd(text:string, i:number):number {
	let depth = 0;
	for (let j = i; j < text.length; j++) {
		const c = text[j];
		if (c === '"' || c === "'") {
			j = quotedEnd(text, j) - 1;
		}
		else if (c === '{') {
			depth += 1;
		}
		else if (c === '}' && --depth === 0) {
			return j + 1;
		}
	}
	return text.length;
}

/**
 * Where the hole that opens at `i` ends, past its `}`; none when `text[i]` opens no hole: no `{`, or one that never
 * closes on its own line, which is a brace of the text (`"Oh no :{"`). The lexer and the filler both go by it.
 */
export function closedHole(text:string, i:number):number | undefined {
	if (text[i] !== '{') {
		return undefined;
	}
	const end = holeEnd(text, i);
	return text[end - 1] === '}' && !text.slice(i, end).includes('\n') ? end : undefined;
}

/** Each hole of `text`: where it starts (its `{`) and ends (past its `}`), and the code inside it. */
export function holeSpans(text:string):{ from:number; to:number; code:string }[] {
	const out:{ from:number; to:number; code:string }[] = [];
	for (let i = 0; i < text.length; i++) {
		if (text[i] === '\\') {
			i += 1;
		}
		else if (closedHole(text, i) !== undefined) {
			const to = closedHole(text, i)!;
			out.push({ from: i, to, code: text.slice(i + 1, to - 1).trim() });
			i = to - 1;
		}
	}
	return out;
}

/** Whether `text` is filled as its step runs: it holds a hole, or an escape the filler reads (`\{`). */
export function needsFilling(text:string):boolean {
	return holeSpans(text).length > 0 || /\\[\\{]/.test(text);
}

/** `text` with each hole as `fill` makes its code, and each `\{` a brace. */
export function fillTextHoles(text:string, fill:(code:string)=>string):string {
	let out = '';
	let at = 0;
	for (const hole of holeSpans(text)) {
		out += text.slice(at, hole.from) + fill(hole.code);
		at = hole.to;
	}
	// `\{` is a brace; `\\` the backslash the lexer kept before a hole (`\\{x}`).
	return (out + text.slice(at)).replace(/\\([\\{])/g, '$1');
}

/** `text` in double quotes as Arc text writes it: a quote or backslash escaped, but not inside a hole, whose code is its own. */
export function quoteText(text:string):string {
	let out = '';
	let at = 0;
	const escape = (part:string):string => part.replace(/\\(?!\{)/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
	for (const hole of holeSpans(text)) {
		out += escape(text.slice(at, hole.from)) + text.slice(hole.from, hole.to);
		at = hole.to;
	}
	return `"${out}${escape(text.slice(at))}"`;
}
