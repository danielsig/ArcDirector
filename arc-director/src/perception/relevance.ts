import { mapArgs, type Arc } from '../arc/arc-types.js';
import type { VerbRegistry } from '../arc/stock-verbs.js';
import { mapExpr } from '../mind/ids.js';
import { wordKey } from '../text.js';
import type { Vec } from '../world/world-types.js';
import type { SeenObject } from './perception-types.js';
import { DEFAULT_SIGHT } from './sight.js';

/**
 * Why a mind keeps a thing in view when its sight is cut to a limit (`withSight({ limit })`), lowest to highest as
 * {@link SIGHT_RELEVANCE} weighs them. A game adds its own (`SightFeature.drawAttention`) and weighs every one
 * (`withSight({ relevance })`).
 */
export const SightReason = {
	/** Its kind was shown the round before. */
	Seen: 'seen',
	/** Built on by the one looking: a thing it put controls on (`Feature.getMaker`). It is no thing asked after. */
	Built: 'built',
	/** Named by an Arc the mind wrote lately, whether its steps ran, failed or wait. */
	InArc: 'in_arc',
	/** Straight ahead of the one looking. */
	LookedAt: 'looked_at',
	/** Named in its goals or the last line it heard, by name, kind or tag. */
	Mentioned: 'mentioned',
	/** Asked after: `find`, `observe`, or a sight focus, times how well it fits. */
	Asked: 'asked',
	/** Among the nearest to the one looking (`withSight({ near })`). */
	Near: 'near',
	/** A character, or what everyone sees (`always`): above what is near, so clutter never hides who is about. */
	Prominent: 'prominent',
} as const;
export type SightReason = (typeof SightReason)[keyof typeof SightReason] | (string & {});

/** How much each reason weighs where `withSight({ relevance })` says nothing; 0 turns one off. */
export const SIGHT_RELEVANCE:{ readonly [reason:string]:number } = { seen: 1, built: 3, in_arc: 3, looked_at: 4, mentioned: 4, asked: 5, near: 6, prominent: 7 };

/** Which things count as near the one looking: the nearest `most` within `within` paces. */
export interface SightNear {
	within:number;
	most:number;
}

export const DEFAULT_SIGHT_NEAR:SightNear = { within: DEFAULT_SIGHT.nearWithin, most: 8 };
/** What a reason is worth each round after it arose, times its weight the round before. */
export const DEFAULT_SIGHT_FADE = 0.8;
/** The most of a sight limit one kind of thing takes. */
export const DEFAULT_KIND_SHARE = 0.5;

/** What sort of thing `o` is: its `kind`, else its id without its number (`Oak3` is `Oak`). */
export function kindOf(o:Pick<SeenObject, 'id' | 'kind'>):string {
	return o.kind ?? stemOf(o.id);
}

function stemOf(id:string):string {
	return id.replace(/\d+$/, '') || id;
}

/** `word` as it is matched: its words run together, lowercase, less a plural's `s` (`Barrels` is `barrel`, `Boxes` `box`). */
function keyOf(word:string):string {
	return wordKey(word).replace(/(?<=(?:s|x|z|ch|sh))es$|(?<=[^s])s$/, '');
}

/** Whether `a` and `b` name one kind, however cased, run together or plural: `Trees` and `tree`. */
export function isSameKind(a:string, b:string):boolean {
	return keyOf(a) === keyOf(b);
}

/** Every word the args of `arc` hold, as a name or in an expression; never prose. */
export function wordsInArc(arc:Arc, verbs:VerbRegistry):string[] {
	return wordsIn((note) => mapArgs(arc, verbs, (text, kind) => (kind === 'text' ? text : kind === 'watch' || kind === 'expr' ? mapExpr(text, note) : note(text))));
}

/** Every name and string `expr` holds. */
export function wordsInExpr(expr:string):string[] {
	return wordsIn((note) => mapExpr(expr, note));
}

/** The words `read` hands its `note`, each once. */
function wordsIn(read:(note:(word:string)=>string)=>unknown):string[] {
	const words = new Set<string>();
	read((word) => {
		words.add(word);
		return word;
	});
	return [...words];
}

/** One reason given a word: the round it arose in, and the thing it was asked near, if any. */
interface Note {
	key:string;
	reason:SightReason;
	round:number;
	near?:Vec;
}

/** Rounds after which a note is dropped: by then it has faded to nothing that counts. */
const KEPT_ROUNDS = 12;

/**
 * What one mind's sight has attended to, round by round, so its reasons fade as it thinks on: a round is one look as it
 * thinks, tool rounds and repairs aside. Not saved: it forgets within a few thoughts anyway.
 */
export class SightLedger {
	private _round = 0;
	private _notes:Note[] = [];
	private _arc:Arc | undefined;
	/** The words of the newest Arc it wrote. */
	private _arcWords:readonly string[] = [];
	/** The ids shown and the kinds of them, and the things cut, in the last round. */
	public shown:ReadonlySet<string> = new Set();
	public shownKinds:ReadonlySet<string> = new Set();
	public cut:readonly SeenObject[] = [];

	public get round():number {
		return this._round;
	}

	/** The words of the newest Arc it wrote: what the things kept of a kind are kept near. */
	public get arcWords():readonly string[] {
		return this._arcWords;
	}

	/** A new round; `arc`, the newest Arc the mind wrote, gives `in_arc` once, as it is new. */
	public begin(arc:Arc | undefined, verbs:VerbRegistry):void {
		this._round += 1;
		this._notes = this._notes.filter((n) => this._round - n.round <= KEPT_ROUNDS);
		if (arc && arc !== this._arc) {
			this._arc = arc;
			this._arcWords = wordsInArc(arc, verbs);
			this.note(this._arcWords, SightReason.InArc);
		}
	}

	/** `reason` for whatever `words` name, by id, kind or tag, as of this round; asked `near` a point, kept near it. */
	public note(words:readonly string[], reason:SightReason, near?:Vec):void {
		for (const word of new Set(words.map(keyOf))) {
			this._notes = this._notes.filter((n) => n.key !== word || n.reason !== reason);
			this._notes.push({ key: word, reason, round: this._round, ...near ? { near } : {} });
		}
	}

	/** The notes that name `o`, by its id, kind, id without its number, or a tag. */
	private notesOf(o:Pick<SeenObject, 'id' | 'kind' | 'tags'>):Note[] {
		const keys = new Set([o.id, kindOf(o), stemOf(o.id), ...o.tags].map(keyOf));
		return this._notes.filter((n) => keys.has(n.key));
	}

	/** Its heaviest reason for `o`, each worth its weight times `fade` for each round since it arose. */
	public scoreOf(o:Pick<SeenObject, 'id' | 'kind' | 'tags'>, weights:{ readonly [reason:string]:number }, fade:number):number {
		return Math.max(0, ...this.notesOf(o).map((n) => (weights[n.reason] ?? 0) * fade ** (this._round - n.round)));
	}

	/** Where `o` was last asked near, while that is noted. */
	public nearOf(o:Pick<SeenObject, 'id' | 'kind' | 'tags'>):Vec | undefined {
		return this.notesOf(o).filter((n) => n.near).at(-1)?.near;
	}
}
