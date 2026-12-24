import { GameObject, stepPhysics, distanceXZ, Rigidbody, yawToForward, type XZ } from '@arc-director/kindling';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findRoute, pointGoal, showNamingText } from 'arc-director';
import { CharacterMotor } from '../characters/CharacterMotor';
import { NPCInput } from '../characters/NPCInput';
import { approachSpot, overWater, Seated } from '../characters/Seated';
import { GLEN_CHUNKS } from '../scenes/glen/glen-map';
import { DUNGEON_CHUNKS } from '../scenes/dungeon/dungeon-map';
import { GLEN, mealProgress } from '../scenes/glen/glen-scene';
import { Belly } from '../engine/Belly';
import { BoxCollider, HumanBody, HurtFlash, Lock, Named, Vitals } from '../engine/components';
import { DemoWorld } from '../engine/demo-world';
import { Container, Item } from '../items/item-components';
import { getDef } from '../items/defs';
import { equipItem } from '../items/equip';
import { instantiateDef } from '../items/instance';
import { findCarried, tryInsert } from '../items/inventory';
import { pickup, USE_RANGE } from '../items/pickup';
import { Reading } from '../characters/Reading';
import { isFood, readPage, useItem } from '../items/use';
import type { GameHost } from '../director/adapter';
import { fishVerb } from '../director/game-verbs';
import { onStruck } from '../director/fight-verbs';
import { transferRefusal } from '../director/items';
import { examineWorld, tagsOf } from '../director/perception';
import { decodeGlyphChunk, type ChunkFile } from './decode-glyph-chunk';
import { syncDressingColliders } from '../kit/props/dressing-colliders';
import { planProps, TABLE_TOP, type DressingProp } from '../kit/props/dressing-plan';
import { planRoads } from '../kit/houses/roads';
import { canStand, cellWays } from './path';
import { spawnChunkEntities } from './spawn';
import { Door, interactDoor, openDoorAhead } from '../kit/door/door';
import { clearOfForearms, flamesAtOpenCorner, Furniture, syncFurniture } from '../kit/furniture/furniture';
import { Campfire } from '../kit/campfire/campfire';
import { chestHolding, takeFromChest } from '../kit/chests/chest';

function built(files:readonly ChunkFile[]):DemoWorld {
	const world = new DemoWorld();
	for (const file of files) {
		const chunk = decodeGlyphChunk(file).chunk;
		spawnChunkEntities(world, chunk);
		world.terrain.register(chunk);
	}
	syncDressingColliders(world);
	syncFurniture(world);
	world.reindex();
	return world;
}

const glen = ():DemoWorld => built(GLEN_CHUNKS);

function body(world:DemoWorld, id:string, x:number, z:number):GameObject {
	const go = new GameObject(id, 'Person');
	go.transform.localPosition = { x, y: 0, z };
	go.addComponent(Named, { id });
	go.addComponent(NPCInput);
	go.addComponent(CharacterMotor);
	go.addComponent(Rigidbody, { kinematic: true });
	go.addComponent(BoxCollider, { size: { x: 0.45, y: 1.1, z: 0.45 }, pad: 0.36 });
	go.addComponent(HumanBody, { pockets: go.addComponent(Container, { size: 8 }) });
	go.addComponent(Seated);
	world.add(go);
	return go;
}

function seatNames(world:DemoWorld):string[] {
	const names:string[] = [];
	world.forEachComponent(Furniture, (furniture, go) => names.push(go.id));
	return names.sort();
}

test('every seat and bed in the glen can be named, by the map or by its house', () => {
	const world = glen();
	assert.deepEqual(seatNames(world), ['Bedroll', 'Bench', 'CottageBed', 'CottageChair', 'HutBed', 'HutChair', 'RiverChair']);
	syncFurniture(world);
	assert.equal(seatNames(world).length, 7, 'syncing again adds none');
	assert.equal(world.findByID('Bedroll')?.getComponent(Furniture)?.kind, 'bed');
	assert.equal(world.findByID('HutBed')?.getComponent(Furniture)?.kind, 'bed');
});

test('a chair with a basket on it is no seat', () => {
	assert.deepEqual(seatNames(built(DUNGEON_CHUNKS)), []);
});

test('only the chair on the bank looks out over the water', () => {
	const world = glen();
	assert.equal(overWater(world.findByID('RiverChair')!), true);
	assert.equal(overWater(world.findByID('HutChair')!), false);
	assert.equal(overWater(world.findByID('CottageChair')!), false);
});

