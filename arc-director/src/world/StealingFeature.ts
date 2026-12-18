import type { Character } from '../character/Character.js';
import type { ArcResult } from '../arc/arc-types.js';
import type { VerbDef } from '../arc/stock-verbs.js';
import type { Kit } from '../character/character-types.js';
import type { ArcDirector } from '../director/ArcDirector.js';
import type { VerbArgs, RunnerCall } from '../director/director-types.js';
import { Feature } from '../director/Feature.js';
import { internalsOf } from '../internals.js';
import { defined } from '../utils/collections.js';
import type { WorldVerbTools } from './world-verbs.js';

/** `steal(item, from)`: its args and help. */
export const STEAL_VERB_DEF = { args: { item: 'id', from: 'id' }, help: 'goes to them first', impact: 0.8 } as const satisfies VerbDef;

/** `kit`, granting `steal` too. */
function withSteal(kit:Kit):Kit {
	return kit.verbs.includes('steal') ? kit : { ...kit, verbs: [...kit.verbs, 'steal'] };
}

/** What `withStealing` takes. */
export interface StealingOptions {
	/**
	 * How long a theft goes on in watches' `events` (`MindEvent.lasts`): `Infinity` till the game ends it
	 * (`ArcDirector.endEvents`). Default: over once each mind has read it.
	 */
	lasts?:number;
}

/**
 * Stealing (`withStealing()`): the stock `steal(item, from)` verb, which the default kit set so far grants too (set
 * by `withRPG` or `withDefaultKit` before it). It runs as `pick_up` does, from a character: it takes `item` if it
 * may (`canPickUp`; by default, what it sees on them, and by default one with `steal` sees what others carry within
 * its `getReach(me, 'steal')`, `Bram (carrying: Purse, Bread)`: `canSeeInventoryOf`) and the game allows the move
 * (`validateTransfer`, which sees `verb: 'steal'`), goes to them, makes the move, and every mind hears of the theft
 * (a `Theft` event, `events.filter("theft")`, about the thief first and where the thief is). Needs the world's
 * `transfers`; a host handler of its own wins.
 */
export class StealingFeature<TEntity = unknown> extends Feature<TEntity> {
	private _options:StealingOptions = {};

	/** Set `options`; one handed over as undefined keeps what it was. */
	public configure(options:StealingOptions):this {
		this._options = { ...this._options, ...defined(options) };
		return this;
	}

	public override install():void {
		const director = this.director.withVerbs((v) => v.add('steal', STEAL_VERB_DEF));
		internalsOf(director).worldVerbs.add('steal', (tools) => (call) => this.steal(call as RunnerCall<TEntity, Character<TEntity>, VerbArgs<typeof STEAL_VERB_DEF.args>>, tools));
		const kit = director.defaultKit;
		if (kit) {
			director.withDefaultKit(typeof kit === 'function' ? (body) => withSteal(kit(body)) : withSteal(kit));
		}
	}

	/** `steal(item, from)`, as `pick_up` from a character, heard of by every mind. */
	private async steal(call:RunnerCall<TEntity, Character<TEntity>, VerbArgs<typeof STEAL_VERB_DEF.args>>, { fail, failed, resolveCharacter, take }:WorldVerbTools<TEntity>):Promise<ArcResult> {
		const { item, from } = call.args;
		const found = resolveCharacter(call, from);
		if (failed(found)) {
			return found;
		}
		if (found.target === found.character) {
			return fail('steal', 'cannot steal from yourself');
		}
		const taken = await take(call, item, from, found, (name) => `you see no ${item} on ${name(from)}`);
		if (taken) {
			return taken;
		}
		const { lasts } = this._options;
		this.director.pushEvent({ kind: 'Theft', text: (who) => `${who(call.runner.id)} stole ${item} from ${who(from)}`, who: [call.runner.id, from], tags: ['theft', item], major: true, ...lasts === undefined ? {} : { lasts } });
		return { status: 'ok', verb: 'steal', reason: (name) => `stole ${item} from ${name(from)}` };
	}

}

declare module '../director/ArcDirector.js' {
	interface ArcDirector<TEntity> {
		/** {@link StealingFeature}: `withRPG(host).withStealing({ lasts: Infinity })`. */
		withStealing(options?:StealingOptions):this;
		getStealing():StealingFeature<TEntity> | undefined;
	}
}
export function withStealing<TEntity>(this:ArcDirector<TEntity>, options:StealingOptions = {}):ArcDirector<TEntity> {
	return this.configureFeature(StealingFeature<TEntity>, () => new StealingFeature<TEntity>(), (stealing) => stealing.configure(options));
}
