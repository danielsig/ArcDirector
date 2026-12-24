import { showNamingText } from '../character/text-with-ids.js';
import type { ArcRunner } from '../character/arc-runner.js';
import { Character } from '../character/Character.js';
import type { NameTarget } from '../character/NameBook.js';
import { Collective } from '../collective/Collective.js';
import { buildCollectiveCatalog, doingFields } from '../collective/who.js';
import { catalogEntities, evaluate, unboundCalls } from '../expr/eval.js';
import { parse } from '../expr/expr-parse.js';
import { leftoverFilterHint, type Catalog, type ExprEntity, type ExprVal, type NativeFn, type SampleCache } from '../expr/expr-types.js';
import type { Stringifiers } from '../perception/stringifiers.js';
import { buildCatalog, dummyEntity, fieldsOf, type CatalogInputs } from '../expr/natives.js';
import { freezeMe } from '../expr/prev.js';
import { watchScore } from '../expr/watch-score.js';
import { internalsOf } from '../internals.js';
import type { Mind } from '../mind/mind.js';
import { SightFeature } from '../perception/SightFeature.js';
import { geometryKernels } from '../world/geometry-kernels.js';
import { blocksLines, edgeDistance, inLineOfSight, isFallen, poseOf } from '../world/lookup.js';
import { centroid } from '../world/vec.js';
import { seeded, seedOf } from '../random.js';
import { RESERVED_TAGS, type HostWorld, type Pose, type Vec } from '../world/world-types.js';
import { rowsOf, type Inventory } from '../perception/carrying.js';
import type { ArcDirector } from './ArcDirector.js';
import { collectiveOf } from './Runners.js';
import type { WatchKernels } from './Feature.js';
import type { Condition, GameWatch, SeenName } from './director-types.js';
import type { JsonValue } from '../json.js';
import { compact, getOrAdd, uniq } from '../utils/collections.js';

/** Watch value as a 0–1 fit. A non-empty list or an entity counts as true. */
export function fit(value:ExprVal):number {
	if (value.kind === 'list') {
		return value.value.length > 0 ? 1 : 0;
	}
	return value.kind === 'entity' ? 1 : watchScore(value).score;
}

/** Why a watch expression can never be true (bad syntax, leftover English, a function there is none of), as opposed to false right now. */
export function watchProblem(expr:string, catalog:Catalog | undefined):string | undefined {
	try {
		parse(expr);
	}
	catch (err) {
		return err instanceof Error ? err.message : String(err);
	}
	const unbound = catalog ? unboundCalls(expr, catalog) : [];
	if (unbound.length > 0) {
		return `${unbound.map((name) => `${name}()`).join(', ')} is not a function`;
	}
	return catalog ? leftoverFilterHint(expr, catalogEntities(catalog)) : undefined;
}

/**
 * How the runners see the world in the watch language: each runner's view of the world's things and queries, under its
 * mind's names, and the catalogs its laws, steps, watches and replies are read against. A part of {@link ArcDirector}.
 */
export class Watches<TEntity> {
	/** The host's naming policy (`withNames`). */
	public names:SeenName<TEntity> | undefined;
	/** The host's own watch functions (`addFunctions`), over every feature's. */
	public functions:{ [name:string]:NativeFn } = {};
	/** The game's own watches by name (`addWatches`). */
	public readonly gameWatches = new Map<string, GameWatch<TEntity>>();
	/** How the game has the library word its things (`withStringifiers`). */
	public stringifiers:Stringifiers = {};

	/** The world's things as watches read them in the tick at `time` ({@link thingsNow}). */
	private _things:{ time:number; world:HostWorld<TEntity> | undefined; cast:number; byID:Map<string, Thing<TEntity>> } = { time: NaN, world: undefined, cast: 0, byID: new Map() };
	/** What each mind has named in the tick at `time` ({@link namedNow}). */
	private _named = { time: NaN, byMind: new WeakMap<Mind<TEntity>, WeakMap<ExprEntity, ExprEntity>>() };

	constructor(private readonly _director:ArcDirector<TEntity>) {}

	/**
	 * The game's answer for `runner` from `body`, where `watch` is exactly the name of one of its watches (`addWatches`):
	 * its function, called as it is, with nothing parsed and no view built. None for any other watch, and none for a
	 * runner with no view of the world (a character with no body), which is not asked.
	 */
	public getGameAnswer(runner:ArcRunner<TEntity>, watch:string, body = runner.body):boolean | undefined {
		const test = this.gameWatches.get(watch);
		return test && this.hasView(runner, body) ? this.ask(test, `watch ${watch}`, body, runner) : undefined;
	}