test('what is set on a table where a sitter rests its forearms moves aside on the top, or is left off with no room; a lantern hung over it stays', () => {
	// A chair south of the table, its sitter facing north over it.
	const table:DressingProp = { prop: 'table', x: 0, y: 0, z: 0, yaw: 0 };
	const chair:DressingProp = { prop: 'chair', x: 0, y: 0, z: 0.63, yaw: Math.PI };
	const candles:DressingProp = { prop: 'candles', x: 0, y: TABLE_TOP, z: 0, yaw: 0 };
	const lantern:DressingProp = { prop: 'hangingLantern', x: 0, y: TABLE_TOP, z: 0, yaw: 0 };
	const [, , moved, hung] = clearOfForearms([table, chair, candles, lantern]);
	assert.ok(Math.abs(moved!.x) > 0.2 && Math.abs(moved!.x) < 0.46, `the candles stand beside the sitter's arms, on the top: x ${moved!.x}`);
	assert.deepEqual(hung, lantern);
	const tankards:DressingProp = { ...candles, prop: 'tankards' };
	assert.deepEqual(clearOfForearms([table, chair, tankards]), [table, chair], 'the tankards find no room beside the arms on so small a table');
	assert.deepEqual(clearOfForearms([table, tankards]), [table, tankards], 'with no one to sit at it, nothing moves');
});

test('a lantern on a table goes to the corner away from the wall, on the sitter\'s side and off its forearms', () => {
	// A chair south of the table, its sitter facing north over it, a wall a little west.
	const table:DressingProp = { prop: 'table', x: 0, y: 0, z: 0, yaw: 0 };
	const chair:DressingProp = { prop: 'chair', x: 0, y: 0, z: 0.63, yaw: Math.PI };
	const lantern:DressingProp = { prop: 'lantern', x: -0.2, y: TABLE_TOP, z: -0.1, yaw: 0 };
	const [, , moved] = flamesAtOpenCorner([table, chair, lantern], (x) => x < -0.8);
	assert.ok(moved!.x > 0.2 && moved!.z > 0, `the lantern stands at the open end on the sitter's side: ${moved!.x}, ${moved!.z}`);
	assert.deepEqual(clearOfForearms([table, chair, moved!])[2], moved, 'clear of the arms');
	assert.deepEqual(flamesAtOpenCorner([table, { ...lantern, prop: 'hangingLantern' }], () => false)[1], { ...lantern, prop: 'hangingLantern' }, 'a lantern hung over it stays');
});

test('a route home goes through a door no lock holds, and the one heading in opens it', () => {
	const world = glen();
	const door = world.findNamed('HutDoor')!;
	const angler = body(world, 'Angler', 27.5, 22.8);
	const ways = cellWays(world);
	const route = findRoute(ways, angler, [23.5, 24.5], pointGoal([23.5, 27.5]));
	assert.ok(route && 'points' in route, `no way into the hut: ${JSON.stringify(route)}`);
	assert.equal(door.getComponent(Door)?.open, false);
	angler.transform.position.x = 23.5;
	angler.transform.position.z = 25.4;
	openDoorAhead(angler, { x: 40, z: 25.4 });
	assert.equal(door.getComponent(Door)?.open, false, 'not when heading away along the wall');
	openDoorAhead(angler, { x: 23.5, z: 27.5 });
	assert.equal(door.getComponent(Door)?.open, true);
	angler.transform.position.z = 27.4;
	openDoorAhead(angler, { x: 23.5, z: 27.5 });
	assert.equal(door.getComponent(Door)?.open, false, 'and shuts it behind itself once through');
});

test('whoever carries the key of a locked door walks to a chair behind it, opening it on the way', () => {
	const world = glen();
	const doorGo = world.findNamed('CottageDoor')!;
	const stranger = body(world, 'Stranger', 24.5, 9.5);
	assert.equal(tryInsert(stranger, instantiateDef(getDef('brass_key'))), true);
	const route = findRoute(cellWays(world), stranger, [24.5, 9.5], pointGoal([25.5, 6.5]));
	assert.ok(route && 'points' in route, `no way in with the key: ${JSON.stringify(route)}`);
	stranger.transform.position.z = 8.4;
	openDoorAhead(stranger, { x: 24.5, z: 6.5 });
	assert.equal(doorGo.getComponent(Door)?.open, true);
	assert.equal(doorGo.getComponent(Lock)?.locked, true, 'opening leaves the lock as it is');
});

test('a locked door still says what it takes', () => {
	const world = glen();
	assert.equal(world.findNamed('CottageDoor')?.getComponent(Lock)?.locked, true);
	const stranger = body(world, 'Stranger', 24.5, 9.5);
	const route = findRoute(cellWays(world), stranger, [24.5, 9.5], pointGoal([25.5, 6.5]));
	assert.ok(route && 'blockers' in route, `a way through a locked door: ${JSON.stringify(route)}`);
	assert.match(showNamingText(route.blockers[0]!.reason), /CottageDoor is locked/);
});

