import { writtenText, type NamingText } from '../character/text-with-ids.js';
import type { CountMap } from '../arc/arc-types.js';
import type { ArcRunner } from '../character/arc-runner.js';
import type { ArcDirector } from '../director/ArcDirector.js';
import { internalsOf } from '../internals.js';
import { moveOfRow } from '../perception/carrying.js';
import { getOrAdd } from '../utils/collections.js';
import { TransferKind, type Outcome, type Transfer } from './world-types.js';
import type { Made } from './worldbuilding-types.js';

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
		return getOrAdd(this._leaving, holder, () => this.pending.filter((move) => move.from === holder));
	}

	/** What `holder` still receives in this deal. */
	public receiving(holder:TEntity):readonly Transfer<TEntity>[] {
		return getOrAdd(this._receiving, holder, () => this.pending.filter((move) => move.to === holder));
	}
}

/** Throws where `move`'s `from` and `to` do not fit its kind ({@link TransferKind}): the code that built it is wrong. */
function checkKind(move:Transfer<unknown>):void {
	const kind = move.kind ?? TransferKind.Move;
	const [hasFrom, hasTo] = [move.from !== undefined, move.to !== undefined];
	const fits = kind === TransferKind.Make ? !hasFrom && hasTo : kind === TransferKind.Destroy ? hasFrom && !hasTo : hasFrom || hasTo;
	if (!fits) {
		throw new Error(`a ${kind} transfer of ${move.thing} ${hasFrom ? 'with' : 'without'} from and ${hasTo ? 'with' : 'without'} to`);
	}
}

/** Whether a feature keeps `thing` (`Feature.keepsThing`), not the world: the game is not asked about it. */
export function isKept<TEntity>(director:ArcDirector<TEntity>, thing:string):boolean {
	return internalsOf(director).features.some((feature) => feature.keepsThing(thing));
}

/**
 * Why `moves[at]` may not happen in its deal: a feature's reason (`Feature.refusesTransfer`), else the game's
 * (`validateTransfer`), unless a feature keeps its thing.
 */
function refusal<TEntity>(director:ArcDirector<TEntity>, moves:readonly Transfer<TEntity>[], at:number, dryRun:boolean):NamingText | undefined {
	checkKind(moves[at]);
	const deal = new Deal(moves, at, dryRun);
	return writtenText((name) => {
		for (const feature of internalsOf(director).features) {
			const reason = feature.refusesTransfer(moves[at], name, deal);
			if (reason) {
				return reason;
			}
		}
		return isKept(director, moves[at].thing) ? undefined : director.world?.transfers?.validateTransfer?.(moves[at], name, deal);
	});
}

/** Make `move`: the first feature that makes it does (`Feature.makesTransfer`), else the game; how to take it back. */
function make<TEntity>(director:ArcDirector<TEntity>, move:Transfer<TEntity>):()=>void {
	for (const feature of internalsOf(director).features) {
		const undo = feature.makesTransfer(move);
		if (undo) {
			return undo;
		}
	}
	return director.world!.transfers!.transfer(move);
}