	/**
	 * Whether `condition` holds for `runner` from `body` now: the game's test, or the game's watch it names, asked as it
	 * is; any other watch evaluated and fitted over `view`, built only for one. False with no runner or view to ask.
	 */
	public isMet(runner:ArcRunner<TEntity> | undefined, condition:Condition<TEntity>, body:TEntity | undefined, view:()=>Catalog | undefined):boolean {
		if (typeof condition !== 'string') {
			return !!runner && this.hasView(runner, body) && this.ask(condition, 'condition', body, runner);
		}
		const game = runner && this.getGameAnswer(runner, condition, body);
		if (game !== undefined) {
			return game;
		}
		const catalog = view();
		const r = catalog && evaluate(condition, catalog);
		return !!r && !r.error && fit(r.value) > 0;
	}

	/**
	 * Whether `runner` sees the world from `body`: any runner with a body, a collective with a character in the scene, and
	 * any other runner but a character from nowhere.
	 */
	private hasView(runner:ArcRunner<TEntity>, body:TEntity | undefined):boolean {
		if (body !== undefined) {
			return true;
		}
		return runner instanceof Collective ? this.present(runner) !== undefined : !(runner instanceof Character);
	}

	/** What `test` answers for `runner` from `body`: false where it throws, which is logged as `what`'s. */
	private ask(test:GameWatch<TEntity>, what:string, body:TEntity | undefined, runner:ArcRunner<TEntity>):boolean {
		try {
			return test(body, runner);
		}
		catch (err) {
			this._director.log({ name: runner.id, message: `${what}: ${err instanceof Error ? err.message : String(err)}`, error: true });
			return false;
		}
	}

	/** The game's watch `name` as a value in `runner`'s view from `body`: none where the game has no watch of that name. */
	private gameValue(runner:ArcRunner<TEntity>, body:TEntity | undefined, name:string):ExprVal | undefined {
		const test = this.gameWatches.get(name);
		return test && { kind: 'bool', value: this.ask(test, `watch ${name}`, body, runner) };
	}

	/**
	 * The watch-language view `runner` has from `body` (its voice's, unless given), its collective's roster (`units`) too;
	 * a collective's with no one there to see from, pooled from its characters. `point`: as if it stood there.
	 */
	public catalog(runner:ArcRunner<TEntity>, body = runner.body, cache?:SampleCache, point?:Vec):Catalog | undefined {
		const collective = collectiveOf(runner);
		const kernels = this.viewOf(runner, body, cache, point);
		return kernels && (collective ? buildCollectiveCatalog(kernels, collective) : buildCatalog(kernels));
	}

	/**
	 * {@link catalog} as a program the runner `from` gave `runner` reads it (`command`): what `from` keeps under what
	 * `runner` keeps, as a unit reads its collective's.
	 */
	public catalogFrom(runner:ArcRunner<TEntity>, from:string | undefined):Catalog | undefined {
		const catalog = this.catalog(runner);
		const author = from === undefined ? undefined : internalsOf(this._director).runners.rows.get(from)?.runner;
		// An order reads what its giver keeps and watches, in its own view: its own watch of a name wins.
		return catalog && author ? { ...catalog, kept: keptOf(author.kept, catalog.kept ?? {}), watches: { ...this.watchesOf(author), ...catalog.watches } } : catalog;
	}

	/** `runner`'s watches by name: its own named queries (`def threats = …`), and its mind's watches, which win a name both have. */
	private watchesOf(runner:ArcRunner<TEntity>):{ readonly [name:string]:string } {
		return { ...Object.fromEntries(Object.entries(runner.defs).flatMap(([name, def]) => (def.query ? [[name, def.query]] : []))), ...listenerOf(runner)?.persona.watchList() };
	}