test('a route search past locked doors asks no one what anyone carries; the failure, shown, names who carries the key', () => {
	const world = glen();
	for (const go of [...world.objects]) {
		if (go.getComponent(Item)?.defID === 'brass_key') {
			world.remove(go);
		}
	}
	world.findNamed('HutDoor')!.addComponent(Lock, { keyID: 'brass' });
	const bram = body(world, 'Bram', 40.5, 12.5);
	assert.equal(tryInsert(bram, instantiateDef(getDef('brass_key'))), true);
	let asked = 0;
	world.canSeeInventoryOf = () => {
		asked++;
		return true;
	};
	const stranger = body(world, 'Stranger', 24.5, 9.5);
	const route = findRoute(cellWays(world), stranger, [24.5, 9.5], pointGoal([25.5, 6.5]));
	assert.ok(route && 'blockers' in route, `a way through a locked door: ${JSON.stringify(route)}`);
	assert.equal(asked, 0, 'the search only holds what it would say');
	const aliases = (id:string):string => ({ CottageDoor: 'BlueDoor', BrassKey: 'ShinyKey', Bram: 'OldBram' })[id] ?? id;
	assert.equal(showNamingText(route.blockers[0]!.reason, aliases), 'BlueDoor is locked — needs ShinyKey, carried by OldBram');
	assert.equal(asked, 1, 'asked once it is shown');
});

test('a lock is a condition for opening, from the sides it bars, and nothing more', () => {
	const world = glen();
	const doorGo = world.findNamed('CottageDoor')!;
	const door = doorGo.getComponent(Door)!;
	const lock = doorGo.getComponent(Lock)!;
	const ways = cellWays(world);
	const keeper = body(world, 'Keeper', 25.5, 6.5);
	const leaving = findRoute(ways, keeper, [25.5, 6.5], pointGoal([24.5, 9.5]));
	assert.ok(leaving && 'points' in leaving, `no way out: ${JSON.stringify(leaving)}`);

	keeper.transform.position.x = 24.5;
	keeper.transform.position.z = 6.6;
	openDoorAhead(keeper, { x: 24.5, z: 9.5 });
	assert.equal(door.open, true, 'it opens from inside');
	assert.equal(lock.locked, true, 'and that does not unlock it');
	door.syncCollision();
	world.reindex();

	const stranger = body(world, 'Stranger', 24.5, 8.4);
	const through = findRoute(ways, stranger, [24.5, 9.5], pointGoal([25.5, 6.5]));
	assert.ok(through && 'points' in through, `the lock bars passing through an open door: ${JSON.stringify(through)}`);
	assert.equal(interactDoor(stranger, doorGo), 'closed', 'anyone can close it');
	assert.equal(door.open, false);
	door.syncCollision();
	world.reindex();

	assert.match(interactDoor(stranger, doorGo), /locked/, 'and from outside it stays barred');
	assert.equal(door.open, false);
	const barred = findRoute(ways, stranger, [24.5, 9.5], pointGoal([25.5, 6.5]));
	assert.ok(barred && 'blockers' in barred, 'a way through a door locked from this side');
	openDoorAhead(stranger, { x: 24.5, z: 6.5 });
	assert.equal(door.open, false);

	assert.equal(tryInsert(stranger, instantiateDef(getDef('brass_key'))), true);
	assert.equal(useItem(stranger, findCarried(stranger, (it) => !!it.Key)!, doorGo).reason, 'opened');
	assert.equal(door.open, true, 'its key opens it');
	assert.equal(lock.locked, true, 'and it stays locked for the next one out there');
});

/** Walks `go` along a route to within reach of `to`, under physics, as the mover steers it. Returns where it ends up. */
function walkTo(world:DemoWorld, go:GameObject, to:GameObject):{ x:number; z:number; points:number[][] } {
	const here = go.transform.position;
	const goal = to.transform.position;
	const route = findRoute(cellWays(world), go, [here.x, here.z], pointGoal([goal.x, goal.z], USE_RANGE * 0.55));
	assert.ok(route && 'points' in route, `no way to ${to.id}: ${JSON.stringify(route)}`);
	const motor = go.getComponent(CharacterMotor)!;
	const npc = go.getComponent(NPCInput)!;
	const dt = 1 / 60;
	for (const [x, z] of route.points) {
		npc.destinationPoint = { x: x!, z: z! };
		for (let t = 0; t < 4 && Math.hypot(here.x - x!, here.z - z!) > motor.arriveEpsilon; t += dt) {
			openDoorAhead(go, { x: x!, z: z! });
			world.objects.forEach((o) => o.getComponent(Door)?.syncCollision());
			motor.update(dt);
			stepPhysics(world, dt);
			world.reindex();
		}
	}
	npc.destinationPoint = null;
	return { x: here.x, z: here.z, points: route.points as number[][] };
}

