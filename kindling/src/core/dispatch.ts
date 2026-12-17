import { Component } from './Component.js';
import type { ComponentClass } from './core-types.js';
import type { World } from './World.js';

type Hook = 'update' | 'fixedUpdate' | 'lateUpdate';

type StaticHook = (dt:number, list:Component[])=>void;

/** One class's components that take a hook: all of them, for its static hook, and those with a hook of their own. */
interface Batch {
	ctor:ComponentClass<Component>;
	batch:StaticHook | undefined;
	all:Component[];
	own:Component[];
}

/**
 * A world's components as its frame runs them, as of its `structure`: each hook's batches, lowest `order` first, and
 * the components `start` has yet to reach.
 */
interface Listing {
	structure:number;
	hooks:{ update:Batch[]; fixedUpdate:Batch[]; lateUpdate:Batch[] };
	unstarted:Component[];
}

const listings = new WeakMap<World, Listing>();

function overridden(c:Component, hook:Hook):boolean {
	return c[hook] !== Component.prototype[hook];
}

function staticHook(ctor:ComponentClass<Component>, hook:Hook):StaticHook | undefined {
	if (!Object.hasOwn(ctor, hook)) {
		return undefined;
	}
	const fn = ctor[hook];
	return typeof fn === 'function' ? fn as StaticHook : undefined;
}

/** Whether `c` gets its hooks this frame: enabled, and in sight where its kind rests unseen. */
function isLive(c:Component):boolean {
	return c.enabled && !((c.constructor as ComponentClass<Component>).restsUnseen && !c.gameObject.isInSight);
}

/** `hook`'s batches over `byClass`: the classes with a static hook or a component that overrides it, lowest `order` first. */
function batchesOf(byClass:ReadonlyMap<ComponentClass<Component>, Component[]>, hook:Hook):Batch[] {
	const batches:Batch[] = [];
	for (const [ctor, all] of byClass) {
		const batch = staticHook(ctor, hook);
		const own = all.filter((c) => overridden(c, hook));
		if (batch || own.length > 0) {
			batches.push({ ctor, batch, all, own });
		}
	}
	return batches.sort((a, b) => (a.ctor.order ?? 0) - (b.ctor.order ?? 0));
}

/** `world`'s listing, made again once its objects or their components have changed. */
function listingOf(world:World):Listing {
	const known = listings.get(world);
	if (known?.structure === world.structure) {
		return known;
	}
	const byClass = new Map<ComponentClass<Component>, Component[]>();
	const unstarted:Component[] = [];
	for (const go of world.objects) {
		for (const c of go.components()) {
			const ctor = c.constructor as ComponentClass<Component>;
			const list = byClass.get(ctor);
			if (list) {
				list.push(c);
			}
			else {
				byClass.set(ctor, [c]);
			}
			if (!c.started) {
				unstarted.push(c);
			}
		}
	}
	const listing:Listing = {
		structure: world.structure,
		hooks: { update: batchesOf(byClass, 'update'), fixedUpdate: batchesOf(byClass, 'fixedUpdate'), lateUpdate: batchesOf(byClass, 'lateUpdate') },
		unstarted,
	};
	listings.set(world, listing);
	return listing;
}

export function dispatch(
	world:World,
	hook:Hook,
	dt:number,
):void {
	for (const { batch, all, own } of listingOf(world).hooks[hook]) {
		if (batch) {
			batch(dt, all.filter(isLive));
		}
		for (const c of own) {
			if (isLive(c)) {
				c[hook](dt * c.gameObject.timeRate);
			}
		}
	}
}

/** Starts each enabled component not started yet, those a `start` adds too. */
export function flushStart(world:World):void {
	for (let listing = listingOf(world); listing.unstarted.some((c) => c.enabled); listing = listingOf(world)) {
		const due = listing.unstarted;
		listing.unstarted = due.filter((c) => !c.enabled);
		for (const c of due) {
			if (c.enabled && !c.started) {
				c.started = true;
				c.start();
			}
		}
	}
}
