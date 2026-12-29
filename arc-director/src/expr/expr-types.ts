import type { Scalar } from '../json.js';
import { upperFirst } from '../text.js';

export const AST_CAP = 400;
export const LIST_CAP = 32;
export const DIST_EPS = 0.05;
export const DEFAULT_TRUE_SCORE = 0.51;
export const DEFAULT_EPSILON = 0.05;
export const FACING_COS = 0.70710678118;

export enum ScoldReason {
	TypeError = 'typeError',
	RawOverOne = 'rawOverOne',
	CapTie = 'capTie',
	FieldCall = 'fieldCall',
	Misuse = 'misuse',
}

export class ExprError extends Error {
	public readonly reason:ScoldReason;
	constructor(message:string, reason:ScoldReason = ScoldReason.TypeError) {
		super(message);
		this.name = 'ExprError';
		this.reason = reason;
	}
}

export interface ExprEntity {
	id:string;
	/** The observer's label for `id` (`EnemyWitch`). Only the library's naming writes it; hosts give `id`. */
	name?:string;
	tags:string[];
	fields?:{ [name:string]:ExprVal };
	/** Its `fields` are all it has: reading another is a misuse that names them (an item copy's values). */
	sealed?:boolean;
}

export type ExprVal =
	| { kind:'absent' }
	| { kind:'bool'; value:boolean }
	| { kind:'number'; value:number }
	| { kind:'string'; value:string }
	| { kind:'entity'; value:ExprEntity }
	| { kind:'list'; value:ExprVal[] }
	| { kind:'fn'; name:string }
	| { kind:'lambda'; params:string[]; body:Ast };

export const ABSENT:ExprVal = { kind: 'absent' };

export type Ast =
	| { type:'lit'; value:ExprVal }
	| { type:'ident'; name:string }
	| { type:'array'; items:Ast[] }
	| { type:'unary'; op:'!' | '-' | '+'; expr:Ast }
	| { type:'binary'; op:string; left:Ast; right:Ast }
	| { type:'ternary'; cond:Ast; then:Ast; else:Ast }
	| { type:'member'; recv:Ast; name:string }
	/** `list[1]`: the second item; lists count from 0. */
	| { type:'index'; recv:Ast; index:Ast }
	| { type:'call'; callee:Ast; args:Ast[] }
	| { type:'lambda'; params:string[]; body:Ast }
	/**
	 * A function written as words, its first arg in front (`me is near Well`): which function the words name is found as
	 * it is evaluated, the longest name first (`sentenceCall`). `negated`: a `not` stood among the words.
	 */
	| { type:'sentence'; subject:Ast; words:string[]; object?:Ast; negated:boolean };

/**
 * The watch function that marks a list to pick from: `pick(Customer)` one of them, `pick(Customer, 2)` two. Inside a
 * `choose` its System One picks which; read anywhere else, the nearest.
 */
export const PICK_FUNCTION = 'pick';

export const RESERVED = new Set([
	'me', 'others', 'items', 'units', 'it', 'fail', 'prev',
	'clamp', 'softClamp', 'map', 'find', 'findLast', 'filter', 'includes',
	'first', PICK_FUNCTION, 'take', 'sortBy', 'max', 'min', 'maxBy', 'minBy', 'sum', 'avg', 'count',
	'reduce', 'some', 'all', 'matches', 'search', 'nearby', 'reachable', 'approaching', 'departing',
]);

/** Decimals a number that is not whole is written with where the game says nothing (`Stringifiers.decimals`). */
export const DECIMALS = 1;

export type NativeFn = (args:ExprVal[], ctx:EvalCtx)=>ExprVal;

/**
 * A catalog's names: those bound here, then its `parent`'s, then what `lookup` finds when a name is first read (a big
 * world's places and landmarks, built only for a watch that reads them). Iterating it yields only what is bound here.
 */
export class Names extends Map<string, ExprVal> {
	/** Names read past those bound here, once bound. A name it does not know is absent. */
	public lookup:((name:string)=>ExprVal | undefined) | undefined;
	private readonly _parent:ReadonlyMap<string, ExprVal> | undefined;
	/** Names bound to a value made the first time they are read ({@link bindLater}). */
	private readonly _later = new Map<string, ()=>ExprVal>();

	constructor(parent?:ReadonlyMap<string, ExprVal>) {
		super();
		this._parent = parent;
	}