for (const [house, door, chair, bed, from] of [['Cottage', 'CottageDoor', 'CottageChair', 'CottageBed', [24.5, 9.5]], ['Hut', 'HutDoor', 'HutChair', 'HutBed', [23.5, 24.5]]] as const) {
	test(`a body walks through the door of ${house} to its chair and its bed, and back out, under physics`, () => {
		const world = glen();
		const doorGo = world.findNamed(door)!;
		doorGo.getComponent(Door)!.open = true;
		doorGo.getComponent(Door)!.syncCollision();
		world.reindex();
		for (const name of [chair, bed]) {
			const go = body(world, `Walker${name}`, from[0], from[1]);
			const seat = world.findByID(name)!;
			const end = walkTo(world, go, seat);
			const off = distanceXZ(end, seat);
			assert.ok(off <= USE_RANGE * 0.55 + 0.4, `stuck at ${end.x.toFixed(2)}, ${end.z.toFixed(2)}, ${off.toFixed(2)} m off ${name}, on ${JSON.stringify(end.points)}`);
			world.remove(go);
			world.reindex();
		}
	});
}

test('a door locked from both sides opens for whoever carries its key, and comes unlocked when the key is used', () => {
	const world = built(DUNGEON_CHUNKS);
	const doorGo = world.findNamed('CryptGate')!;
	const go = body(world, 'Knight', doorGo.transform.position.x, doorGo.transform.position.z + 1);
	assert.equal(doorGo.getComponent(Door)?.opensFrom(go, go.transform.position), false, 'not without its key');
	assert.equal(tryInsert(go, instantiateDef(getDef('iron_key'))), true);
	assert.equal(doorGo.getComponent(Door)?.opensFrom(go, go.transform.position), true, 'its key, carried, opens it');
	assert.equal(useItem(go, findCarried(go, (it) => !!it.Key)!, doorGo).reason, 'unlocked');
	assert.equal(doorGo.getComponent(Lock)?.locked, false);
});

test('BridgeKeeper carries one key, and the spare lies hidden by the woodpile', () => {
	const world = glen();
	const keeper = GLEN.characters.find((member) => member.id === 'BridgeKeeper')!;
	assert.ok(keeper.body.packLoot?.some((loot) => loot.name === 'CottageKey' && loot.defID === 'brass_key'));
	const spare = world.findNamed('SpareKey')!.transform.position;
	const piles = planProps(world.terrain).filter((spot) => spot.prop === 'woodpile');
	assert.ok(piles.some((pile) => distanceXZ(spare, pile) < 1.2), `the spare is by no woodpile: ${spare.x}, ${spare.z}`);
	assert.equal(world.objects.filter((go) => go.getComponent(Named)?.id === 'CottageKey').length, 0, 'only the spare lies about');
});

test('the forager starts on the T where the trail meets the road to the bridge, on the keeper\'s bank', () => {
	const terrain = glen().terrain;
	const [tx, tz] = GLEN.characters.find((member) => member.id === 'Forager')!.body.cell;
	const at = terrain.tileCenter({ tx, tz });
	const { lines } = planRoads(terrain);
	const meeting = lines.filter((l) => {
		const dx = Math.max(Math.min(l.a.x, l.b.x) - at.x, 0, at.x - Math.max(l.a.x, l.b.x));
		const dz = Math.max(Math.min(l.a.z, l.b.z) - at.z, 0, at.z - Math.max(l.a.z, l.b.z));
		return Math.hypot(dx, dz) < 0.51;
	});
	assert.ok(meeting.some((l) => l.a.z === l.b.z), 'no road running east and west here');
	assert.ok(meeting.some((l) => l.a.x === l.b.x), 'no road running north and south here');
	assert.ok(at.z < 20, 'not on the north bank');
});

test('someone settled holds the seat and is not solid; getting up frees both', () => {
	const world = glen();
	const seat = world.findByID('HutChair')!;
	const go = body(world, 'Angler', seat.transform.position.x + 0.6, seat.transform.position.z + 0.6);
	const seated = go.getComponent(Seated)!;
	seated.settle(seat);
	assert.deepEqual(seat.getComponent(Furniture)?.occupants, [go]);
	assert.equal(go.getComponent(BoxCollider)?.enabled, false);
	assert.equal(seated.resting, true);
	assert.equal(seated.asleep, false);
	for (let i = 0; i < 100; i++) {
		seated.lateUpdate(0.02);
	}
	assert.ok(distanceXZ(go, seat) < 1e-6, 'off its seat');
	seated.stand();
	assert.equal(seated.resting, false);
	assert.equal(seated.held, true, 'still getting up');
	for (let i = 0; i < 100; i++) {
		seated.lateUpdate(0.02);
	}
	assert.equal(seated.held, false);
	assert.deepEqual(seat.getComponent(Furniture)?.occupants, [null]);
	assert.equal(go.getComponent(BoxCollider)?.enabled, true);
	assert.equal(world.blocker(go, go.transform.position.x, go.transform.position.z), undefined, 'stood up inside something');
});

