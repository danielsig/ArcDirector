import { Medium, type CollectiveSpec, type Dial, type LawSpec } from 'arc-director';
import { distanceXZ, type GameObject, type XZ } from '@arc-director/kindling';
import { minBy, range } from 'arc-director/utils';
import { CharacterMotor } from '../../characters/CharacterMotor';
import { Confine } from '../../characters/Confine';
import { NPCInput } from '../../characters/NPCInput';
import type { GameHost } from '../../director/adapter';
import { findObject, isLiving, nameList } from '../../director/names';
import { inLineOfSight } from '../../world/path';
import { spawnNPC } from '../../world/spawn';
import { MORRIGAN } from '../party-heroes';

/** The room past the town's edge where a hero brings wolves. */
const WILDS = 'Wilds';
/** Where packs lie up, on the far tree line: map cells. */
const DENS:readonly [number, number][] = [[106, 14], [108, 36], [108, 46]];
/** How many paces off a den must be from the hero it comes for. */
const DEN_AWAY = 12;
/** Seconds between asks of who is in the Wilds. */
const ASK_EVERY = 0.5;
/** Seconds after a pack came before the next may. */
const PACK_REST = 60;
/** Seconds with no hero in the Wilds before the pack goes home. */
const STAY = 20;
/** Seconds the living have to reach their den before they are gone anyway, and how near it counts as there (meters). */
const HOMEWARD = 20;
const HOME_REACH = 1.5;
/** No wolf goes west of this (meters): a pace into the woods past the town's edge. */
const EDGE_X = 97;
/** How many come when nothing has tuned it, and how many at most. */
const PACK_SIZE = 3;
const MAX_PACK = 5;
const WOLF_HP = 12;
/** Meters a second: faster than a hero on foot. */
const WOLF_SPEED = 4.5;

/** A pack out: its wolves by id, the den it came from, and since when it has been going home, once it is. */
interface Pack {
	ids:string[];
	den:[number, number];
	homeSince?:number;
}

/**
 * What the wolves keep as the town runs, saved with it: how many come (the `wolf_pack` dial), the pack out, when it came,
 * when a hero was last in the Wilds, when that was last asked, and how many wolves have come in all, for their ids.
 */
interface Wolves {
	size:number;
	count:number;
	pack?:Pack;
	cameAt?:number;
	heroSeenAt?:number;
	askedAt?:number;
}

function wolvesOf(host:GameHost):Wolves {
	return host.sceneState<{ wolves:Wolves }>().wolves ??= { size: PACK_SIZE, count: 0 };
}

/** What a wolf can do, and its pack's mind with it: bite, back off, and choose between them. */
const WOLF_KIT = { verbs: ['loop', 'choose', 'attack', 'flee'], tools: [] };

/** Whoever a wolf hunts: someone it fights who is in the Wilds. */
const PREY = `others.filter(u => u is "enemy" && isInside(u, ${WILDS}))`;
/** The nearest of them. */
const NEAREST_PREY = `${PREY}.minBy(u => distance(me, u))`;
/**
 * A wolf's pick, move by move, by the decision model: bite the nearest, the weakest, or back off and circle in again.
 * It reads how the last went ("missed Valerius") and switches.
 */
const HUNT = `choose(goal="Bring down whoever is in your woods. Bite the nearest, or the weakest of them; after a miss, or when badly hurt, back off and come at them again", nearest=attack(${NEAREST_PREY}), weakest=attack(${PREY}.minBy(u => u.hp / u.maxHP)), circle=flee(${NEAREST_PREY}, distance=4))`;

/**
 * The pack: no voice and no thoughts. Its one law hunts down whoever is in the Wilds, each move a choice, and
 * `Confine` keeps every wolf east of the town's edge, so a hero back over it is safe.
 */
export const WOLVES:CollectiveSpec<GameObject> = {
	mind: { rethinkingThreshold: 0, skipMajor: true, skipStart: true, skipStrategic: true },
	watchesWritable: false,
	kit: WOLF_KIT,
	identity: { role: 'Pack', traits: ['hungry', 'wild'] },
	goals: [{ text: 'Hunt down whoever comes into the Wilds.', priority: 1 }],
	laws: [{ name: 'hunt', who: 'units', watch: `some(${PREY})`, arc: `loop(${HUNT})`, pinned: true }],
};

/** Wolves near, and the player not at the hands. */
const WOLVES_NEAR = 'some(others.filter("enemy").nearby(9)) && !(me is "played")';

/** A hero the player does not hold strikes back at wolves near it, whatever it was doing. */
export const STRIKE:LawSpec = { name: 'strike', who: 'me', watch: WOLVES_NEAR, arc: 'loop(attack())', pinned: true };

/** Valerius, while the player does not hold him, keeps the wolves off Morrigan when she is near. */
export const GUARD:LawSpec = {
	name: 'guard',
	who: 'me',
	watch: `${WOLVES_NEAR} && isNear(me, ${MORRIGAN.id}, 12)`,
	arc: `loop(protect(${MORRIGAN.id}))`,
	pinned: true,
};

/** The `wolf_pack` dial: how many wolves come for a hero in the Wilds, none at 0. */
export function wolfPackDial(host:GameHost):Dial<number> {
	return {
		min: 0,
		max: MAX_PACK,
		step: 1,
		help: 'how many wolves come for a hero who goes into the Wilds; 0 is none',
		get: () => wolvesOf(host).size,
		set: (value) => {
			const wolves = wolvesOf(host);
			const before = wolves.size;
			wolves.size = value;
			return { ok: true, undo: () => {
				wolves.size = before;
			} };
		},
	};
}

