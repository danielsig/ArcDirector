import { showTextWithIDs, parseTextWithIDs } from '../character/text-with-ids.js';
import type { ArcDirector } from '../director/ArcDirector.js';
import { scalarOf } from '../expr/eval.js';
import { internalsOf } from '../internals.js';
import { isRecord, type JsonValue } from '../json.js';
import { getOrAdd, isEqual } from '../utils/collections.js';
import { round } from '../utils/numbers.js';
import { inferType, STOCK_VALUE_TYPES, type ValueSpec, type ValueType } from './value-spec.js';
import type { Made } from './worldbuilding-types.js';

/** A value's numbers are kept to this many decimals. */
const DECIMALS = 3;

/** Names watches read on any thing, which no value of its own may take. */
const THING_WORDS:readonly string[] = ['id', 'name', 'tags', 'inventory'];

/** What a save keeps of the values on things: each set value, by thing and name. */
export interface ThingValuesJSON {
	[id:string]:{ [name:string]:JsonValue };
}

/**
 * The values on things, by thing id and name (`Forge.heat`), as watches read them on their thing: those the library
 * keeps, each declared with what it may be ({@link declare}) and kept in a save (`DirectorJSON.values`), and those the
 * game owns, read through the world's `getFields`, settable where its `getFieldSpecs` says what they take and its
 * `setField` sets them. Every value is read, refused and worded by its type, a row of the value types
 * ({@link STOCK_VALUE_TYPES} and the game's own, `withValueTypes`). One setter ({@link set}) serves the game's own hand and
 * a mind's step alike.
 */
export class ThingValues<TEntity = unknown> {
	private readonly _types = new Map<string, ValueType>(Object.entries(STOCK_VALUE_TYPES) as [string, ValueType][]);
	private readonly _specs = new Map<string, Map<string, ValueSpec>>();
	private readonly _kept = new Map<string, Map<string, JsonValue>>();

	constructor(private readonly _director:ArcDirector<TEntity>) {}

	/** Adds the game's type `name` beside the stock ones, a type of the same name replacing it. */
	public addType(name:string, type:ValueType):this {
		this._types.set(name, type);
		return this;
	}

	/** The type called `name`, none where there is none. */
	public getType(name:string):ValueType | undefined {
		return this._types.get(name);
	}

	/**
	 * Value `name` kept on thing `id` from now on, as `spec` says, in place of one it had (a value it kept already stays,
	 * read again as `spec` takes it); refused where the thing has a value of that name of the game's, or one watches read
	 * on every thing. Throws for a type there is none of.
	 */
	public declare(id:string, name:string, spec:ValueSpec):Made {
		const type = this.typeOf(spec, undefined);
		if (this.isTaken(id, name)) {
			return { ok: false, reason: (named) => `${named(id)} already has ${name}` };
		}
		const specs = getOrAdd(this._specs, id, () => new Map<string, ValueSpec>());
		const before = { spec: specs.get(name), kept: this._kept.get(id)?.get(name) };
		const start = spec.start === undefined ? undefined : this.parse(spec, type, spec.start);
		const declared:ValueSpec = { ...spec, type: spec.type ?? inferType(spec, undefined), start };
		specs.set(name, declared);
		const kept = before.kept === undefined ? undefined : this.parse(declared, type, before.kept);
		this.keep(id, name, kept);
		return { ok: true, undo: () => this.restore(id, name, before) };
	}

	/** Value `name` of thing `id` kept no more, nor what it held; its undo declares it again, holding what it held. */
	public remove(id:string, name:string):Made {
		const before = { spec: this._specs.get(id)?.get(name), kept: this._kept.get(id)?.get(name) };
		this.restore(id, name, {});
		return { ok: true, undo: () => this.restore(id, name, before) };
	}

	/** What value `name` of thing `id` may be: the game's (`getFieldSpecs`) where it is the game's own, else the library's declared spec; none where it has no such value, or one only read. */
	public getSpec(id:string, name:string):ValueSpec | undefined {
		return this.isGameValue(id, name) ? this.gameSpecs(id)?.[name] : this._specs.get(id)?.get(name);
	}

	/** Whether value `name` of thing `id` is the game's own: one its `getFields` reads or its `getFieldSpecs` lists. */
	public isGameValue(id:string, name:string):boolean {
		return this.gameFields(id)?.[name] !== undefined || this.gameSpecs(id)?.[name] !== undefined;
	}

	/** Whether value `name` of thing `id` may be set: the game's with a spec and a `setField`, or one the library keeps. */
	public isSettable(id:string, name:string):boolean {
		return this.isGameValue(id, name) ? this.gameSpecs(id)?.[name] !== undefined && this._director.world?.setField !== undefined : this._specs.get(id)?.has(name) === true;
	}