	public override get(name:string):ExprVal | undefined {
		if (super.has(name)) {
			return super.get(name);
		}
		const make = this._later.get(name);
		if (make) {
			this._later.delete(name);
			const made = make();
			super.set(name, made);
			return made;
		}
		const found = this._parent?.get(name) ?? this.lookup?.(name);
		if (found !== undefined) {
			super.set(name, found);
		}
		return found;
	}

	public override has(name:string):boolean {
		return this.get(name) !== undefined;
	}

	/** Whether `name` is bound here already, without reading further. */
	public bound(name:string):boolean {
		return super.has(name) || this._later.has(name);
	}

	/** Binds `name` to what `make` makes, made the first time `name` is read: a list most expressions never read. */
	public bindLater(name:string, make:()=>ExprVal):void {
		this._later.set(name, make);
	}
}

export interface Catalog {
	names:Map<string, ExprVal>;
	/**
	 * Who a name its mind wrote of one it could not tell stands for (`$Bram`, `NameBook.unknownName`), once it can; none
	 * before, so the name finds no one.
	 */
	unmark?:(word:string)=>string | undefined;
	/** A thing of the world by a bare name, asked after every list a name stands for (`Wolf`, the wolves): what no list holds. */
	find?:(name:string)=>ExprVal | undefined;
	fns:Map<string, NativeFn>;
	me:ExprEntity;
	cache:SampleCache;
	/** Decimals a number that is not whole is written with (`withStringifiers`). Default {@link DECIMALS}. */
	decimals?:number;
	/** Where someone is, as this catalog measures (as if `me` stood where a verb asks): for a host's own functions. */
	point?:(who:ExprEntity)=>readonly number[] | undefined;
	/** Override watch LIST_CAP. A collective's selectors use its roster size. */
	listCap?:number;
	/**
	 * The mind's watches by name: in an expression a watch's name stands for its current value (`fallen || idle`). A name
	 * the catalog binds (a `let`, `me`, a host binding) or an entity's name wins over it.
	 */
	watches?:{ readonly [name:string]:string };
	/**
	 * What `random()` draws, 0 up to 1: seeded by its director (`seeded`), never JavaScript's, so laws and quests draw
	 * the same on a replay. None: `random()` draws from a seed of 0.
	 */
	random?:()=>number;
	/** What anyone carries, where its runner may know it: read as their `inventory`, and by `isCarrying(Player, Key)`. */
	carriedBy?:(who:ExprEntity)=>ExprEntity[];
	/** Values its runner keeps on IDs (`let PlaceA.count = 3`), by id then name: read as that ID's fields. */
	kept?:{ readonly [key:string]:{ readonly [key:string]:Scalar } };
}

export interface EvalCtx {
	catalog:Catalog;
	env:Map<string, ExprVal>;
	nodes:number;
}

export class SampleCache {
	private _dist = new Map<string, number>();
	private _nextDist = new Map<string, number>();
	private _seen = new Map<string, boolean>();
	private _nextSeen = new Map<string, boolean>();
	private _facing = new Map<string, number | boolean>();
	private _nextFacing = new Map<string, number | boolean>();
	private _hp = new Map<string, number>();
	private _nextHP = new Map<string, number>();
	private _open = new Map<string, boolean>();
	private _nextOpen = new Map<string, boolean>();
	private _path = new Map<string, number>();
	private _nextPath = new Map<string, number>();
	private _counts = new Map<string, number>();
	private _nextCounts = new Map<string, number>();
	private readonly _points = new Map<string, readonly number[]>();
	private readonly _nextPoints = new Map<string, readonly number[]>();

	public static pair(a:string, b:string):string {
		return `${a}\0${b}`;
	}

	public static undirected(a:string, b:string):string {
		return a < b ? `${a}\0${b}` : `${b}\0${a}`;
	}

	public rememberDist(a:string, b:string, d:number):number | undefined {
		const k = SampleCache.undirected(a, b);
		this._nextDist.set(k, d);
		return this._dist.get(k);
	}

	public rememberSeen(a:string, b:string, v:boolean):boolean | undefined {
		const k = SampleCache.pair(a, b);
		this._nextSeen.set(k, v);
		return this._seen.get(k);
	}

	public rememberFacing(a:string, b:string, v:number | boolean):number | boolean | undefined {
		const k = SampleCache.pair(a, b);
		this._nextFacing.set(k, v);
		return this._facing.get(k);
	}

	public rememberHP(id:string, v:number):number | undefined {
		this._nextHP.set(id, v);
		return this._hp.get(id);
	}

	public rememberOpen(id:string, v:boolean):boolean | undefined {
		this._nextOpen.set(id, v);
		return this._open.get(id);
	}