	/**
	 * {@link catalog} with each character and thing in it as `seen` makes it out (`observe`): whole, stripped, or gone,
	 * so a name it cannot make out does not resolve. Places and the rest stay.
	 */
	public catalogSeen(runner:ArcRunner<TEntity>, seen:(entity:ExprEntity)=>ExprEntity | undefined):Catalog | undefined {
		const collective = collectiveOf(runner);
		const all = this.viewOf(runner, runner.body);
		if (!all) {
			return undefined;
		}
		const tiered = new Set([...all.others, ...all.items].map((e) => e.id));
		const see = (val:ExprVal | undefined):ExprVal | undefined => {
			if (val?.kind !== 'entity' || !(tiered.has(val.value.id) || this._director.character(val.value.id))) {
				return val;
			}
			const shown = seen(val.value);
			return shown && { kind: 'entity', value: shown };
		};
		const { lookup, find } = all;
		const kernels:CatalogInputs = {
			...all,
			others: all.others.flatMap((e) => seen(e) ?? []),
			items: all.items.flatMap((e) => seen(e) ?? []),
			bindings: Object.fromEntries(Object.entries(all.bindings ?? {}).flatMap(([key, val]) => {
				const shown = see(val);
				return shown ? [[key, shown]] : [];
			})),
			...lookup ? { lookup: (name:string) => see(lookup(name)) } : {},
			...find ? { find: (name:string) => see(find(name)) } : {},
		};
		return collective ? buildCollectiveCatalog(kernels, collective) : buildCatalog(kernels);
	}

	/** What `mind`'s watches score against: its voice's view, or one view per character of a collective. */
	public catalogsFor(mind:Mind<TEntity>):Catalog | Catalog[] | undefined {
		const owner = mind.owner;
		const kernels = this.viewOf(mind.voice, this._director.bodyOf(mind.thinkThread()));
		if (!kernels || !(owner instanceof Collective)) {
			return kernels && buildCatalog(kernels);
		}
		const views = owner.characters.flatMap((character) => {
			const body = this._director.bodyOf(character.id);
			return body === undefined ? [] : [buildCollectiveCatalog(this.kernelsFor(character, body), owner, owner.commander ?? undefined)];
		});
		return views.length > 0 ? views : buildCatalog(kernels);
	}

	/**
	 * What `runner` reads from `body`: its own view where it has a body; a collective's with none, pooled from its
	 * characters; none for a character with none (fallen, or gone); and any other runner's from nowhere.
	 */
	private viewOf(runner:ArcRunner<TEntity>, body:TEntity | undefined, cache?:SampleCache, point?:Vec):CatalogInputs | undefined {
		if (body !== undefined) {
			return this.kernelsFor(runner, body, cache, point);
		}
		const collective = collectiveOf(runner);
		if (collective) {
			return this.pooled(collective);
		}
		return runner instanceof Character ? undefined : this.kernelsFor(runner, undefined, cache, point);
	}

