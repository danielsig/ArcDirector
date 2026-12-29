import type { ArcRunner } from '../character/arc-runner.js';
import { Gamemaster } from '../character/Gamemaster.js';
import { QuestsFeature } from '../character/QuestsFeature.js';
import type { ArcDirector } from '../director/ArcDirector.js';
import { Feature } from '../director/Feature.js';
import { poseOf } from './lookup.js';
import { findRoute, memoWorld, pointGoal } from './route.js';
import { wayBlocked } from './geometry-kernels.js';
import { defined, groupBy } from '../utils/collections.js';
import { WorldbuildingFeature } from './WorldbuildingFeature.js';

/** Most places one note names. */
const PLACES_TOLD = 3;

/** Someone with no way to a place they must reach. */
interface Cut {
	who:string;
	to:string;
}

/** What `withReachability` takes. */
export interface ReachabilityOptions<TEntity = unknown> {
	/** Who must have a way into every place, by id: its passages are asked as its own. Default: whom the builder looks from, else the builder. */
	walker?:(builder:ArcRunner<TEntity>)=>string | undefined;
	/** Whether the place with a size called `place` must have a way into it: one it rejects is not asked of (a place the sea drowned). Default: every one. */
	mustReach?:(place:string)=>boolean;
}

/**
 * Whether what a builder built leaves a way into every place with a size (`WorldbuildingFeature.getSizedPlaces`: houses,
 * rooms, dug ground), and each open quest's holder a way to what its watches name (`QuestsFeature.getTargets`), asked once
 * its building is at rest ({@link Feature.buildEnded}). One it cut off, the builder is told in a line that wakes it, once
 * while it stays cut off; nothing is taken back, since one more door mends it. A way a lock
 * bars is a way: a key is play.
 */
export class ReachabilityFeature<TEntity = unknown> extends Feature<TEntity> {
	private _options:ReachabilityOptions<TEntity> = {};
	/** The places it told each builder were cut off, and still are, by the builder's id. */
	private readonly _told = new Map<string, Set<string>>();

	/** Merges `options` over those it has. */
	public configure(options:ReachabilityOptions<TEntity>):this {
		this._options = { ...this._options, ...defined(options) };
		return this;
	}

	public override buildEnded(builder:ArcRunner<TEntity>):void {
		const world = this.director.world;
		if (!world?.routes) {
			return;
		}
		const cut = [...this.placesCut(builder), ...this.questsCut()];
		const key = ({ who, to }:Cut):string => `${who} ${to}`;
		const told = this._told.get(builder.id) ?? new Set<string>();
		const news = cut.filter((c) => !told.has(key(c))).slice(0, PLACES_TOLD);
		// Those it has not told yet wait for a later note.
		const still = new Set([...cut.filter((c) => told.has(key(c))), ...news].map(key));
		this._told.set(builder.id, still);
		if (news.length > 0) {
			const byWho = groupBy(news, (c) => c.who);
			builder.tell({ kind: 'no_way', key: 'no_way', major: true, text: (name) => [...byWho].map(([who, cuts]) => `${name(who)} has no way to ${cuts.map((c) => name(c.to)).join(', ')}`).join('; ') });
		}
	}

	/** The places with a size that its walker has no way into. */
	private placesCut(builder:ArcRunner<TEntity>):Cut[] {
		const world = this.director.world!;
		const id = this._options.walker ? this._options.walker(builder) : (builder instanceof Gamemaster ? builder.vantage : undefined) ?? builder.id;
		const who = id === undefined ? undefined : world.find(id);
		const from = id === undefined ? undefined : poseOf(world, id)?.point;
		if (who === undefined || !from) {
			return [];
		}
		const routes = memoWorld(world.routes!);
		const places = (this.director.getFeature(WorldbuildingFeature)?.getSizedPlaces() ?? []).filter((place) => this._options.mustReach?.(place.id) ?? true);
		return places.filter(({ place }) => {
			const route = findRoute(routes, who, from, pointGoal(place.point, Math.min(place.width, place.depth) / 2));
			return 'blockers' in route && route.blockers.length === 0;
		}).map((place) => ({ who: id!, to: place.id }));
	}

	/** The things each open quest's watches name that its first holder has no way to. */
	private questsCut():Cut[] {
		const quests = this.director.getFeature(QuestsFeature);
		return (quests?.quests ?? []).filter((quest) => !quest.ended && quest.holders.length > 0).flatMap((quest) => {
			const who = quest.holders[0];
			const targets = quests!.getTargets(quest);
			return wayBlocked(this.director.world!, who, targets).flatMap((why, i) => (why === '' ? [{ who, to: targets[i] }] : []));
		});
	}
}

declare module '../director/ArcDirector.js' {
	interface ArcDirector<TEntity> {
		/** {@link ReachabilityFeature}, with `withWorldbuilding`: a builder is told what its building cut off. */
		withReachability(options?:ReachabilityOptions<TEntity>):this;
		getReachability():ReachabilityFeature<TEntity> | undefined;
	}
}
export function withReachability<TEntity>(this:ArcDirector<TEntity>, options:ReachabilityOptions<TEntity> = {}):ArcDirector<TEntity> {
	return this.configureFeature(ReachabilityFeature<TEntity>, () => new ReachabilityFeature<TEntity>(), (feature) => feature.configure(options));
}