	public rememberPath(a:string, b:string, d:number):number | undefined {
		const k = SampleCache.pair(a, b);
		this._nextPath.set(k, d);
		return this._path.get(k);
	}

	/** Where `id` stands now, for the next sample; where it stood at the last. */
	public rememberPoint(id:string, point:readonly number[]):readonly number[] | undefined {
		this._nextPoints.set(id, point);
		return this._points.get(id);
	}

	/** A number the watch itself names, as it stood at the last sample. */
	public rememberCount(key:string, n:number):number | undefined {
		this._nextCounts.set(key, n);
		return this._counts.get(key);
	}

	public commit():void {
		for (const [k, v] of this._nextCounts) {
			this._counts.set(k, v);
		}
		this._nextCounts.clear();
		for (const [k, v] of this._nextPoints) {
			this._points.set(k, v);
		}
		this._nextPoints.clear();
		for (const [k, v] of this._nextDist) {
			this._dist.set(k, v);
		}
		this._nextDist.clear();
		for (const [k, v] of this._nextSeen) {
			this._seen.set(k, v);
		}
		this._nextSeen.clear();
		for (const [k, v] of this._nextFacing) {
			this._facing.set(k, v);
		}
		this._nextFacing.clear();
		for (const [k, v] of this._nextHP) {
			this._hp.set(k, v);
		}
		this._nextHP.clear();
		for (const [k, v] of this._nextOpen) {
			this._open.set(k, v);
		}
		this._nextOpen.clear();
		for (const [k, v] of this._nextPath) {
			this._path.set(k, v);
		}
		this._nextPath.clear();
	}
}

export function entityName(e:ExprEntity):string {
	return e.name ?? e.id;
}

export function isTruthy(v:ExprVal):boolean {
	switch (v.kind) {
		case 'absent':
			return false;
		case 'bool':
			return v.value;
		case 'number':
			return v.value !== 0;
		case 'string':
			return v.value.length > 0;
		case 'list':
			return v.value.length > 0;
		case 'entity':
			return true;
		case 'fn':
		case 'lambda':
			return true;
	}
}

export function asBool(v:ExprVal):boolean {
	return isTruthy(v);
}

export function asNum(v:ExprVal | undefined):number | undefined {
	if (!v) {
		return undefined;
	}
	if (v.kind === 'number') {
		return v.value;
	}
	if (v.kind === 'bool') {
		return v.value ? 1 : 0;
	}
	return undefined;
}

export function needleMatch(e:ExprEntity, needle:string):boolean {
	if (e.id === needle || e.name === needle) {
		return true;
	}
	return e.tags.includes(needle);
}

const LEFTOVER_BINDINGS = new Set(['me', 'others', 'items', 'units', 'landmarks', 'events', 'i']);

/** Leftover sight English (`trees`) is not a name when `Tree` / `tree` is in the list. */
export function leftoverEnglishHint(word:string, entities:ExprEntity[]):string | undefined {
	if (LEFTOVER_BINDINGS.has(word) || !/^[a-z]/.test(word)) {
		return undefined;
	}
	if (entities.some((e) => needleMatch(e, word))) {
		return undefined;
	}
	const stem = word.length > 3 && /s$/.test(word) && !/(ss|us|is)$/.test(word)
		? word.slice(0, -1)
		: '';
	if (!stem) {
		return undefined;
	}
	const name = upperFirst(stem);
	if (entities.some((e) => needleMatch(e, stem) || needleMatch(e, name))) {
		return `no such name ${word} — leftover English is not a name. Use ${name}`;
	}
	return undefined;
}

export function leftoverFilterHint(expr:string, entities:ExprEntity[]):string | undefined {
	const re = /filter\("([^"]+)"\)/g;
	let m:RegExpExecArray | null;
	while ((m = re.exec(expr))) {
		const hint = leftoverEnglishHint(m[1], entities);
		if (hint) {
			return hint;
		}
	}
	const stripped = expr.replace(/"[^"]*"/g, ' ');
	const idents = stripped.match(/\b[A-Za-z_][A-Za-z0-9_]*\b/g) ?? [];
	for (const word of idents) {
		const hint = leftoverEnglishHint(word, entities);
		if (hint) {
			return hint;
		}
	}
	return undefined;
}

export function capList(items:ExprVal[], cap = LIST_CAP):ExprVal {
	if (items.length > cap) {
		throw new ExprError('list cap', ScoldReason.CapTie);
	}
	return { kind: 'list', value: items };
}