	/**
	 * What value `name` of thing `id` holds now: the game's own, where it has one of that name (it wins over a value the
	 * library declared before the world found the thing); else one the library keeps, else its start or its type's rest.
	 */
	public get(id:string, name:string):JsonValue | undefined {
		const spec = this._specs.get(id)?.get(name);
		if (this.isGameValue(id, name) || !spec) {
			return this.gameFields(id)?.[name];
		}
		return this._kept.get(id)?.get(name) ?? spec.start ?? this.typeOf(spec, undefined).rest(spec);
	}

	/** What value `name` of thing `id` holds where nothing set it: its start, else its type's rest; none where it may not be set. */
	public getRest(id:string, name:string):JsonValue | undefined {
		const spec = this.getSpec(id, name);
		return spec && (spec.start ?? this.typeOf(spec, this.get(id, name)).rest(spec));
	}

	/** Value `name` of thing `id` in words, as `viewer`'s mind names whom it names; none where it has no such value. */
	public show(id:string, name:string, viewer?:string):string | undefined {
		const value = this.get(id, name);
		if (value === undefined) {
			return undefined;
		}
		const spec = this.getSpec(id, name) ?? {};
		const type = this.typeOf(spec, value);
		const shown = spec.show?.(value) ?? type.show?.(value, spec) ?? (typeof value === 'object' ? JSON.stringify(value) : String(value));
		return type.isProse && viewer !== undefined ? writtenInNames(this._director, shown, viewer) : shown;
	}

	/** What value `name` of thing `id` may be, as a refusal says it: `0 to 10`. None where it cannot be set. */
	public getTakes(id:string, name:string):string | undefined {
		const spec = this.getSpec(id, name);
		return spec && (spec.takes ?? this.typeOf(spec, this.get(id, name)).takes(spec));
	}

	/**
	 * `written` as value `name` of thing `id` takes it; else, for a text it does not read, what that text comes to as an
	 * expression `reader` evaluates (`Forge.heat + 2`). Prose `reader` wrote is kept in ids. None to refuse it.
	 */
	public read(id:string, name:string, written:JsonValue, reader?:string):JsonValue | undefined {
		const spec = this.getSpec(id, name);
		if (!spec) {
			return undefined;
		}
		const type = this.typeOf(spec, this.get(id, name));
		const read = this.parse(spec, type, written);
		if (read !== undefined || reader === undefined || typeof written !== 'string') {
			return type.isProse && reader !== undefined && typeof read === 'string' ? writtenInIDs(this._director, read, reader) : read;
		}
		const { value, error } = this._director.evaluate(reader, writtenInIDs(this._director, written, reader));
		const result = error ? undefined : scalarOf(value);
		return result === undefined ? undefined : this.parse(spec, type, result);
	}

	/**
	 * Value `name` of thing `id` set to `value` as its type reads it, as `by` did: kept by the library, or handed to the
	 * game's `setField`; else refused with why. A value it holds already changes nothing.
	 */
	public set(id:string, name:string, value:JsonValue, by:string):Made {
		const spec = this.getSpec(id, name);
		if (!spec) {
			return { ok: false, reason: this.get(id, name) === undefined ? (named) => `${named(id)} has no ${name}` : `${name} is read only` };
		}
		if (!this.isSettable(id, name)) {
			return { ok: false, reason: `${name} is read only` };
		}
		const now = this.get(id, name);
		const read = this.parse(spec, this.typeOf(spec, now), value);
		if (read === undefined) {
			return { ok: false, reason: `${name} takes ${this.getTakes(id, name)}` };
		}
		if (isEqual(read, now)) {
			return { ok: true };
		}
		if (this.isGameValue(id, name)) {
			const world = this._director.world!;
			return world.setField!(world.find(id)!, name, read, by);
		}
		const before = this._kept.get(id)?.get(name);
		this.keep(id, name, read);
		return { ok: true, undo: () => this.keep(id, name, before) };
	}

	/** Each value the library keeps on thing `id`, as it reads now, by name: what its watches read on it. None where it keeps none. */
	public getKept(id:string):{ readonly [name:string]:JsonValue } | undefined {
		const names = [...this._specs.get(id)?.keys() ?? []].filter((name) => !this.isGameValue(id, name));
		return names.length === 0 ? undefined : Object.fromEntries(names.map((name) => [name, this.get(id, name)!]));
	}

	/** The names of thing `id`'s values that may be set: the library's, then the game's. */
	public getSettableNames(id:string):string[] {
		const game = this._director.world?.setField ? Object.keys(this.gameSpecs(id) ?? {}) : [];
		return [...new Set([...this._specs.get(id)?.keys() ?? [], ...game])];
	}