/** The heroes standing in the Wilds now, by id. */
function heroesInWilds(host:GameHost):string[] {
	return (host.scene.heroes ?? []).filter((id) => {
		const seen = isLiving(findObject(host.world, id)) ? host.arc?.evaluate(id, `isInside(me, ${WILDS})`).value : undefined;
		return seen?.kind === 'bool' && seen.value;
	});
}

/** Where map cell `cell` is in the world. */
function pointOf(host:GameHost, [tx, tz]:readonly [number, number]):XZ {
	return host.world.terrain.tileCenter({ tx, tz });
}

/** The den nearest `hero` at least {@link DEN_AWAY} paces off and out of its sight, if any. */
function denFor(host:GameHost, hero:GameObject):[number, number] | undefined {
	const at = hero.transform.position;
	const far = DENS.filter((den) => distanceXZ(pointOf(host, den), at) >= DEN_AWAY && !inLineOfSight(host.world, Medium.Light, at, pointOf(host, den)));
	return minBy(far, (den) => distanceXZ(pointOf(host, den), at));
}

/** The wolves of `pack` still standing. */
function livingOf(host:GameHost, pack:Pack):GameObject[] {
	return pack.ids.map((id) => findObject(host.world, id)).filter(isLiving);
}

/** Every living wolf of `pack` kept east of the town's edge, running faster than a hero on foot. */
function holdPack(host:GameHost, pack:Pack):void {
	for (const go of livingOf(host, pack)) {
		go.getOrAddComponent(Confine).bounds = { minX: EDGE_X, maxX: Infinity, minZ: -Infinity, maxZ: Infinity };
		go.getComponent(CharacterMotor)!.maxSpeed = WOLF_SPEED;
	}
}

/** A pack as big as the dial says comes out of the den nearest the first of `heroes`, and the gamemasters and the hunted hear it. */
function comeFor(host:GameHost, wolves:Wolves, heroes:string[]):void {
	const now = host.world.time;
	const hero = findObject(host.world, heroes[0]!);
	const den = wolves.size > 0 && now >= (wolves.cameAt ?? -Infinity) + PACK_REST && hero ? denFor(host, hero) : undefined;
	const pack = host.arc?.collective('Wolves');
	if (!den || !pack) {
		return;
	}
	const ids = range(wolves.size).map((i) => {
		const id = `Wolf${++wolves.count}`;
		spawnNPC(host.world, { id, meshID: 'Wolf', cell: den, offset: { x: ((i % 2) - 0.5) * 0.8, z: (Math.floor(i / 2) - 1) * 0.8 }, hp: WOLF_HP, pack: false });
		pack.addCharacter(id, { tags: ['Blade'], kit: WOLF_KIT });
		return id;
	});
	wolves.pack = { ids, den };
	wolves.cameAt = now;
	holdPack(host, wolves.pack);
	const gamemasters = host.arc?.gamemasters().map(({ id }) => id) ?? [];
	host.arc?.pushEvent({
		kind: 'Wolves',
		text: (name) => `A pack of ${ids.length} wolves comes howling out of the woods of the ${WILDS}, hunting ${nameList(heroes.map(name))}`,
		who: heroes,
		knownBy: [...gamemasters, ...heroes],
		tags: ['wolves', WILDS],
		major: true,
	});
}

/** `pack`'s living stop hunting and run for their den, minds no more. */
function goHome(host:GameHost, pack:Pack):void {
	pack.homeSince = host.world.time;
	const den = pointOf(host, pack.den);
	for (const id of pack.ids) {
		host.arc?.removeCharacter(id);
		const go = findObject(host.world, id);
		if (isLiving(go)) {
			go.getComponent(NPCInput)!.destinationPoint = null;
			go.getComponent(CharacterMotor)!.destinationPoint = den;
		}
	}
}

/** Whether every living wolf of `pack` has reached its den, or had its time to: a pack all fallen lies there that long. */
function isHome(host:GameHost, pack:Pack):boolean {
	const den = pointOf(host, pack.den);
	const living = livingOf(host, pack);
	return host.world.time >= pack.homeSince! + HOMEWARD || (living.length > 0 && living.every((go) => distanceXZ(go.transform.position, den) <= HOME_REACH));
}

/**
 * The town's wolves, asked twice a second from the scene's tick: a hero in the Wilds, played or not, brings one pack (as
 * big as `wolf_pack`) from a den out of its sight, at most one every {@link PACK_REST} seconds. Once no hero has been in
 * the Wilds for {@link STAY} seconds, the living run home and the pack is gone, body and mind, its fallen with it. A pack
 * all fallen is gone too, once its fallen have lain {@link HOMEWARD} seconds: a hero who stays gets the next.
 */
export function tickWolves(host:GameHost):void {
	const wolves = wolvesOf(host);
	const now = host.world.time;
	if (now < (wolves.askedAt ?? -Infinity) + ASK_EVERY) {
		return;
	}
	wolves.askedAt = now;
	const heroes = heroesInWilds(host);
	if (heroes.length > 0) {
		wolves.heroSeenAt = now;
	}
	const pack = wolves.pack;
	if (!pack) {
		if (heroes.length > 0) {
			comeFor(host, wolves, heroes);
		}
		return;
	}
	holdPack(host, pack);
	if (pack.homeSince === undefined) {
		if (now >= (wolves.heroSeenAt ?? now) + STAY || livingOf(host, pack).length === 0) {
			goHome(host, pack);
		}
		return;
	}
	if (!isHome(host, pack)) {
		return;
	}
	for (const id of pack.ids) {
		const go = findObject(host.world, id);
		if (go) {
			host.world.destroy(go);
		}
	}
	wolves.pack = undefined;
}
