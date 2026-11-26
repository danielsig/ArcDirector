/** A step line's lead-in a model borrows from a tool call: `call:`, `arc:`, `Arc_step:`, `Arc step 2:`. */
const LEAD_IN = /^(\s*)(?:call|arc(?:[_ ]?step)?(?:\s*\d+)?)\s*:\s*(?=\S)/i;

/** A whole line that is `Arc(<step>)`. */
const ARC_WRAP = /^(\s*)arc\((.*)\)\s*$/i;

/** A whole line that is `verb{k:v, k=v}`: a tool call's braces, never a verb's `{ step }` body. */
const BRACE_CALL = /^(\s*)([A-Za-z_]\w*)\s*\{(\s*[A-Za-z_]\w*\s*[:=](?!=).*)\}\s*$/;

/** `s` split on commas outside quotes and brackets. */
export function splitTop(s:string):string[] {
	const parts:string[] = [];
	let depth = 0;
	let quote = '';
	let from = 0;
	for (let i = 0; i < s.length; i++) {
		const c = s[i];
		if (quote) {
			if (c === '\\') {
				i += 1;
			}
			else if (c === quote) {
				quote = '';
			}
		}
		else if (c === '"' || c === '\'') {
			quote = c;
		}
		else if ('({['.includes(c)) {
			depth += 1;
		}
		else if (')}]'.includes(c)) {
			depth -= 1;
		}
		else if (c === ',' && depth === 0) {
			parts.push(s.slice(from, i));
			from = i + 1;
		}
	}
	parts.push(s.slice(from));
	return parts;
}

/** `kind:<|"|>Crate<|"|>, from=Well, x:null` as `kind="Crate", from=Well`. */
function bracedArgs(body:string):string {
	return splitTop(body.replaceAll('<|"|>', '"'))
		.map((part) => /^\s*([A-Za-z_]\w*)\s*[:=](?!=)\s*([\s\S]*?)\s*$/.exec(part))
		.flatMap((m) => (m && m[2] !== 'null' ? [`${m[1]}=${m[2]}`] : []))
		.join(', ');
}

/**
 * Arc text with the tool-call dress small models give a step taken off, on lines that start with it only: a `call:` /
 * `arc:` / `arc_step:` / `Arc step 1:` lead-in, an `Arc(<step>)` wrap, and `verb{k:v, k=v}` as `verb(k=v, …)`. Anything
 * else, a string that holds `call:` included, is left as written.
 */
export function withoutToolSyntax(text:string):string {
	return text.split('\n').map((line) => {
		const wrapped = ARC_WRAP.exec(line);
		const bare = (wrapped ? wrapped[1] + wrapped[2] : line).replace(LEAD_IN, '$1');
		const braced = BRACE_CALL.exec(bare);
		return braced ? `${braced[1]}${braced[2]}(${bracedArgs(braced[3])})` : bare;
	}).join('\n');
}