	/** The things the library keeps a value called `name` on. */
	public getThingsWith(name:string):string[] {
		return [...this._specs].filter(([, specs]) => specs.has(name)).map(([id]) => id);
	}

	/** Each value set on a thing, by thing and name, for a save. */
	public toJSON():ThingValuesJSON {
		const json:ThingValuesJSON = {};
		this._kept.forEach((kept, id) => {
			json[id] = Object.fromEntries(kept);
		});
		return json;
	}

	/** The values set on things, from a save, in place of those set now; none: every value as it starts. */
	public load(json:JsonValue | undefined):void {
		this._kept.clear();
		for (const [id, kept] of Object.entries(isRecord(json) ? json : {})) {
			if (isRecord(kept)) {
				this._kept.set(id, new Map(Object.entries(kept).filter((entry):entry is [string, JsonValue] => entry[1] !== undefined)));
			}
		}
	}

	/** The type `spec` is, holding a value like `now`; throws for one there is none of. */
	private typeOf(spec:ValueSpec, now:JsonValue | undefined):ValueType {
		const name = inferType(spec, now);
		const type = this._types.get(name);
		if (!type) {
			throw new Error(`ArcDirector: no value type '${name}' (withValueTypes)`);
		}
		return type;
	}

	/** `written` as `spec` of `type` takes it, a number kept to {@link DECIMALS}; its own `parse` reads what is not a list or a map. */
	private parse(spec:ValueSpec, type:ValueType, written:JsonValue):JsonValue | undefined {
		const read = spec.parse && typeof written !== 'object' ? spec.parse(String(written)) : type.parse(written, spec);
		return typeof read === 'number' ? round(read, DECIMALS) : read;
	}

	/** Whether thing `id` already has a value `name` of the game's, its health, or one watches read on every thing. */
	private isTaken(id:string, name:string):boolean {
		const world = this._director.world;
		const body = world?.find(id);
		const health = body === undefined ? undefined : world?.getHealth?.(body);
		return THING_WORDS.includes(name) || (health !== undefined && (name === 'hp' || name === 'maxHP'))
			|| this.isGameValue(id, name);
	}

	/** Thing `id`'s values of the game's, as everyone may know them. */
	private gameFields(id:string):{ readonly [name:string]:JsonValue | undefined } | undefined {
		const world = this._director.world;
		const body = world?.getFields && world.find(id);
		return body === undefined ? undefined : world!.getFields!(body);
	}

	/** What thing `id`'s values of the game's may be set to (`getFieldSpecs`). */
	private gameSpecs(id:string):{ readonly [name:string]:ValueSpec } | undefined {
		const world = this._director.world;
		const body = world?.getFieldSpecs && world.find(id);
		return body === undefined ? undefined : world!.getFieldSpecs!(body);
	}

	/** Value `name` of `id` holds `value`, or nothing set where none. */
	private keep(id:string, name:string, value:JsonValue | undefined):void {
		if (value !== undefined) {
			getOrAdd(this._kept, id, () => new Map<string, JsonValue>()).set(name, value);
		}
		else {
			this._kept.get(id)?.delete(name);
		}
	}

	/** Value `name` of `id` declared as `spec` and holding `kept` again, or neither. */
	private restore(id:string, name:string, { spec, kept }:{ spec?:ValueSpec; kept?:JsonValue }):void {
		if (spec) {
			getOrAdd(this._specs, id, () => new Map<string, ValueSpec>()).set(name, spec);
		}
		else {
			this._specs.get(id)?.delete(name);
		}
		this.keep(id, name, kept);
	}
}

/** `text` with each word `writer`'s mind knows someone by written as that one's id: prose a mind wrote, kept so. */
export function writtenInIDs<TEntity>(director:ArcDirector<TEntity>, text:string, writer:string):string {
	const names = internalsOf(director).runners.rows.get(writer)?.runner.mind?.persona.names;
	return names ? showTextWithIDs(parseTextWithIDs(text, (word) => names.idOf(word))) : text;
}

/** Prose kept in ids ({@link writtenInIDs}) with each id the world finds written as `viewer`'s mind names it. */
export function writtenInNames<TEntity>(director:ArcDirector<TEntity>, text:string, viewer:string):string {
	const world = director.world;
	const mind = internalsOf(director).runners.rows.get(viewer)?.runner.mind;
	return world && mind ? showTextWithIDs(parseTextWithIDs(text, (word) => (world.find(word) === undefined ? undefined : word)), (id) => mind.nameOf(id)) : text;
}

/** Why a mind may not work a panel on the screen (whose values no thing holds) by a step of its own. */
export function screenOnly(panel:string):string {
	return `${panel} is a panel on the screen: only whoever sees it works it`;
}
