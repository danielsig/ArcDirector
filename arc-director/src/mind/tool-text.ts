import { extractJson, isRecord } from '../json.js';
import type { ToolDef } from '../inference/provider.js';
import { splitTop } from '../arc/tool-syntax.js';

/** A tool call a model wrote as text where the Arc goes, instead of calling the tool. */
export interface WrittenToolCall { name:string; args:{ [key:string]:unknown } }

/** Opens a tool call at the start of the reply, a line, or after a join: `earshot(`, `call:observe{`, `tool:recall {`, `call recall(`. */
const HEAD = /(^|\n|&&|\|\||;)(\s*)(?:(?:call|tool)(?:\s*:\s*|\s+))?([A-Za-z_]\w*)\s*([({])/g;

/** A tool call in Qwen's (or Hermes') chat template syntax that reached the reply unparsed: `<tool_call>…</tool_call>`. */
const TEMPLATE_CALL = /<tool_call>([\s\S]*?)<\/tool_call>/g;

/**
 * What a `<tool_call>` holds: Qwen's `<function=earshot><parameter=to>Forager</parameter></function>` (each value
 * trimmed), or the JSON `{"name":"earshot","arguments":{"to":"Forager"}}`; `undefined` for anything else.
 */
function templateCall(body:string):WrittenToolCall | undefined {
	const fn = /^\s*<function=([A-Za-z_]\w*)>([\s\S]*?)<\/function>\s*$/.exec(body);
	if (fn) {
		const params = [...fn[2].matchAll(/<parameter=([A-Za-z_]\w*)>([\s\S]*?)<\/parameter>/g)];
		return { name: fn[1], args: Object.fromEntries(params.map(([, key, value]) => [key, valueOf(value.trim())])) };
	}
	try {
		const raw:unknown = JSON.parse(body);
		const args:unknown = isRecord(raw) && typeof raw.arguments === 'string' ? JSON.parse(raw.arguments) : isRecord(raw) ? raw.arguments ?? {} : undefined;
		return isRecord(raw) && typeof raw.name === 'string' && isRecord(args) ? { name: raw.name, args } : undefined;
	}
	catch {
		return undefined;
	}
}

/**
 * Tool calls written as text, in any of the shapes small models slip into: `earshot(to=Forager)`, `recall("Bread")`,
 * `earshot{to="Forager"}`, or a chat template's own syntax that reached the reply unparsed: Gemma's
 * (`call:observe{expr:<|"|>isNear(me, Forager)<|"|>}`) and Qwen's (`<tool_call>…</tool_call>`, see
 * {@link templateCall}). Only names in `firstArgs` count, and outside a `<tool_call>` only at the start of the reply, a
 * line, or after a join, so prose and nested args are never read. `rest` is the reply without them; `firstArgs` names
 * the arg a lone value fills (`recall("Bread")` is `query`).
 */
export function writtenToolCalls(text:string, firstArgs:ReadonlyMap<string, string | undefined>):{ calls:WrittenToolCall[]; rest:string } {
	const calls:WrittenToolCall[] = [];
	const src = text.replaceAll('<|"|>', '"').replace(TEMPLATE_CALL, (whole, body:string) => {
		const call = templateCall(body);
		if (!call || !firstArgs.has(call.name)) {
			return whole;
		}
		calls.push(call);
		return '\n';
	});
	let rest = '';
	let at = 0;
	for (const m of src.matchAll(HEAD)) {
		const start = m.index + m[1].length;
		if (start < at || !firstArgs.has(m[3])) {
			continue;
		}
		const open = m.index + m[0].length - 1;
		const close = closing(src, open);
		if (close < 0) {
			continue;
		}
		calls.push({ name: m[3], args: argsOf(src.slice(open + 1, close), m[4] === '{', firstArgs.get(m[3])) });
		rest += src.slice(at, start);
		at = close + 1;
	}
	rest += src.slice(at);
	return { calls, rest: calls.length > 0 ? tidyJoins(rest) : text };
}

/**
 * A tool called in Arc JSON: `{"tool":"recall","query":"Bread"}`, the other keys being its args. Not a reply that also
 * holds steps, and not one that is cut off before it is a call.
 */
export function jsonToolCall(text:string):WrittenToolCall | undefined {
	const trimmed = text.trim();
	if (!/^[{`]/.test(trimmed)) {
		return undefined;
	}
	let raw:unknown;
	try {
		raw = extractJson(trimmed);
	}
	catch {
		return undefined;
	}
	if (!isRecord(raw) || typeof raw.tool !== 'string' || 'steps' in raw) {
		return undefined;
	}
	const { tool, ...args } = raw;
	return { name: tool, args };
}

/** A tool called in Arc text by a reply that is the call alone: `recall(query="Bread")`, one of `firstArgs`' tools. */
export function textToolCall(text:string, firstArgs:ReadonlyMap<string, string | undefined>):WrittenToolCall | undefined {
	const { calls, rest } = writtenToolCalls(text, firstArgs);
	return calls.length === 1 && !rest.trim() ? calls[0] : undefined;
}

/** Index of the bracket that closes the one at `open`, outside quotes; -1 when it never closes. */
function closing(s:string, open:number):number {
	let depth = 0;
	let quote = '';
	for (let i = open; i < s.length; i++) {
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
		else if (c === '(' || c === '{') {
			depth += 1;
		}
		else if ((c === ')' || c === '}') && --depth === 0) {
			return i;
		}
	}
	return -1;
}

/** What a backslash before each letter stands for in a quoted value; any other letter stands for itself. */
const ESCAPED:{ readonly [letter:string]:string } = { n: '\n', t: '\t' };

/**
 * `k=v, k2:v2`, led by one lone value for `first` or not: `recall("Salt", k=3)`. A lone value that is all the call is
 * taken whole, commas too (`observe(count(a, b))`). Quoted values lose their quotes; numbers become numbers.
 */
function argsOf(body:string, braces:boolean, first:string | undefined):{ [key:string]:unknown } {
	const text = body.trim();
	if (!text) {
		return {};
	}
	const parts = splitTop(text);
	const isNamed = (part:string):boolean => /^\s*[A-Za-z_]\w*\s*[:=](?!=)/.test(part);
	const lone = braces || isNamed(parts[0]) ? undefined : parts.slice(1).every(isNamed) ? parts[0] : text;
	const args:{ [key:string]:unknown } = lone !== undefined && first ? { [first]: valueOf(lone.trim()) } : {};
	if (lone === text) {
		return args;
	}
	for (const part of lone === undefined ? parts : parts.slice(1)) {
		const m = /^\s*([A-Za-z_]\w*)\s*[:=](?!=)\s*([\s\S]*)$/.exec(part);
		if (m) {
			args[m[1]] = valueOf(m[2].trim());
		}
	}
	return args;
}

/** A written value: a quoted one without its quotes and escapes (`"a \"b\""` is `a "b"`), a number as one, any other as written. */
function valueOf(raw:string):unknown {
	const quoted = /^(["'])([\s\S]*)\1$/.exec(raw);
	if (quoted) {
		return quoted[2].replace(/\\(.)/g, (escape, letter:string) => ESCAPED[letter] ?? letter);
	}
	return /^-?\d+(\.\d+)?$/.test(raw) ? Number(raw) : raw;
}

/** What is left once the calls are cut out: no join at either end, none doubled, no blank lines. */
function tidyJoins(s:string):string {
	return s
		.split('\n')
		.map((line) => line
			.replace(/(&&|\|\||;)\s*(?:(?:&&|\|\||;)\s*)+/g, '$1 ')
			.replace(/^\s*(?:&&|\|\||;)\s*/, '')
			.replace(/\s*(?:&&|\|\||;)\s*$/, '')
			.trim())
		.filter(Boolean)
		.join('\n');
}

/** Each tool by name, with the arg a lone written value fills: its first required one, else its first. */
export function toolFirstArgs(tools:readonly ToolDef[]):Map<string, string | undefined> {
	return new Map(tools.map((tool) => {
		const schema = tool.parameters as { required?:string[]; properties?:{ [key:string]:unknown } };
		return [tool.name, schema.required?.[0] ?? Object.keys(schema.properties ?? {})[0]];
	}));
}