	/**
	 * What `runner` sees from `body` in the watch language, under its mind's names, with the world's geometry, every
	 * feature's kernels, what happened since its mind last thought, and its last result. `point`: measure as if it stood there.
	 */
	public kernelsFor(runner:ArcRunner<TEntity>, body:TEntity | undefined, cache = internalsOf(this._director).runners.cacheOf(runner), point?:Vec):CatalogInputs {
		const director = this._director;
		const world = director.world;
		const mind = runner.mind;
		const kernels = this.namedKernels(mind, this.seenFrom(runner, body));
		const here = point && world && poseOf(world, kernels.me.id);
		// Where `me` would stand, and each event read so far (`events`), by id.
		const poses = new Map<string, Pose>(here ? [[kernels.me.id, { ...here, point }]] : []);
		const geometry = world ? geometryKernels(internalsOf(director).ground(world), kernels.me.id, poses) : {};
		const lastTimestamp = mind?.lastTacticalTimestamp;
		const last = runner.lastResult;
		const ago = lastTimestamp !== undefined && Number.isFinite(lastTimestamp)
			? Math.max(0, director.time - lastTimestamp)
			: undefined;
		const parts = this.partsOf(runner);
		const sight = director.getFeature(SightFeature);
		const added = Object.assign({}, ...parts) as Partial<CatalogInputs>;
		const lookups = compact(parts.map((part) => part?.lookup));
		// The world's own words (`landmarks`), read in its mind's names.
		const getNamed = world?.getNamed && ((name:string) => world.getNamed!(name, body));
		const ownWord = getNamed && mind ? this.namedLookup(mind, getNamed) : getNamed;
		const listener = listenerOf(runner);
		// What happened since its mind last thought, as `events` (`events.filter("sound")`): read in its mind's names only for a watch that names them.
		// Each placed where it is, out to its range, so `events.filter("theft").nearby(16)` measures to it.
		const events = ():ExprVal => ({ kind: 'list', value: (listener?.events() ?? []).map((e, i):ExprVal => {
			const id = `event${i + 1}`;
			const pose = typeof e.at === 'string' ? world && poseOf(world, e.at) : e.at && { point: e.at };
			if (pose) {
				poses.set(id, e.range ? { ...pose, size: e.range } : pose);
			}
			return { kind: 'entity', value: dummyEntity(id, { tags: [e.kind, ...e.tags ?? []], fields: { secondsAgo: { kind: 'number', value: Math.max(0, director.time - (e.timestamp ?? director.time)) } } }) };
		}) });
		// The tags a character goes by on its own (its spec's, a gamemaster's labels) are read wherever it is named; a collective's own are its.
		const tagged = (e:ExprEntity):ExprEntity => {
			const character = director.character(e.id);
			return character && !character.collective ? { ...e, tags: uniq([...e.tags, ...character.tags]) } : e;
		};
		const { others, items, ...known } = kernels;
		// Each character among them with what it is at, so `doing(u, "go_to")` and `isBusy(u)` read it.
		const doing = ():ExprEntity[] => others().map((e) => {
			const character = director.character(e.id);
			return character ? tagged({ ...e, fields: { ...e.fields, ...doingFields(character) } }) : e;
		});
		return withRoster({
			...known,
			...geometry,
			...added,
			me: tagged(kernels.me),
			hasFallen: (name) => isFallen(world, mind?.persona.names.resolve(name) ?? name),
			// What another carries, as far as it knows (`WorldVerbsFeature.canSeeInventoryOf`), as sight shows it.
			carriedBy: known.inventory && ((who) => (internalsOf(director).worldVerbs.canSeeInventoryOf(runner.id, who.id) ? known.inventory!(who) : [])),
			// Where someone is (`isInside(Bram, Wagon)`), the place under its mind's name for it.
			isInside: geometry.isInside && ((who, place) => geometry.isInside!(who, mind?.persona.names.resolve(place) ?? place)),
			// Who owns what (`owner(Cart)`, `Bram owns Cart`), under its mind's name for them.
			ownerOf: world?.transfers?.getOwner && ((name) => {
				const owner = world.transfers!.getOwner!(mind?.persona.names.resolve(name) ?? name);
				return owner === undefined ? undefined : tagged(dummyEntity(owner, mind ? { name: mind.nameOf(owner) } : {}));
			}),
			// Who sees whom: where what each sees by passes, where the world says what stands between; else by sight.
			canSee: blocksLines(world) ? (a, b) => inLineOfSight(world, a.id, b.id, sight?.mediumOf(director.bodyOf(a.id)))
				: sight && ((a, b) => sight.sees(a.id, b.id) ?? true),
			bindings: this.bind(runner, parts).bound,
			// A name no binding gives, found when a watch first reads it: the game's watch, the world's own word, `events`, then each feature's.
			lookup: (name) => this.gameValue(runner, body, name) ?? ownWord?.(name) ?? (name === 'events' ? events() : lookups.reduce<ExprVal | undefined>((found, find) => found ?? find(name), undefined)),
			// Ready once its cooldown is over: the library's count (`VerbDef.cooldown`, a kit's `cooldowns`) and the host's.
			isReady: (who, verb) => (director.character(who.id)?.readyIn(verb) ?? 0) <= 0 && (kernels.isReady?.(who, verb) ?? true),
			// Every feature's natives (`feeling(u)`), the host's own over them.
			functions: Object.assign({}, ...parts.map((part) => part?.functions), this.functions),
			decimals: this.stringifiers.decimals,
			// Its watches by name, so `wait(until=fallen || idle)` reads them.
			// Its own named queries (`def threats = …`) read as a watch's name does.
			watches: this.watchesOf(runner),
			// A name its mind wrote of one it could not tell finds them once it can.
			unmark: (word) => ((runner.owner ?? runner).mind?.persona.names ?? runner.persona.names).unmark(word),
			cache,
			// What `random()` draws, the same for this runner at this moment on a replay.
			random: seeded(seedOf(runner.id, Math.round(director.time * 1000))),
			// What it keeps on IDs, its mind's owner's too: what a collective's mind kept, its characters read.
			kept: keptOf(runner.owner?.kept ?? {}, runner.kept),
			hasHeard: mind?.hasHeard() ?? false,
			prev: {
				secondsAgo: ago,
				// Its spawn snapshot, so the first thought can see a change.
				me: runner.prevMe ??= freezeMe(kernels),
				verbs: last ? [{ secondsAgo: ago ?? 0, isOk: last.status === 'ok', reason: showNamingText(last.reason ?? '', (id) => mind?.nameOf(id) ?? id), verb: last.verb ?? '' }] : [],
			},
		} as Omit<CatalogInputs, 'others' | 'items'>, doing, items);
	}

