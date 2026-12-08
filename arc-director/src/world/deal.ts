import type { NamingText } from '../character/text-with-ids.js';
import type { CountMap } from '../arc/arc-types.js';
import type { ArcRunner } from '../character/arc-runner.js';
import type { ArcDirector } from '../director/ArcDirector.js';
import { internalsOf } from '../internals.js';
import { moveOfRow } from '../perception/carrying.js';
import type { Outcome, Transfer } from './world-types.js';

/**
 * The deal a move is part of, as `validateTransfer` sees it from that move. The world, this move and `pending` add
 * up to the deal done, so a rule on what someone ends up with counts `receiving` and `leaving` and never counts a move
 * twice.
 */
export class Deal<TEntity> {
	private readonly _moves:readonly Transfer<TEntity>[];
	private readonly _at:number;
	private readonly _dryRun:boolean;
	private _pending:readonly Transfer<TEntity>[] | undefined;
	private readonly _leaving = new Map<TEntity, readonly Transfer<TEntity>[]>();
	private readonly _receiving = new Map<TEntity, readonly Transfer<TEntity>[]>();

	/** `moves[at]` is the move being checked. */
	constructor(moves:readonly Transfer<TEntity>[], at:number, dryRun:boolean) {
		this._moves = moves;
		this._at = at;
		this._dryRun = dryRun;
	}

	/** Only a check: nothing in this deal will move now, as when an offer is posted. `transfer` is not called. */
	public get dryRun():boolean {
		return this._dryRun;
	}

	/** The other moves the world does not hold yet: those after this one, or in a dry run all of them. */
	public get pending():readonly Transfer<TEntity>[] {
		this._pending ??= this._dryRun
			? this._moves.filter((move, i) => i !== this._at)
			: this._moves.slice(this._at + 1);
		return this._pending;
	}

	/** The moves already made, which the world holds now. None in a dry run. */
	public get done():readonly Transfer<TEntity>[] {
		return this._dryRun ? [] : this._moves.slice(0, this._at);
	}

	/** What `holder` still hands away in this deal. */
	public leaving(holder:TEntity):readonly Transfer<TEntity>[] {
		return cached(this._leaving, holder, () => this.pending.filter((move) => move.from === holder));
	}

	/** What `holder` still receives in this deal. */
	public receiving(holder:TEntity):readonly Transfer<TEntity>[] {
		return cached(this._receiving, holder, () => this.pending.filter((move) => move.to === holder));
	}
}

function cached<K, V>(map:Map<K, V>, key:K, make:()=>V):V {
	let value = map.get(key);
	if (value === undefined) {
		value = make();
		map.set(key, value);
	}
	return value;
}

/** Why `moves[at]` may not happen in its deal: a feature's reason (`Feature.refusesTransfer`), else the game's (`validateTransfer`). */
function refusal<TCtx, TEntity>(director:ArcDirector<TCtx, TEntity>, moves:readonly Transfer<TEntity>[], at:number, dryRun:boolean):NamingText | undefined {
	const deal = new Deal(moves, at, dryRun);
	for (const feature of internalsOf(director).features) {
		const reason = feature.refusesTransfer(moves[at], deal as Deal<unknown>);
		if (reason) {
			return reason;
		}
	}
	return director.world?.transfers?.validateTransfer?.(moves[at], deal);
}

/** Why `moves` could not happen as they stand, or nothing: each one checked against the world now, moving none. */
export function checkDeal<TCtx, TEntity>(director:ArcDirector<TCtx, TEntity>, moves:readonly Transfer<TEntity>[]):NamingText | undefined {
	for (let i = 0; i < moves.length; i++) {
		const reason = refusal(director, moves, i, true);
		if (reason) {
			return reason;
		}
	}
	return undefined;
}

/**
 * `moves`, whole or not at all, in `director`'s world: each is checked (a feature's rules, then the game's) and then
 * made, so it is checked against the world the moves before it left. A refusal or an error takes back every move made,
 * last first; an error is thrown on after that. Settled, every feature hears of it (`Feature.dealSettled`).
 */
export function settleDeal<TCtx, TEntity>(director:ArcDirector<TCtx, TEntity>, moves:readonly Transfer<TEntity>[]):Outcome {
	const world = director.world!;
	const undo:Array<()=>void> = [];
	const rollBack = ():void => {
		for (const step of undo.reverse()) {
			step();
		}
	};
	try {
		for (let i = 0; i < moves.length; i++) {
			const reason = refusal(director, moves, i, false);
			if (reason) {
				rollBack();
				return { ok: false, reason };
			}
			undo.push(world.transfers!.transfer(moves[i]));
		}
	}
	catch (err) {
		rollBack();
		throw err;
	}
	internalsOf(director).features.forEach((feature) => feature.dealSettled(moves));
	return { ok: true };
}

/**
 * Each `transfer(from=Sheriff, to=Player, give={"gold":100})`, by id, made at once, as an offer accepted the moment it
 * is made: whole or not at all, refused only by the game's `validateTransfer` (no such gold, the payer locked in a
 * dungeon). A null `from` or `to` is nothing: the thing is made, or deleted. Written by `by`, each thing is the row of
 * `from`'s that its mind is shown under that name (`WorldVerbsFeature.rowOf`), else by type.
 */
export function pay<TCtx, TEntity>(director:ArcDirector<TCtx, TEntity>, transfers:readonly { from:string | null; to:string | null; give:CountMap }[], by?:ArcRunner<TCtx>):Outcome {
	const world = director.world;
	if (!world?.transfers) {
		return { ok: false, reason: 'this world moves nothing (no withWorld transfers)' };
	}
	const moves:Transfer<TEntity>[] = [];
	for (const { from, to, give } of transfers) {
		const [holder, receiver] = [from === null ? null : world.find(from), to === null ? null : world.find(to)];
		if (holder === undefined || receiver === undefined) {
			return { ok: false, reason: (name) => `there is no ${name((holder === undefined ? from : to)!)}` };
		}
		moves.push(...Object.entries(give).map(([thing, quantity]) => moveOfRow(by && from !== null ? internalsOf(director).worldVerbs.rowOf(by, thing, from) : undefined, thing, { verb: 'transfer', quantity, from: holder, to: receiver })));
	}
	return settleDeal(director, moves);
}
