import type { ArcResult } from '../arc/arc-types.js';
import type { ArcRunner } from '../character/arc-runner.js';
import { Character } from '../character/Character.js';
import type { ArcDirector } from '../director/ArcDirector.js';
import { Feature } from '../director/Feature.js';
import type { VerbHandler } from '../director/director-types.js';
import { internalsOf } from '../internals.js';
import { heldRows, type ItemRow } from '../perception/carrying.js';
import type { SeenObject } from '../perception/perception-types.js';
import { madeOut } from '../perception/sight.js';
import { SightFeature } from '../perception/SightFeature.js';
import { edgeDistance, inLineOfSight, isFallen, poseOf, reachOf, reachTo } from './lookup.js';
import type { CrowdSettings, MoveOpts } from './mover.js';
import { groupGoal, noWayTo, pointGoal, type RouteGoal } from './route.js';
import { missingPart, worldVerbs, type WorldVerbTools } from './world-verbs.js';
import { RESERVED_TAGS, type HostWorld } from './world-types.js';
import { defined } from '../utils/collections.js';

/** What `withWorldVerbs` takes. */
export interface WorldVerbsOptions<TEntity = unknown> {
	/**
	 * How characters bound for the same character share it: a `line` to be served one at a time, a `ring` round it,
	 * or `none`, each going straight in. `withRPG` gives `ring`, with `line` for `offer` and `give`; without it,
	 * `none`. A character spec's `crowd` wins over this, and a move's own `crowd` over both.
	 */
	crowd?:CrowdSettings;
	/**
	 * Whether `character` walks near a group before `verb` acts on it (`VerbDef.groupArg`), given the ids of `targets`. Default:
	 * it walks. If not, it acts from where it stands, and `say` reaches whoever of them is in earshot. Asked on the fly, and
	 * more than once a step, so a program knows whether a line would take its body: keep it cheap and free of side effects.
	 */
	groupWalk?:(character:Character<TEntity>, verb:string, targets:readonly string[])=>boolean;
}

/**
 * What characters do in the game's world (`withWorld`), which every director has: the stock world verbs (`go_to`,
 * `pick_up`, `offer`, …) for the parts the world has, a host handler of the same name winning; how characters bound for
 * the same one share it; and the walk near a group that a verb aims at (`VerbDef.groupArg`). `withWorldVerbs({ crowd })`.
 */
export class WorldVerbsFeature<TEntity = unknown> extends Feature<TEntity> {
	private readonly _options:WorldVerbsOptions<TEntity> = {};
	/** The stock handlers, and the world they were made for. */
	private _handlers:{ world:HostWorld<unknown>; verbs:{ [verb:string]:VerbHandler<TEntity, Character<TEntity>> } } | undefined;
	private readonly _more = new Map<string, (tools:WorldVerbTools<TEntity>)=>VerbHandler<TEntity, Character<TEntity>>>();

	public configure(options:WorldVerbsOptions<TEntity>):this {
		Object.assign(this._options, defined(options));
		return this;
	}

	public get crowd():CrowdSettings | undefined {
		return this._options.crowd;
	}

	/** A world verb of a feature's own, made of the stock ones' steps (`steal`), run as they are. */
	public add(verb:string, make:(tools:WorldVerbTools<TEntity>)=>VerbHandler<TEntity, Character<TEntity>>):this {
		this._more.set(verb, make);
		this._handlers = undefined;
		return this;
	}

	/** The stock handler for `verb`, where the world has the parts it runs on. */
	public getHandler(verb:string):VerbHandler<TEntity, Character<TEntity>> | undefined {
		const director = this.director;
		const world = director.world;
		if (!world || missingPart(verb, world)) {
			return undefined;
		}
		if (this._handlers?.world !== world) {
			const verbs = worldVerbs<TEntity>({ director, world, mover: internalsOf(director).dispatcher.mover, more: this._more }) as { [verb:string]:VerbHandler<TEntity, Character<TEntity>> };
			this._handlers = { world, verbs };
		}
		return this._handlers.verbs[verb];
	}

	/**
	 * What character `viewerID` knows `holderID` carries or holds (the world's `getInventory`), where
	 * {@link canSeeInventoryOf} says it knows; else nothing. `inSight`: it is made out in the viewer's sight now.
	 */
	public inventorySeenBy(viewerID:string, holderID:string, inSight?:boolean):ItemRow[] {
		const items = heldRows(this.director.world, holderID) ?? [];
		return items.length > 0 && this.canSeeInventoryOf(viewerID, holderID, inSight) ? items : [];
	}

	/**
	 * The row of `holderID`'s that `word`, an item a step of `runner`'s names, means to its mind
	 * (`InventoryFeature.itemIn`): among its own rows, else those it knows `holderID` carries.
	 */
	public rowOf(runner:ArcRunner<TEntity>, word:string, holderID:string):ItemRow | undefined {
		const inventory = this.director.getInventory();
		return inventory?.itemIn(runner, word, holderID === runner.id ? inventory.rowsOf(holderID) ?? [] : this.inventorySeenBy(runner.id, holderID));
	}