	/** What each feature, then `runner` itself, adds to its watch language. */
	private partsOf(runner:ArcRunner<TEntity>):(WatchKernels | undefined)[] {
		return [...internalsOf(this._director).features.map((feature) => feature.watchKernels(runner)), runner.watchKernels()];
	}

	/**
	 * Throws on a name two of `runner`'s watch parts bind (a feature's and a dial's), or one its mind's watches or the
	 * game's watches (`addWatches`) have, as one would hide the other: the director asks it of each runner once they are wired. A clash that comes later (a type
	 * picked up that a dial shares a name with) does not throw: its watches read the first of them.
	 */
	public checkBindings(runner:ArcRunner<TEntity>):void {
		const pinned = Object.keys(listenerOf(runner)?.persona.watchList() ?? {}).find((name) => this.gameWatches.has(name));
		const [clash] = [...this.bind(runner, this.partsOf(runner)).clashes, ...pinned === undefined ? [] : [`'${pinned}', a watch and the game's watch`]];
		if (clash) {
			throw new Error(`ArcDirector: ${runner.id}'s watches read two things called ${clash}: rename one`);
		}
	}

	/** What `parts` bind for `runner` ({@link partsOf}), by name, the first of any two with one name; and each such clash. */
	private bind(runner:ArcRunner<TEntity>, parts:readonly (WatchKernels | undefined)[]):{ bound:{ [name:string]:ExprVal }; clashes:string[] } {
		const features = internalsOf(this._director).features;
		const watches = listenerOf(runner)?.persona.watchList() ?? {};
		const bound:{ [name:string]:ExprVal } = {};
		const clashes:string[] = [];
		const from = new Map<string, string>();
		parts.forEach((part, i) => {
			const by = `${features[i]?.constructor.name ?? runner.id}'s`;
			for (const [name, value] of Object.entries(part?.bindings ?? {})) {
				const had = from.get(name) ?? (this.gameWatches.has(name) ? "the game's watch" : Object.hasOwn(watches, name) ? 'a watch' : undefined);
				if (had !== undefined) {
					clashes.push(`'${name}', ${had} and ${by}`);
					continue;
				}
				from.set(name, by);
				bound[name] = value;
			}
		});
		return { bound, clashes };
	}

	/** Spawn snapshot so the first thought can see a change. A saved prev is left alone. */
	public stampPrev(runner:ArcRunner<TEntity>):void {
		const body = runner.prevMe ? undefined : this._director.bodyOf(runner.id);
		try {
			if (body !== undefined) {
				this.kernelsFor(runner, body);
			}
		}
		catch {
			// A world that cannot answer this early stamps nothing.
		}
	}

	/** Whether character `id` is by the thing `thing` names: within the world's `nearRadius`, and it sees it where there is sight. */
	public isBy(id:string, thing:string):boolean {
		const director = this._director;
		const [here, there] = director.world ? [poseOf(director.world, id), poseOf(director.world, thing)] : [];
		const radius = director.world?.geometry?.nearRadius;
		return !!here && !!there && edgeDistance(here, there) <= (radius ?? Infinity) && director.getFeature(SightFeature)?.sees(id, thing) !== false;
	}

	/** Character `id`'s health by the world's `getHealth`; nothing without it. */
	public healthOf(id:string):{ hp:number; maxHP:number } | undefined {
		const world = this._director.world;
		const body = world?.getHealth && this._director.bodyOf(id);
		return body === undefined ? undefined : world!.getHealth!(body);
	}

	/** `collective`'s first character in this scene, with its body: where a collective with no commander looks from. */
	public present(collective:Collective<TEntity>):{ character:Character<TEntity>; body:TEntity } | undefined {
		for (const character of collective.characters) {
			const body = this._director.bodyOf(character.id);
			if (body !== undefined) {
				return { character, body };
			}
		}
		return undefined;
	}