test('in bed it sleeps, and wakes by itself when told to', () => {
	const world = glen();
	const bed = world.findByID('HutBed')!;
	const go = body(world, 'Angler', bed.transform.position.x, bed.transform.position.z - 1);
	const seated = go.getComponent(Seated)!;
	seated.settle(bed, { seconds: 10 });
	assert.equal(seated.asleep, false, 'not until it lies down');
	for (let i = 0; i < 100; i++) {
		seated.lateUpdate(0.02);
	}
	assert.equal(seated.asleep, true);
	seated.update();
	assert.equal(seated.asleep, true, 'not yet');
	world.time += 11;
	seated.update();
	assert.equal(seated.asleep, false);
});

test('a bed is got into by its nearer open edge, the sleeper facing it, and left by the same edge', () => {
	const world = glen();
	const bed = world.findByID('HutBed')!;
	const { x, z } = bed.transform.position;
	const north = body(world, 'North', x, z - 1).getComponent(Seated)!;
	north.settle(bed);
	assert.equal(north.side, -1, 'the bed lies east and west, so its right is south');
	const south = body(world, 'South', x, z + 1).getComponent(Seated)!;
	south.settle(bed);
	assert.equal(south.side, -1, 'a wall stands to the south');
	for (let i = 0; i < 100; i++) {
		north.lateUpdate(0.02);
	}
	assert.equal(north.side, -1);
	north.stand();
	for (let i = 0; i < 100; i++) {
		north.lateUpdate(0.02);
	}
	const up = north.gameObject.transform.position;
	assert.ok(up.z < z - 0.5, `got up at ${up.x}, ${up.z}`);
});

test('a bed open on both sides takes whichever edge is nearer', () => {
	const world = glen();
	const bed = world.findByID('HutBed')!;
	bed.transform.localPosition = { x: 18.5, y: 0, z: 14.5 };
	const north = body(world, 'North', 18.5, 13.5).getComponent(Seated)!;
	north.settle(bed);
	assert.equal(north.side, -1);
	const south = body(world, 'South', 18.5, 15.5).getComponent(Seated)!;
	south.settle(bed);
	assert.equal(south.side, 1);
});

test('the lean-to is solid, and its Bedroll is got into from the open front, between it and Campfire', () => {
	const world = glen();
	const bed = world.findByID('Bedroll')!;
	const fire = world.findNamed('Campfire')!.transform.position;
	const b = bed.transform.position;
	const go = body(world, 'Forager', fire.x + 1.5, fire.z);
	const spot = approachSpot(bed, go)!;
	assert.ok(spot, 'it can be reached');
	assert.ok(spot.z > b.z && spot.z < fire.z, `in front of it, short of the fire: ${spot.x.toFixed(2)}, ${spot.z.toFixed(2)}`);
	assert.equal(canStand(world, go, b.x, b.z - 0.5), false, 'no standing under the low back of the lean-to');
});

test('coming from the door, a body stands beside CottageBed on the side it can get to, and sits on that edge', () => {
	const world = glen();
	const bed = world.findByID('CottageBed')!;
	const b = bed.transform.position;
	const right = yawToForward(bed.transform.yaw - Math.PI / 2);
	const go = body(world, 'Keeper', 24.5, 6.5);
	const spot = approachSpot(bed, go)!;
	const toRight = (p:XZ):number => (p.x - b.x) * right.x + (p.z - b.z) * right.z;
	/** How far a point is out to the side of the bed the body came to. */
	const beside = (p:XZ):number => toRight(p) * Math.sign(toRight(spot));
	assert.ok(beside(spot) > 0.4, `not beside it: ${spot.x.toFixed(2)}, ${spot.z.toFixed(2)} of a bed at ${b.x.toFixed(2)}, ${b.z.toFixed(2)}`);
	go.transform.position.x = spot.x;
	go.transform.position.z = spot.z;
	const seated = go.getComponent(Seated)!;
	seated.settle(bed);
	for (let i = 0; i < 40; i++) {
		seated.lateUpdate(0.02);
	}
	assert.ok(beside(go.transform.position) > 0.1, `sat on the far edge: ${beside(go.transform.position).toFixed(2)} m to its side`);
	for (let i = 0; i < 80; i++) {
		seated.lateUpdate(0.02);
	}
	seated.stand();
	for (let i = 0; i < 100; i++) {
		seated.lateUpdate(0.02);
	}
	assert.ok(beside(go.transform.position) > 0.4, `got up over the far edge: ${beside(go.transform.position).toFixed(2)} m to its side`);
});

