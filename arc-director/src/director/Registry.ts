/**
 * Things by name, in the order added: a director's tools (`withTools`) and senses (`withSenses`). The same name again
 * replaces the one there, in its place. Those `order` names keep that order among themselves whenever each is added.
 */
export class Registry<T> {
	private readonly _all:{ [key:string]:T } = {};
	private readonly _changed:()=>void;
	private readonly _order:readonly string[];

	/** `changed` hears every change. */
	constructor(changed:()=>void = () => undefined, order:readonly string[] = []) {
		this._changed = changed;
		this._order = order;
	}

	/** Every one by name, live: one added or removed later shows here too. */
	public get all():{ readonly [key:string]:T } {
		return this._all;
	}

	public add(name:string, item:T):this {
		const rank = this._order.indexOf(name);
		const before = this.has(name) || rank < 0 ? undefined : Object.keys(this._all).find((key) => this._order.indexOf(key) > rank);
		this._all[name] = item;
		if (before !== undefined) {
			// Every key from `before` on goes after it again, so it stands in its place.
			for (const key of Object.keys(this._all).slice(Object.keys(this._all).indexOf(before), -1)) {
				const moved = this._all[key];
				delete this._all[key];
				this._all[key] = moved;
			}
		}
		this._changed();
		return this;
	}

	public remove(...names:string[]):this {
		for (const name of names) {
			delete this._all[name];
		}
		this._changed();
		return this;
	}

	public get(name:string):T | undefined {
		return this.has(name) ? this._all[name] : undefined;
	}

	public has(name:string):boolean {
		return Object.hasOwn(this._all, name);
	}
}