	/** The host naming policy as one mind sees it: by its owner's id, from its voice's body. */
	public seenAs(mind:Mind<TEntity>):((target:NameTarget)=>string) | undefined {
		return this.namesAs(mind, () => this._director.bodyOf(mind.thinkThread()));
	}

	/** The host naming policy as `viewer` sees it, from the body `body` gives: both read when it is asked. */
	public namesAs(viewer:{ readonly id:string }, body:()=>TEntity | undefined):((target:NameTarget)=>string) | undefined {
		const seen = this.names;
		// Its body only when the policy reads it: a view names every entity in it, many times a frame.
		return seen && ((target) => seen({ id: viewer.id, get body() {
			return body();
		} }, target));
	}

	/**
	 * What the world shows `runner`'s watches from `body` (none, for one with no body): `me`; the things the world lists,
	 * each as `getTags` and `getFields` tell it to this viewer, those tagged `character` as `others` and the rest as `items`; a name none of them
	 * holds, as `find` finds it (an item's name aside: `find` gives its holder); and the world's queries, by entity.
	 */
	private seenFrom(runner:ArcRunner<TEntity>, body:TEntity | undefined):SeenView {
		const world = this._director.world;
		const things = this.thingsNow();
		let roster:{ others:ExprEntity[]; items:ExprEntity[] } | undefined;
		const rosterNow = ():{ others:ExprEntity[]; items:ExprEntity[] } => roster ??= this.rosterOf(things, runner, body);
		// What a query asks after, by the entity of the id it is handed: the tick's, else the world's.
		const bodyOf = (id:string):TEntity | undefined => things.get(id)?.body ?? world?.find(id);
		const ask = <T>(query:((entity:TEntity)=>T) | undefined) => query && ((who:ExprEntity):T | undefined => {
			const entity = bodyOf(who.id);
			return entity === undefined ? undefined : query(entity);
		});
		const getInventory = world?.getInventory?.bind(world);
		const getHealth = world?.getHealth?.bind(world);
		const isOpen = world?.isOpen?.bind(world);
		const isReady = world?.isReady?.bind(world);
		const carried = ask(getInventory && ((holder:TEntity) => getInventory(holder)));
		return {
			me: this.entityOf(runner.id, body, body, runner instanceof Character),
			others: () => rosterNow().others,
			items: () => rosterNow().items,
			// A thing by its bare name: the listed one where it is listed under another word (an alias), else as the world finds it;
			// else values the library keeps on no thing (a screen panel's), read by its name.
			find: world && ((name) => {
				const entity = world.isItem?.(name) ? undefined : bodyOf(name);
				if (entity === undefined) {
					return this._director.values.getKept(name) && { kind: 'entity', value: this.entityOf(name, undefined, body, false) };
				}
				const listed = [...things.values()].find((thing) => thing.body === entity && thing.id !== runner.id);
				return { kind: 'entity', value: listed ? this.asSeenBy(listed, body) : this.entityOf(name, entity, body, !!this._director.character(name)) };
			}),
			nearRadius: world?.geometry?.nearRadius,
			inventory: carried && ((who) => itemEntities(carried(who))),
			hp: ask(getHealth),
			isOpen: ask(isOpen),
			isReady: isReady && ((who, verb) => {
				const entity = bodyOf(who.id);
				return entity === undefined ? undefined : isReady(entity, verb);
			}),
		};
	}

	/**
	 * The world's things this tick, by id: those `getThings` lists, else the director's characters that have not fallen,
	 * each with its entity and what it is to all. Asked once a tick, and again once the world is another or the cast grows or shrinks.
	 */
	private thingsNow():ReadonlyMap<string, Thing<TEntity>> {
		const director = this._director;
		const world = director.world;
		const cast = internalsOf(director).runners.rows.size;
		if (this._things.time === director.time && this._things.world === world && this._things.cast === cast) {
			return this._things.byID;
		}
		const ids = world?.getThings ? world.getThings() : director.characters().flatMap((c) => (isFallen(world, c.id) ? [] : [c.id]));
		const byID = new Map<string, Thing<TEntity>>();
		for (const id of ids) {
			const body = world?.find(id);
			if (world && body === undefined) {
				continue;
			}
			byID.set(id, { id, body, entity: this.entityOf(id, body, undefined, !!director.character(id)) });
		}
		this._things = { time: director.time, world, cast, byID };
		return byID;
	}