test('the side of a chair or bed a body goes to is the nearer one, unless that has no room', () => {
	const world = glen();
	const chair = world.findByID('RiverChair')!;
	const c = chair.transform.position;
	const east = body(world, 'East', c.x + 3, c.z);
	const west = body(world, 'West', c.x - 3, c.z);
	assert.ok(approachSpot(chair, east)!.x > c.x, 'not the east side, coming from the east');
	assert.ok(approachSpot(chair, west)!.x < c.x, 'not the west side, coming from the west');
	const bed = world.findByID('HutBed')!;
	const fromSouth = body(world, 'South', bed.transform.position.x, bed.transform.position.z + 0.3);
	assert.ok(approachSpot(bed, fromSouth)!.z < bed.transform.position.z, 'the south side is against the wall');
});

for (const [name, door, from] of [['CottageChair', 'CottageDoor', [24.5, 9.5]], ['CottageBed', 'CottageDoor', [24.5, 9.5]], ['HutBed', 'HutDoor', [23.5, 24.5]], ['RiverChair', 'HutDoor', [23.5, 24.5]]] as const) {
	test(`there is a walkable way to stand beside ${name}`, () => {
		const world = glen();
		const doorGo = world.findNamed(door)!;
		doorGo.getComponent(Door)!.open = true;
		doorGo.getComponent(Door)!.syncCollision();
		world.reindex();
		const go = body(world, 'Walker', from[0], from[1]);
		assert.ok(approachSpot(world.findByID(name)!, go), 'no spot beside it can be walked to');
	});
}

test('locked out, or with no way to either side, there is no spot to walk to', () => {
	const world = glen();
	const stranger = body(world, 'Stranger', 24.5, 9.5);
	assert.equal(approachSpot(world.findByID('CottageChair')!, stranger), undefined);
});

test('coming from either side, a body goes to that side of a bed with room on both', () => {
	const world = glen();
	world.terrain.addProp({ prop: 'bed', x: 18.5, y: 0, z: 14.5, yaw: Math.PI / 2, name: 'MeadowBed' });
	syncDressingColliders(world);
	syncFurniture(world);
	world.reindex();
	const bed = world.findByID('MeadowBed')!;
	const b = bed.transform.position;
	assert.ok(approachSpot(bed, body(world, 'South', 18.5, 16.5))!.z > b.z, 'not the south side');
	assert.ok(approachSpot(bed, body(world, 'North', 18.5, 12.5))!.z < b.z, 'not the north side');
});

test('the Cottage\'s shelves share out the books its door names, and taking one down leaves the rest', () => {
	const world = glen();
	const shelves = ['CottageBookshelf', 'CottageBookshelf2', 'CottageBookshelf3'].map((id) => world.findByID(id)!.getComponent(Container)!.contents.map((book) => book.name));
	assert.deepEqual(shelves, [['Almanac', 'TollBook', 'KeepersLog', 'GlenLaws'], ['RiverTales', 'RiverChart', 'KnotBook', 'MushroomLore'], ['OldSongs', 'RiddleBook']]);
	const shelf = world.findByID('CottageBookshelf')!;
	const bag = shelf.getComponent(Container)!;
	const go = body(world, 'Keeper', shelf.transform.position.x, shelf.transform.position.z + 1);
	assert.match(showNamingText(takeFromChest(go, chestHolding(shelf, 'Almanac')!)), /took Almanac/);
	assert.equal(bag.contents.length, 3);
	assert.ok(findCarried(go, (it) => it.defID === 'almanac'));
});

