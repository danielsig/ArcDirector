import type { ArcRunner } from '../character/arc-runner.js';
import { Character } from '../character/Character.js';
import type { KitSource } from '../character/character-types.js';
import { Collective } from '../collective/Collective.js';
import type { ArcDirector } from '../director/ArcDirector.js';
import { Feature, type FeatureTick, type WatchKernels } from '../director/Feature.js';
import { RTS } from './rts.js';
import type { RTSHost } from './rts-types.js';
import { STOCK_RTS_VERB_DEFS } from './rts-verbs.js';
import { uniq } from '../utils/collections.js';

/**
 * An RTS (`withRTS(host)`): its kinds as data and a few primitives, each acting once (`RTSHost`). Registers the stock RTS
 * verbs and runs them all: who does the work, routes, queues, supply, target picking, failure reasons. A unit or
 * building whose tags name a kind gets that kind's tags and verbs; a side's commander reads its stock, supply, queues
 * and grouped units in its prompt, and tunes its policies as dials (`withDials`). Movement needs `withWorld`.
 */
export class RTSFeature<TEntity = unknown> extends Feature<TEntity> {
	private _rts:RTS<TEntity> | undefined;

	constructor(private _host:RTSHost) {
		super();
	}

	/** Run on `host` from now on: added already, a new RTS on it, its verbs and policies registered again. */
	public configure(host:RTSHost):this {
		const was = this._host;
		this._host = host;
		if (host !== was && this.attached) {
			this.director.dials.remove(...Object.keys(was.policies ?? {}));
			this.install();
		}
		return this;
	}

	public override readonly order = 20;

	public override install():void {
		const director = this.director;
		const rts = new RTS<TEntity>(this._host, director);
		this._rts = rts;
		director.withVerbs((v) => {
			v.addAll(STOCK_RTS_VERB_DEFS);
			for (const [verb, handler] of Object.entries(rts.handlers())) {
				v.add(verb, { runner: Character, handler });
			}
			for (const [name, alias] of Object.entries({ ...rts.aliases(), ...rts.renamed() })) {
				v.addAlias(name, alias);
			}
		});
		const policies = Object.entries(this._host.policies ?? {});
		if (policies.length > 0) {
			director.withDials((d) => policies.forEach(([name, policy]) => d.add(name, rts.policyDial(policy))));
		}
	}

	/** By the first of its tags that names a kind, as a unit it trains has. */
	public override kindOf(tags:readonly string[] | undefined):{ tags:string[]; kit:KitSource<TEntity> } | undefined {
		const kind = tags?.find((tag) => this._rts?.spec(tag));
		return kind ? { tags: uniq([...tags!, ...this._rts!.tagsOf(kind)]), kit: this._rts!.kitOf(kind) } : undefined;
	}

	/** Its kinds, and whatever it describes: units, buildings, sites and nodes, though the world does not place them yet. */
	public override isKnown(name:string):boolean {
		return !!this._rts?.spec(name) || this._host.describe(name) !== undefined;
	}

	/** A side's commander reads its stock, supply and queues. */
	public override rosterStatus(collective:Collective<TEntity>):string | undefined {
		return this._rts?.status(collective.id);
	}

	/** Its side's numbers as watch bindings: a collective's own, or a character's collective's. */
	public override watchKernels(runner:ArcRunner<TEntity>):WatchKernels {
		const side = runner instanceof Character ? runner.collective?.id ?? runner.id : runner.id;
		return { bindings: this._rts!.bindings(side) };
	}

	public override beforeMoves({ dt }:FeatureTick):void {
		this._rts?.tick(dt);
	}
}

declare module '../director/ArcDirector.js' {
	interface ArcDirector<TEntity> {
		/** {@link RTSFeature}. */
		withRTS(host:RTSHost):this;
		getRTS():RTSFeature<TEntity> | undefined;
	}
}
export function withRTS<TEntity>(this:ArcDirector<TEntity>, host:RTSHost):ArcDirector<TEntity> {
	return this.configureFeature(RTSFeature<TEntity>, () => new RTSFeature<TEntity>(host), (rts) => rts.configure(host));
}