	/** `thing` as `viewer`'s watches read it: its tick's entity, unless the world tags it otherwise for that viewer or gives it values. */
	private asSeenBy(thing:Thing<TEntity>, viewer:TEntity | undefined):ExprEntity {
		const world = this._director.world;
		if (viewer === undefined || thing.body === undefined || (!world?.getTags && !world?.getFields)) {
			return thing.entity;
		}
		const tags = world.getTags?.(thing.body, viewer);
		const fields = world.getFields && this.fieldsFor(thing.id, thing.body, viewer);
		const retagged = tags !== undefined && !sameTags(thing.entity.tags, withCharacterTag(tags, !!this._director.character(thing.id)));
		if (!retagged && fields === undefined) {
			return thing.entity;
		}
		return {
			...thing.entity,
			...retagged ? { tags: withCharacterTag(tags!, !!this._director.character(thing.id)) } : {},
			...fields ? { fields: fieldsOf(fields) } : {},
		};
	}

	/** Everyone and everything among `things` but `runner`, as `body` sees them: the characters, and the rest. */
	private rosterOf(things:ReadonlyMap<string, Thing<TEntity>>, runner:ArcRunner<TEntity>, body:TEntity | undefined):{ others:ExprEntity[]; items:ExprEntity[] } {
		const others:ExprEntity[] = [];
		const items:ExprEntity[] = [];
		for (const thing of things.values()) {
			if (thing.id !== runner.id) {
				const entity = this.asSeenBy(thing, body);
				(entity.tags.includes(RESERVED_TAGS.character) ? others : items).push(entity);
			}
		}
		return { others, items };
	}

	/** The entity `id` is: what the world tags it for all, a character of the director's tagged one too, and its values as `viewer` (everyone, where none) may know them. */
	private entityOf(id:string, body:TEntity | undefined, viewer:TEntity | undefined, isCharacter:boolean):ExprEntity {
		const world = this._director.world;
		const tags = body === undefined ? [] : world?.getTags?.(body) ?? [];
		const fields = this.fieldsFor(id, body, viewer);
		return dummyEntity(id, { tags: withCharacterTag(tags, isCharacter), ...fields ? { fields: fieldsOf(fields) } : {} });
	}

	/** Thing `id`'s values as `viewer` (everyone, where none) may know them: the world's (`getFields`), then those the library keeps on it (`ThingValues`). */
	private fieldsFor(id:string, body:TEntity | undefined, viewer:TEntity | undefined):{ readonly [name:string]:JsonValue | undefined } | undefined {
		const host = body === undefined ? undefined : this._director.world?.getFields?.(body, viewer);
		const kept = this._director.values.getKept(id);
		return kept === undefined ? host : { ...host, ...kept };
	}

	/** The view of a collective with no commander: its first living character's view, measured from the middle of them all. */
	private pooled(collective:Collective<TEntity>):CatalogInputs | undefined {
		const first = this.present(collective);
		const sample = first && this.kernelsFor(first.character, first.body);
		if (!first || !sample) {
			return undefined;
		}
		const world = this._director.world;
		const center = centroid(collective.characters.flatMap((character) => {
			const point = world && poseOf(world, character.id)?.point;
			return point ? [point] : [];
		}));
		const poses = new Map<string, Pose>(center ? [[collective.id, { point: center }]] : []);
		return {
			...sample,
			...(world ? geometryKernels(internalsOf(this._director).ground(world), first.character.id, poses) : {}),
			// The game's watches are asked of the collective, not of the character it looks through.
			lookup: (name) => this.gameValue(collective, undefined, name) ?? sample.lookup?.(name),
			me: dummyEntity(collective.id, { tags: [RESERVED_TAGS.character] }),
			inventory: undefined,
		};
	}

	/**
	 * The world's things under `mind`'s names for them, so its model's own words still evaluate (`observe`).
	 */
	private namedKernels(mind:Mind<TEntity> | undefined, kernels:SeenView):SeenView {
		if (!mind || !this.names) {
			return kernels;
		}
		// An entity handed several runners of one mind in a tick (a collective's units) is named once for them all.
		const known = this.namedNow(mind);
		const named = (e:ExprEntity):ExprEntity => getOrAdd(known, e, () => ({ ...e, name: mind.seen(e) }));
		const find = kernels.find && this.namedLookup(mind, kernels.find);
		// Named now, read or not: its book names the cast as they come into view, so its words for them resolve.
		const others = kernels.others().map(named);
		const items = kernels.items().map(named);
		return { ...kernels, others: () => others, items: () => items, ...find ? { find } : {} };
	}