	/**
	 * Whether character `viewerID` knows what `holderID` carries: a gamemaster knows what anyone carries; else the
	 * world's `transfers.canSeeInventoryOf` where it answers, else by default, of a container (what the world's `isOpen` answers for), that it is open and in sight
	 * (`inSight`, else sight says, else light passes); of a character, that the viewer's kit (or its collective's) has
	 * `steal` and it is within its `getReach(me, 'steal')`, edge to edge.
	 */
	public canSeeInventoryOf(viewerID:string, holderID:string, inSight?:boolean):boolean {
		const { director } = this;
		if (director.gamemaster(viewerID)) {
			return true;
		}
		const world = director.world;
		const [viewer, holder] = [world?.find(viewerID), world?.find(holderID)];
		if (!world || viewer === undefined || holder === undefined) {
			return false;
		}
		const [from, to] = [world.geometry?.getPose(viewer), world.geometry?.getPose(holder, viewer)];
		const distance = from && to ? edgeDistance(from, to) : undefined;
		const known = world.transfers?.canSeeInventoryOf?.(viewer, holder, distance);
		if (known !== undefined) {
			return known;
		}
		const open = director.character(holderID) ? undefined : world.isOpen?.(holder);
		if (open !== undefined) {
			return open && (inSight ?? director.getFeature(SightFeature)?.sees(viewerID, holderID) ?? inLineOfSight(world, viewerID, holderID));
		}
		const thief = director.character(viewerID);
		// Reach first: whether its kit has `steal` is the dearer ask, and matters only for whom it could reach.
		return !!thief && distance !== undefined && distance <= reachOf(world, viewer, 'steal') && [thief, thief.collective].some((runner) => runner?.activeVerbs().has('steal'));
	}

	/**
	 * Each character and container `selfID` makes out with what it knows they carry ({@link inventorySeenBy}): a character
	 * as `carrying` (`Bram (carrying: Purse, Bread)`), a container's as the items in it, which it may take.
	 */
	public override seen(body:TEntity, selfID:string, objects:SeenObject[]):SeenObject[] {
		const world = this.director.world;
		const holders = objects.filter((o) => o.id !== selfID && !o.tags.includes(RESERVED_TAGS.item) && madeOut(o));
		if (holders.length === 0 || !world?.getInventory) {
			return objects;
		}
		const isOpen = (id:string):boolean | undefined => {
			const holder = world.isOpen ? world.find(id) : undefined;
			return holder === undefined ? undefined : world.isOpen!(holder);
		};
		return objects.flatMap((o) => {
			const items = holders.includes(o) ? this.inventorySeenBy(selfID, o.id, true) : [];
			return items.length === 0 ? [o]
				: isOpen(o.id) === undefined ? [{ ...o, carrying: items }]
					: [o, ...items.map(({ id, type, state }):SeenObject => ({ id, item: { type, state }, point: o.point, tags: [RESERVED_TAGS.item], interesting: 1, interactable: true, movable: true, attachedTo: o.id, attachMode: 'in', clarity: o.clarity }))];
		});
	}

	/** Those of `ids` still in the world and on their feet, where there is a world to ask. */
	public standing(ids:readonly string[]):string[] {
		const world = this.director.world;
		return ids.filter((id) => !world || (poseOf(world, id) && !isFallen(world, id)));
	}

	/**
	 * The walk that takes `runner` near the group `ids`, following it as it moves, ready to run. None when it is near
	 * already, when it has no body or the world has no routes, or when the host says not to (`groupWalk`).
	 */
	public walkToGroup(runner:ArcRunner<TEntity>, verb:string, ids:readonly string[], opts?:MoveOpts):(()=>Promise<ArcResult>) | undefined {
		const world = this.director.world;
		const me = world && poseOf(world, runner.id)?.point;
		const { mover } = internalsOf(this.director).dispatcher;
		if (!world || !me || !(runner instanceof Character) || !mover.canMove) {
			return undefined;
		}
		const goal = ():RouteGoal | undefined => {
			const left = this.standing(ids);
			if (left.length === 0) {
				return undefined;
			}
			const walker = world.find(runner.id);
			// Each as the walk verbs see them from here: the part nearest, with what it covers (a seller's counter).
			const poses = left.map((id) => world.geometry!.getPose(world.find(id)!, walker)!);
			const near = reachTo(world, walker, world.find(left[0]));
			return poses.length === 1 ? pointGoal(poses[0].point, near, poses[0].size) : groupGoal(poses.map((pose) => pose.point), near);
		};
		if (goal()?.reached(me) !== false || this._options.groupWalk?.(runner, verb, ids) === false) {
			return undefined;
		}
		return async () => {
			const out = await mover.go(runner.id, { goal, noWay: (why) => noWayTo('them', why), to: ids }, verb, opts);
			return out.reason === 'gone' ? { ...out, reason: 'no one left in the group' } : out;
		};
	}
}

declare module '../director/ArcDirector.js' {
	interface ArcDirector<TEntity> {
		/** {@link WorldVerbsFeature}, which every director has: `withWorldVerbs({ crowd, groupWalk })`. */
		withWorldVerbs(options:WorldVerbsOptions<TEntity>):this;
		getWorldVerbs():WorldVerbsFeature<TEntity> | undefined;
	}
}
export function withWorldVerbs<TEntity>(this:ArcDirector<TEntity>, options:WorldVerbsOptions<TEntity>):ArcDirector<TEntity> {
	return this.configureFeature(WorldVerbsFeature<TEntity>, () => new WorldVerbsFeature<TEntity>(), (world) => world.configure(options));
}
