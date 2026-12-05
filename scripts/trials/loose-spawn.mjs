// Reads what a reply meant when the library did not parse it: the first spawn(...) call, `key=v`, `key?v`, `key: v`.
const clean = (v) => v.trim().replace(/^['"]|['"]$/g, '').replace(/^the /i, '');
const NONE = /^(none|null|nothing|self|player|\?|)$/i;
function split(text) {
	const out = [];
	let depth = 0, cur = '';
	for (const c of text) {
		if (c === '[' || c === '(') depth++;
		if (c === ']' || c === ')') depth--;
		if (c === ',' && depth === 0) { out.push(cur); cur = ''; } else cur += c;
	}
	return [...out, cur].filter((x) => x.trim());
}
export function loose(reply) {
	const m = /spawn\s*\(([^\n]*)\)/.exec(reply ?? '');
	if (!m) return [];
	const [kind, ...rest] = split(m[1]);
	const args = { kind: clean(kind) };
	for (const part of rest) {
		const kv = /^\s*([a-z_]+)\s*(?:\?\s*=?|=|:)\s*([\s\S]*)$/.exec(part);
		if (!kv) continue;
		const raw = kv[2].trim();
		const list = /^\[(.*)\]$/.exec(raw);
		const val = list ? split(list[1]).map(clean).filter((x) => !NONE.test(x)) : NONE.test(clean(raw)) ? undefined : clean(raw);
		if (val !== undefined && !(Array.isArray(val) && val.length === 0)) args[kv[1]] = /^-?\d+(\.\d+)?$/.test(val) ? Number(val) : val;
	}
	const away = /^away from (.+)$/i.exec(String(args.facing ?? ''));
	if (away) args.facing = [clean(away[1]), 'away'];
	return [args];
}
/** The spawn args of a thought: its Arc's, else what the last reply meant. */
export const spawnsOf = (run) => (run.arc ? (run.steps ?? []).filter((s) => s.verb === 'spawn').map((s) => s.args) : loose(run.reply ?? (run.replies ?? []).at(-1)));