	/** The entities `mind` has named this tick, each by the entity its host handed over; started anew as the director's time moves on. */
	private namedNow(mind:Mind<TEntity>):WeakMap<ExprEntity, ExprEntity> {
		if (this._named.time !== this._director.time) {
			this._named = { time: this._director.time, byMind: new WeakMap() };
		}
		return getOrAdd(this._named.byMind, mind, () => new WeakMap<ExprEntity, ExprEntity>());
	}

	/**
	 * `lookup` in `mind`'s names: each thing it finds, alone or in a list, under the name the mind gives it, and also found
	 * by that name.
	 */
	private namedLookup(mind:Mind<TEntity>, lookup:(name:string)=>ExprVal | undefined):(name:string)=>ExprVal | undefined {
		const namedOne = (val:ExprVal):ExprVal => (val.kind === 'entity' ? { kind: 'entity', value: { ...val.value, name: mind.seen(val.value) } } : val);
		const named = (val:ExprVal | undefined):ExprVal | undefined => (val?.kind === 'list' ? { kind: 'list', value: val.value.map(namedOne) } : val && namedOne(val));
		return (name) => {
			const found = lookup(name);
			if (found) {
				return named(found);
			}
			const id = mind.persona.names.resolve(name);
			const known = id === name ? undefined : named(lookup(id));
			return known?.kind === 'entity' && known.value.id === id && known.value.name === name ? known : undefined;
		};
	}
}

/** One of the world's things in a tick ({@link Watches.thingsNow}): its entity, none in no world, and what it is to all. */
interface Thing<TEntity> {
	id:string;
	body:TEntity | undefined;
	entity:ExprEntity;
}

/** What `seenFrom` hands on: `others` and `items` made when asked, so a watch that reads neither never lists the cast. */
type SeenView = Pick<CatalogInputs, 'me' | 'find' | 'nearRadius' | 'inventory' | 'hp' | 'isOpen' | 'isReady'> & {
	others:()=>ExprEntity[];
	items:()=>ExprEntity[];
};

/**
 * `fields` with `others` and `items` made the first time each is read, then kept: most watches read neither, and listing
 * the cast for each of them is what a big cast costs.
 */
function withRoster(fields:Omit<CatalogInputs, 'others' | 'items'>, others:()=>ExprEntity[], items:()=>ExprEntity[]):CatalogInputs {
	const listed:{ others?:ExprEntity[]; items?:ExprEntity[] } = {};
	return {
		...fields,
		get others():ExprEntity[] {
			return listed.others ??= others();
		},
		get items():ExprEntity[] {
			return listed.items ??= items();
		},
	};
}

/** `tags`, with `character` among them for one of the director's characters. */
function withCharacterTag(tags:readonly string[], isCharacter:boolean):string[] {
	return isCharacter && !tags.includes(RESERVED_TAGS.character) ? [...tags, RESERVED_TAGS.character] : [...tags];
}

function sameTags(a:readonly string[], b:readonly string[]):boolean {
	return a.length === b.length && a.every((tag, i) => tag === b[i]);
}

/** What `bag` holds as watches read it (`isCarrying(me, "key")`): each row by the name minds call it, tagged `item` and as its row says. */
function itemEntities(bag:Inventory | undefined):ExprEntity[] {
	return bag ? rowsOf(bag).map((row) => dummyEntity(row.name ?? row.type, { tags: uniq([RESERVED_TAGS.item, ...row.tags ?? []]) })) : [];
}

/** What `own` keeps on each ID over what `owner` does, field by field: a unit's own value hides only that field. */
function keptOf<T>(owner:{ readonly [key:string]:{ [key:string]:T } }, own:{ readonly [key:string]:{ [key:string]:T } }):{ [key:string]:{ [key:string]:T } } {
	return Object.fromEntries(uniq([...Object.keys(owner), ...Object.keys(own)]).map((id) => [id, { ...owner[id], ...own[id] }]));
}

/** The mind whose watches and events `runner` reads: its own, else, for a unit, its collective's. */
function listenerOf<TEntity>(runner:ArcRunner<TEntity>):Mind<TEntity> | undefined {
	return runner.mind ?? (runner instanceof Character ? runner.collective?.mind : undefined);
}
