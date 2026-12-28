import { seedAt, seeded, seedOf } from '../random.js';

/**
 * What a bench case is made of on one run: the people's given names it deals, and the one of a few values it picks.
 * Run `r` of a case at one seed is always the same form, another run or seed another, so every model meets the same
 * forms and a score made at one seed is checked at another.
 */
export interface Draw {
	/** A given name no other call of this draw gave. */
	name():string;
	/** One of `values`, three at most: the next one each run, so three runs play them all. */
	pick<T>(...values:T[]):T;
}

/** Given names a draw deals, from many lands; none is a thing, a kind, a verb or a case's character. */
export const DRAW_NAMES:readonly string[] = [
	'Amara', 'Bastian', 'Celeste', 'Darius', 'Elif', 'Farida', 'Gideon', 'Hana', 'Ivo', 'Jalen',
	'Keziah', 'Lior', 'Mireille', 'Nikolai', 'Orla', 'Paloma', 'Quentin', 'Rhea', 'Santiago', 'Tamsin',
	'Ulla', 'Viktor', 'Wanjiru', 'Xiomar', 'Yara', 'Zoltan', 'Aiko', 'Benedikt', 'Cosima', 'Dalia',
	'Emil', 'Freya', 'Gaspard', 'Hamid', 'Ilse', 'Jun', 'Kalinda', 'Lucan', 'Marisa', 'Nadia',
	'Oskar', 'Priya', 'Rafferty', 'Sunniva', 'Tobias', 'Uriel', 'Valentina', 'Wiebke', 'Yusuf', 'Zora',
	'Anouk', 'Bodhi', 'Chiara', 'Dmitri', 'Esme', 'Fintan', 'Giulia', 'Hiro', 'Imani', 'Juno',
];

/** The draw of one run: names dealt from {@link DRAW_NAMES} in a shuffled order, and picks by the run. */
export class CaseDraw implements Draw {
	/** The most values one {@link pick} chose from: how many runs play every form. */
	public widest = 1;
	private readonly _names:string[];
	private readonly _step:number;

	/** The draw of case `id`'s run `run` at `seed`. */
	constructor(id:string, seed:number, run:number) {
		const random = seeded(seedAt(seedOf(id), seed, run));
		this._names = [...DRAW_NAMES];
		for (let i = this._names.length - 1; i > 0; i--) {
			const j = Math.floor(random() * (i + 1));
			[this._names[i], this._names[j]] = [this._names[j], this._names[i]];
		}
		this._step = seed + run;
	}

	public name():string {
		const name = this._names.pop();
		if (name === undefined) {
			throw new Error(`a draw holds ${DRAW_NAMES.length} names; number a crowd by kind instead`);
		}
		return name;
	}

	public pick<T>(...values:T[]):T {
		if (values.length === 0 || values.length > 3) {
			throw new Error(`pick takes one to three values, not ${values.length}`);
		}
		this.widest = Math.max(this.widest, values.length);
		return values[this._step % values.length];
	}
}
