import { isRecord, readList, type JsonValue } from '../json.js';

/** What changed since the last commit, by the host's own keys (a tile, a thing's id); `null` is not there. */
export interface Changes {
	readonly [key:string]:{ before:JsonValue; after:JsonValue };
}

/** Keys set to values, as a reset hands them to the host (`null`: gone). */
export interface MapValues {
	readonly [key:string]:JsonValue;
}

/** One commit: each key whose value differs from before its first change, written out, and the newest build step and what was done when it was made. */
interface Commit {
	keys:Map<string, string>;
	/** The serial of the newest build step made by then; 0 for none. */
	step:number;
	/** What its steps did, as a builder's conversation says it. */
	acts:readonly string[];
}

/** A save's part of a {@link MapHistory}. */
export interface MapHistoryJSON {
	/** The value each key had before it first changed, written out. */
	base:{ [key:string]:string };
	commits:{ number:number; keys:{ [key:string]:string }; step:number; acts:string[] }[];
	/** The number the next commit gets. */
	next:number;
	/** Whether a commit has gone for the kept number. */
	isTrimmed:boolean;
}

/**
 * The map's history, as a version control system keeps one: each commit is which key has which value, kept once by the
 * value written out and shared with the commits that did not change it. A key's value before its first change is what
 * every earlier commit had, and a commit keeps only the keys that differ from it, so a thing made and taken away again is
 * forgotten. Going back to a commit gives the keys that differ from now, with the values they had then.
 * Each commit stands alone, so dropping the oldest drops what only it held.
 */
export class MapHistory {
	private _base = new Map<string, string>();
	private _commits = new Map<number, Commit>();
	private _next = 1;
	/** Whether a commit has gone for the kept number, so the map before the first commit is no longer known. */
	private _isTrimmed = false;
	/** How many commits it keeps; the oldest past it go with the next commit. */
	public kept:number;

	constructor(kept:number) {
		this.kept = kept;
	}

	/** Commits kept, by number, oldest first. */
	public get numbers():number[] {
		return [...this._commits.keys()];
	}

	/** One row per commit kept, only the commits after `after`: `3: made Wall1, Wall2`. */
	public rows(after = 0):string[] {
		return [...this._commits].filter(([number]) => number > after).map(([number, commit]) => `${number}: ${commit.acts.join(', ') || 'no build step'}`);
	}

	/** Keeps `changes` as a new commit, made when build step `step` was the newest, after `acts`; the oldest past the kept number go. */
	public commit(changes:Changes, step:number, acts:readonly string[]):number {
		const last = [...this._commits.values()].at(-1);
		const keys = new Map(last?.keys);
		for (const [key, { before, after }] of Object.entries(changes)) {
			if (!keys.has(key) && !this._base.has(key)) {
				this._base.set(key, JSON.stringify(before));
			}
			const written = JSON.stringify(after);
			if (written === this._base.get(key)) {
				keys.delete(key);
			}
			else {
				keys.set(key, written);
			}
		}
		const number = this._next++;
		this._commits.set(number, { keys, step, acts: [...acts] });
		for (const old of this.numbers.slice(0, Math.max(0, this._commits.size - this.kept))) {
			this._commits.delete(old);
			this._isTrimmed = true;
		}
		// A key no commit holds is as it was before its first change in all of them.
		const held = new Set([...this._commits.values()].flatMap((one) => [...one.keys.keys()]));
		for (const key of [...this._base.keys()].filter((one) => !held.has(one))) {
			this._base.delete(key);
		}
		return number;
	}

	/** The serial of the newest build step at commit `number`, or undefined when it is not kept. */
	public stepAt(number:number):number | undefined {
		return this.commitAt(number)?.step;
	}

	/** Commit `number`, kept; commit 0 is the map before the first, while every commit since is kept. */
	private commitAt(number:number):Commit | undefined {
		return number === 0 && !this._isTrimmed ? { keys: new Map(), step: 0, acts: [] } : this._commits.get(number);
	}

	/**
	 * What to set to go back to commit `number` from the last (0: before the first): each key whose value differs, as it
	 * was then. Undefined when that commit is not kept.
	 */
	public valuesAt(number:number):MapValues | undefined {
		const then = this.commitAt(number);
		const now = [...this._commits.values()].at(-1);
		if (!then || !now) {
			return undefined;
		}
		const valueOf = (commit:Commit, key:string):string => commit.keys.get(key) ?? this._base.get(key) ?? 'null';
		const keys = new Set([...then.keys.keys(), ...now.keys.keys()]);
		return Object.fromEntries([...keys].filter((key) => valueOf(then, key) !== valueOf(now, key)).map((key) => [key, JSON.parse(valueOf(then, key)) as JsonValue]));
	}

	/** Drops every commit after `number`: what a reset to it undid. */
	public dropAfter(number:number):void {
		for (const later of this.numbers.filter((one) => one > number)) {
			this._commits.delete(later);
		}
	}

	public toJSON():MapHistoryJSON {
		return {
			base: Object.fromEntries(this._base),
			commits: [...this._commits].map(([number, { keys, step, acts }]) => ({ number, keys: Object.fromEntries(keys), step, acts: [...acts] })),
			next: this._next,
			isTrimmed: this._isTrimmed,
		};
	}

	/** A saved history, kept to `kept` commits. */
	public static fromJSON(json:unknown, kept:number):MapHistory {
		const history = new MapHistory(kept);
		if (!isRecord(json)) {
			return history;
		}
		const strings = (v:unknown):Map<string, string> => new Map(isRecord(v) ? Object.entries(v).filter((e):e is [string, string] => typeof e[1] === 'string') : []);
		history._base = strings(json.base);
		for (const commit of readList(json.commits, isRecord)) {
			if (typeof commit.number === 'number' && typeof commit.step === 'number') {
				history._commits.set(commit.number, { keys: strings(commit.keys), step: commit.step, acts: readList(commit.acts, (a):a is string => typeof a === 'string') });
			}
		}
		history._next = typeof json.next === 'number' ? json.next : history._commits.size + 1;
		history._isTrimmed = json.isTrimmed === true;
		return history;
	}
}
