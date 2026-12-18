import { DECIMALS, entityName, type Catalog, type ExprVal } from './expr-types.js';

/**
 * `value` as a mind reads it: a whole number bare, any other to the catalog's `decimals`; `true` / `false`; a thing by
 * its name; a list's items joined with `, `; nothing for what is not there.
 */
export function stringifyVal(value:ExprVal, catalog?:Catalog):string {
	switch (value.kind) {
		case 'bool':
			return value.value ? 'true' : 'false';
		case 'number':
			return Number.isInteger(value.value) ? String(value.value) : value.value.toFixed(catalog?.decimals ?? DECIMALS);
		case 'string':
			return value.value;
		case 'entity':
			return entityName(value.value);
		case 'list':
			return value.value.map((x) => stringifyVal(x, catalog)).filter(Boolean).join(', ');
		default:
			return '';
	}
}

/**
 * What `observe` answers for `expr` in `catalog`, without coordinates. Never empty: where nothing matches it says so,
 * `No one here matches …` when it asks of others (or units), else `Nothing here matches …`, and that asking the same
 * again will not change it.
 */
export function observeExpr(expr:string, catalog:Catalog, evaluateFn:(e:string, c:Catalog)=>{ value:ExprVal; error?:Error }):string | { error:string } {
	const r = evaluateFn(expr, catalog);
	if (r.error) {
		return { error: r.error.message };
	}
	const said = stringifyVal(r.value, catalog);
	const text = /-?\d+\.\d+,\s*-?\d+/.test(said) || /\bx\s*[:=]\s*-?\d/.test(said) ? said.replace(/-?\d+\.\d+,\s*-?\d+\.\d+/g, '').trim() : said;
	if (text.trim()) {
		return text;
	}
	const asked = expr.replace(/\s+/g, ' ').trim();
	return `${/\b(others|units)\b/.test(expr) ? 'No one' : 'Nothing'} here matches ${asked}. Asking again will not change that: move, look, or act.`;
}