test('someone with a book open is reading until it walks off, the sitting ends, or it falls asleep', () => {
	const world = glen();
	const go = body(world, 'Keeper', 18.5, 14.5);
	const reading = go.addComponent(Reading);
	const book = instantiateDef(getDef('almanac'));
	assert.equal(tryInsert(go, book), true);
	assert.match(showNamingText(useItem(go, book, null).reason), /^you read: "/);
	assert.equal(reading.active, true);
	assert.ok(tagsOf(go).includes('reading'), 'a watch can tell');
	assert.ok(findCarried(go, (it) => it.defID === 'almanac'), 'reading does not use it up');
	assert.equal(readPage(instantiateDef(getDef('silver_trout'))), undefined);
	reading.update();
	assert.equal(reading.active, true);
	world.time += 301;
	reading.update();
	assert.equal(reading.active, false, 'the sitting is over');
	assert.ok(!tagsOf(go).includes('reading'));
	assert.match(examineWorld(world.findNamed('FireMushroom')!), /orange cap/i);
});

test('a meal\'s orb fills by walking to the seller, then having the food, then eating it', () => {
	const world = glen();
	const eater = body(world, 'Forager', 18.5, 14.5);
	body(world, 'Angler', 27.5, 14.5);
	const goals:unknown[] = [{ until: () => false }];
	const state = { bargainDone: false };
	const host = { world, arc: { character: () => ({ persona: { goals } }) }, sceneState: () => state } as unknown as GameHost;
	const progress = ():number => mealProgress(host, 'Forager', 'Angler', 'SilverTrout');
	assert.equal(progress(), 0, 'it has not set out');
	eater.transform.position.x = 23;
	assert.equal(progress(), 0.25, 'halfway to the seller is a quarter of the line');
	eater.transform.position.x = 27.5;
	assert.equal(progress(), 0.5, 'at the seller is half');
	assert.equal(tryInsert(eater, instantiateDef(getDef('silver_trout'))), true);
	assert.equal(progress(), 0.75, 'having it is three quarters');
	goals.length = 0;
	assert.equal(progress(), 1, 'eating it, which ends the goal, is all of it');
});

test('foods are food, what a market sells too, and a potion is not', () => {
	for (const id of ['silver_trout', 'fire_mushroom', 'moon_mushroom', 'apple', 'pear', 'plum', 'loaf', 'bun', 'pie', 'cake']) {
		assert.equal(isFood(instantiateDef(getDef(id))), true, id);
	}
	assert.equal(isFood(instantiateDef(getDef('health_potion'))), false);
});

test('eating fills, takes one off the stack, and each food does its own thing', () => {
	const world = glen();
	const go = body(world, 'Forager', 18.5, 14.5);
	const feed = (id:string):string => {
		const item = instantiateDef(getDef(id));
		assert.equal(tryInsert(go, item), true);
		const held = findCarried(go, (it) => it.defID === id)!;
		const result = useItem(go, held, null);
		assert.equal(result.ok, true, showNamingText(result.reason));
		assert.equal(findCarried(go, (it) => it.defID === id), null, `${id} still carried`);
		return showNamingText(result.reason);
	};
	assert.equal(go.getComponent(Belly), undefined, 'hungry only from a meal on, or from the spawn');
	assert.match(feed('cooked_trout'), /full/);
	const belly = go.getComponent(Belly)!;
	assert.equal(belly.hungry, false);
	assert.equal(belly.haste, 0);
	assert.equal(belly.luck, 0);
	feed('fire_mushroom');
	assert.equal(belly.haste, 0.25, 'a quarter faster');
	assert.deepEqual(belly.ate, ['cooked_trout', 'fire_mushroom'], 'it knows what it has eaten');
	feed('moon_mushroom');
	assert.ok(belly.luck > 0, 'luckier');
	const twentyMinutes = 20 * 60;
	assert.ok(belly.fullUntil > world.time + twentyMinutes - 1 && belly.fullUntil <= world.time + twentyMinutes);
});

test('a raw trout will not be eaten: on the campfire spit it cooks in 10 seconds and burns in two minutes', () => {
	const world = glen();
	const go = body(world, 'Forager', 5.5, 11.2);
	assert.equal(tryInsert(go, instantiateDef(getDef('silver_trout'))), true);
	const raw = findCarried(go, (it) => it.defID === 'silver_trout')!;
	assert.match(showNamingText(useItem(go, raw, null).reason), /raw/);
	const fire = world.findNamed('Campfire')!;
	const campfire = fire.getComponent(Campfire)!;
	// Into the fire as into a chest: food only, one at a time.
	const intoFire = (thing:string):string | undefined => {
		return transferRefusal({ verb: 'drop', thing, from: go, to: fire }, (id) => id);
	};
	assert.equal(tryInsert(go, instantiateDef(getDef('brass_key'))), true);
	assert.match(intoFire('BrassKey') ?? '', /only food/);
	assert.equal(intoFire('SilverTrout'), undefined);
	assert.equal(useItem(go, raw, fire).ok, true);
	campfire.update();
	assert.equal(findCarried(go, (it) => it.defID === 'silver_trout'), null, 'off the hand, onto the spit');
	const onSpit = ():string | undefined => campfire.onSpit?.defID;
	assert.equal(onSpit(), 'silver_trout');
	assert.equal(useItem(go, instantiateDef(getDef('silver_trout')), fire).ok, false, 'one at a time');
	world.time += 9;
	campfire.update();
	assert.equal(onSpit(), 'silver_trout');
	world.time += 1;
	campfire.update();
	assert.equal(onSpit(), 'cooked_trout');
	world.time += 109;
	campfire.update();
	assert.equal(onSpit(), 'cooked_trout', 'not burnt short of two minutes');
	world.time += 1;
	campfire.update();
	assert.equal(onSpit(), 'burnt_trout', 'two minutes on the fire');
	assert.equal(isFood(instantiateDef(getDef('burnt_trout'))), false);
	// Taken off the spit as out of a chest: what is on it, and only that.
	const offFire = (thing:string):string | undefined => {
		return transferRefusal({ verb: 'pick_up', thing, from: fire, to: go }, (id) => id);
	};
	assert.equal(offFire('BurntTrout'), undefined);
	assert.match(offFire('CookedTrout') ?? '', /has no/);
	assert.match(showNamingText(takeFromChest(go, chestHolding(fire, 'BurntTrout')!)), /^took BurntTrout/);
	assert.equal(campfire.onSpit, undefined, 'taken off, the spit is free');
});

test('a hungry spawn is hungry until it eats', () => {
	const go = new GameObject('Eater');
	new DemoWorld().add(go);
	const belly = go.addComponent(Belly);
	assert.equal(belly.hungry, true);
	belly.eat('silver_trout', 'food', 0);
	assert.equal(belly.hungry, false);
});

test('a fire mushroom makes a body walk 25% faster', () => {
	const world = glen();
	const go = body(world, 'Forager', 18.5, 14.5);
	const motor = go.getComponent(CharacterMotor)!;
	const rb = go.getComponent(Rigidbody)!;
	const stride = ():number => {
		go.getComponent(NPCInput)!.destinationPoint = { x: 18.5, z: 2.5 };
		motor.update(0.02);
		return Math.hypot(rb.velocity.x, rb.velocity.z);
	};
	const usual = stride();
	assert.ok(usual > 0);
	go.addComponent(Belly).eat('fire_mushroom', 'swift', 0.25);
	assert.ok(Math.abs(stride() / usual - 1.25) < 1e-6);
});

test('fishing again from the chair it already holds keeps it there, rod out', async () => {
	const world = glen();
	const seat = world.findByID('RiverChair')!;
	const go = body(world, 'Angler', seat.transform.position.x, seat.transform.position.z);
	const seated = go.getComponent(Seated)!;
	seated.settle(seat);
	const result = await fishVerb({} as GameHost).handler({ body: go, verb: 'fish' } as never);
	assert.equal(result.status, 'ok', showNamingText(result.reason ?? ''));
	assert.equal(seated.seatID, 'RiverChair');
	assert.equal(seated.rod, true);
});

test('a felling blow leaves the seat and shuts the book, and leaves the body not solid', () => {
	const world = glen();
	const seat = world.findByID('HutChair')!;
	const go = body(world, 'Angler', seat.transform.position.x, seat.transform.position.z);
	const seated = go.getComponent(Seated)!;
	seated.settle(seat);
	go.addComponent(Reading).open('almanac');
	go.addComponent(Vitals, { hp: 0, maxHP: 10 });
	// As `wound` leaves it: the knock's flash running, the host told.
	go.addComponent(HurtFlash).strike(0, 0, world.time);
	onStruck({ world, arc: null } as never, { by: go, target: go, verb: 'stab', how: 'hit', down: true });
	world.time += 1;
	go.getComponent(HurtFlash)!.update(0);
	assert.equal(go.getComponent(Reading)!.active, false);
	for (let i = 0; i < 100; i++) {
		seated.lateUpdate(0.02);
	}
	assert.equal(seated.held, false);
	assert.ok(!seat.getComponent(Furniture)?.occupants.some((go) => go));
	assert.equal(go.getComponent(BoxCollider)?.enabled, false);
});

test('a key opening a door locked from one side says opened, not unlocked', () => {
	const world = glen();
	const doorGo = world.findNamed('CottageDoor')!;
	const lock = doorGo.getComponent(Lock)!;
	const outside = body(world, 'Visitor', doorGo.transform.position.x, doorGo.transform.position.z + 1);
	assert.equal(equipItem(outside, instantiateDef(getDef('brass_key')), world), null);
	assert.equal(interactDoor(outside, doorGo), 'opened');
	assert.equal(lock.locked, true);
});

test('fishing brings a trout at even chances, and luck makes it likelier', (t) => {
	const world = glen();
	const seat = world.findByID('RiverChair')!;
	const go = body(world, 'Angler', seat.transform.position.x, seat.transform.position.z);
	const seated = go.getComponent(Seated)!;
	const caught:string[] = [];
	world.caught = (character, name) => caught.push(name);
	seated.settle(seat, { rod: true });
	const chance = t.mock.method(world, 'chance', () => 0);
	const bite = (roll:number):void => {
		chance.mock.mockImplementation(() => roll);
		world.time += 61;
		seated.lateUpdate(0.02);
	};
	seated.lateUpdate(0.02);
	seated.lateUpdate(0.02);
	assert.deepEqual(caught, [], 'no bite the moment the line goes out');
	bite(0.6);
	assert.deepEqual(caught, [], 'a 0.6 is no catch at even chances');
	bite(0.4);
	assert.deepEqual(caught, ['SilverTrout']);
	assert.ok(findCarried(go, (it) => it.defID === 'silver_trout'), 'it is in the bag');
	go.addComponent(Belly).eat('moon_mushroom', 'lucky', 0.25);
	bite(0.6);
	assert.equal(caught.length, 2, 'a 0.6 lands one with luck');
});