/** Why `moves` could not happen as they stand, or nothing: each one checked against the world now, moving none. */
export function checkDeal<TEntity>(director:ArcDirector<TEntity>, moves:readonly Transfer<TEntity>[]):NamingText | undefined {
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
 * made, by the first feature that makes it (`Feature.makesTransfer`), else by the game, so it is checked against the
 * world the moves before it left. A refusal or an error takes back every move made, last first; an error is thrown on
 * after that. Settled, every feature hears of it (`Feature.dealSettled`), and its
 * `undo` takes back every move, last first.
 */
export function settleDeal<TEntity>(director:ArcDirector<TEntity>, moves:readonly Transfer<TEntity>[]):Made {
	const undo:Array<()=>void> = [];
	const rollBack = ():void => {
		for (const step of [...undo].reverse()) {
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
			undo.push(make(director, moves[i]));
		}
	}
	catch (err) {
		rollBack();
		throw err;
	}
	internalsOf(director).features.forEach((feature) => feature.dealSettled(moves));
	return { ok: true, undo: rollBack };
}

/**
 * The move of character `characterID` into `holderID`, or, with none, out of what holds it to the ground there
 * (`WorldTransfers.getHolder`), by `verb`: from what holds it now, else from where it stands. None where it is so
 * already, or it is gone.
 */
export function holderMove<TEntity>(director:ArcDirector<TEntity>, characterID:string, holderID:string | undefined, verb:string):Transfer<TEntity> | undefined {
	const world = director.world!;
	const now = world.transfers?.getHolder?.(characterID);
	const character = world.find(characterID);
	if (now === holderID || character === undefined) {
		return undefined;
	}
	return { verb, thing: characterID, from: (now === undefined ? undefined : world.find(now)) ?? character, to: holderID === undefined ? undefined : world.find(holderID) };
}

/**
 * Each `transfer(from=PersonA, to=Player, give={"ItemA":3})`, by id, made at once, as an offer accepted the moment it
 * is made: whole or not at all, refused only by the game's `validateTransfer` (no such gold, the payer locked in a
 * dungeon). A left-out `from` or `to` is nothing: the thing is made, or deleted. Written by `by`, each thing is the row of
 * `from`'s that its mind is shown under that name (`WorldVerbsFeature.rowOf`), else by type.
 */
export function pay<TEntity>(director:ArcDirector<TEntity>, transfers:readonly { from?:string; to?:string; give:CountMap }[], by?:ArcRunner<TEntity>):Outcome {
	const world = director.world;
	if (!world?.transfers) {
		return { ok: false, reason: 'this world moves nothing (no withWorld transfers)' };
	}
	const moves:Transfer<TEntity>[] = [];
	for (const { from, to, give } of transfers) {
		const [holder, receiver] = [from === undefined ? undefined : world.find(from), to === undefined ? undefined : world.find(to)];
		const missing = from !== undefined && holder === undefined ? from : to !== undefined && receiver === undefined ? to : undefined;
		if (missing !== undefined) {
			return { ok: false, reason: (name) => `there is no ${name(missing)}` };
		}
		const kind = holder === undefined ? TransferKind.Make : receiver === undefined ? TransferKind.Destroy : TransferKind.Move;
		moves.push(...Object.entries(give).map(([thing, quantity]) => moveOfRow(by && from !== undefined ? internalsOf(director).worldVerbs.rowOf(by, thing, from) : undefined, thing, { verb: 'transfer', kind, quantity, from: holder, to: receiver })));
	}
	return settleDeal(director, moves);
}

/** One item spenders have too few of between them: how many it takes, and how many they hold. */
export interface Shortage {
	item:string;
	count:number;
	has:number;
}

/**
 * What `spent` (by item type) uses up of what `holders` hold, as `getInventory` lists it, worn, loose or in a pack: of
 * each item, the first holder's rows of it, then the next holder's for what is still missing, and so on, each a
 * `Destroy` transfer of `verb` of that row (`itemID`) that {@link settleDeal} makes; and the items they are short of
 * between them, none where they cover it all. Without `getInventory`, its first holder holds enough, taken by type.
 */
export function usedUp<TEntity>(director:ArcDirector<TEntity>, holders:readonly string[], spent:CountMap, verb:string):{ moves:Transfer<TEntity>[]; short:Shortage[] } {
	const inventory = director.getInventory();
	const moves:Transfer<TEntity>[] = [];
	const short:Shortage[] = [];
	for (const [item, count] of Object.entries(spent)) {
		let missing = count;
		for (const [i, holder] of holders.entries()) {
			const from = director.world?.find(holder);
			const rows = inventory ? (inventory.rowsOf(holder) ?? []).filter((row) => row.type === item) : i === 0 ? [{ id: undefined, count }] : [];
			for (const row of from === undefined ? [] : rows) {
				const taken = Math.min(row.count ?? 1, missing);
				if (taken > 0) {
					moves.push({ verb, kind: TransferKind.Destroy, thing: item, quantity: taken, from, ...row.id === undefined ? {} : { itemID: row.id } });
					missing -= taken;
				}
			}
		}
		if (missing > 0) {
			short.push({ item, count, has: count - missing });
		}
	}
	return { moves, short };
}
