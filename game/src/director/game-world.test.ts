import { captureWorld, GameObject, restoreWorld, Rigidbody, saveWorld, type WorldSave } from '@arc-director/kindling';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ArcDirector, Deal, showNamingText, TransferKind, type ArcResult, type Transfer, type WorldTransfers } from 'arc-director';
import { CharacterMotor } from '../characters/CharacterMotor';
import { PlayerInput } from '../characters/PlayerInput';
import { PlayerPilot } from '../characters/PlayerPilot';
import { NPCInput } from '../characters/NPCInput';
import { BoxCollider, HumanBody, Lock, Named, Wallet, lockedReason, idOf } from '../engine/components';
import { DemoWorld } from '../engine/demo-world';
import { Container } from '../items/item-components';
import { getDef } from '../items/defs';
import { instantiateDef } from '../items/instance';
import { itemMatchesName, listCarried, tryInsert } from '../items/inventory';
import type { GameHost } from './adapter';
import { Interior } from '../kit/houses/interior';
import { gameWorld } from './game-world';
import { doTransfer, setItemState, transferRefusal } from './items';

/** Why `transfers` refuse `move` made alone, by ids; nothing when they allow it. */
function refusal(transfers:WorldTransfers<GameObject> | undefined, move:Transfer<GameObject>):string | undefined {
	return transfers!.validateTransfer!(move, (id) => id, new Deal([move], 0, false));
}

function body(world:DemoWorld, id:string, x:number):GameObject {
	const go = new GameObject(id, 'Person');
	go.transform.localPosition = { x, y: 0, z: 0 };
	go.addComponent(Named, { id });
	go.addComponent(NPCInput);
	go.addComponent(CharacterMotor);
	go.addComponent(Rigidbody, { kinematic: true });
	go.addComponent(BoxCollider, { size: { x: 0.45, y: 1.1, z: 0.45 }, pad: 0.36 });
	go.addComponent(HumanBody, { pockets: go.addComponent(Container, { size: 8 }) });
	world.add(go);
	return go;
}

test('a thief steals what it sees in reach on someone, by the library\'s default alone', async () => {
	const world = new DemoWorld();
	const thief = body(world, 'Thief', 0);
	const bram = body(world, 'Bram', 1);
	assert.equal(tryInsert(bram, instantiateDef(getDef('apple'))), true);
	const host = { world, hooks: {} } as unknown as GameHost;
	const geography = gameWorld(host);
	assert.equal(geography.transfers!.canPickUp!(thief, 'Apple', bram), undefined, 'no rule of the game\'s on picking pockets');
	const director = new ArcDirector<GameObject>()
		.withVerbs((v) => v.addStock())
		.withWorld(geography)
		.withStealing()
		.withSight({ look: (body) => ({
			self: { id: 'Thief', point: [0, 0] },
			objects: body === thief ? [{ id: 'Bram', point: [1, 0], tags: ['character'] }] : [],
		}) })
		.addCharacter('Thief', { kit: { verbs: ['steal'] } })
		.addCharacter('Bram', { kit: { verbs: ['wait'] } });
	director.tick(0);
	const seen = director.getSight()!.seenBy(thief)!.objects[0];
	assert.deepEqual(seen.carrying?.map((row) => row.type), ['Apple'], 'a thief sees what Bram carries');
	let done:ArcResult | undefined;
	void director.character('Thief')!.perform({ verb: 'steal', args: { item: 'Apple', from: 'Bram' } }).then((r) => {
		done = r;
	});
	// Already in reach: the move ends on the next look.
	for (let i = 0; i < 20 && !done; i++) {
		director.tick(0.05);
		await new Promise((resolve) => setTimeout(resolve, 0));
	}
	assert.equal(done?.status, 'ok', showNamingText(done?.reason ?? ''));
	assert.ok(listCarried(thief).some((it) => itemMatchesName(it, 'Apple')));
	// As the adapter wires it: the thief knows Bram carries the key; Bram, not the thief.
	world.canSeeInventoryOf = (viewer, holder) => !!director.getWorldVerbs()?.canSeeInventoryOf(idOf(viewer), idOf(holder));
	assert.equal(tryInsert(bram, instantiateDef(getDef('brass_key'))), true);
	const lock = new GameObject('Gate').addComponent(Lock, { keyID: 'brass' });
	// Each mind reads it in its own names: never the item's display name, never an id it does not call it by.
	const aliases = (id:string):string => ({ BrassKey: 'ShinyKey', Bram: 'OldBram' })[id] ?? id;
	assert.equal(showNamingText(lockedReason(world, lock, thief), aliases), 'locked — needs ShinyKey, carried by OldBram');
	assert.equal(showNamingText(lockedReason(world, lock, thief)), 'locked — needs BrassKey, carried by Bram');
	assert.equal(showNamingText(lockedReason(world, lock, bram), aliases), 'locked — needs ShinyKey');
	director.dispose();
});

test('a transfer from nothing makes gold or an item, one into nothing deletes it, and each is taken back by its undo', () => {
	const world = new DemoWorld();
	const bram = body(world, 'Bram', 0);
	const mira = body(world, 'Mira', 1);
	const host = { world, hooks: {} } as unknown as GameHost;
	bram.addComponent(Wallet).coins = 10;
	assert.equal(tryInsert(bram, instantiateDef(getDef('apple'))), true);
	const has = (go:GameObject, name:string):boolean => listCarried(go).some((it) => itemMatchesName(it, name));
	const move = (thing:string, quantity:number, from?:GameObject, to?:GameObject):Transfer<GameObject> => ({ verb: 'transfer', kind: from === undefined ? TransferKind.Make : to === undefined ? TransferKind.Destroy : TransferKind.Move, thing, quantity, from, to });
	/** `m` made, as the game's rules allow it, or why not; how to take it back. */
	const make = (m:Transfer<GameObject>):string | (()=>void) => {
		const no = transferRefusal(m, (id) => id);
		return no === undefined ? doTransfer(host, m) : no;
	};
	const undoGold = make(move('gold', 4, bram)) as ()=>void;
	const undoApple = make(move('Apple', 1, bram)) as ()=>void;
	assert.deepEqual([bram.getComponent(Wallet)!.coins, has(bram, 'Apple')], [6, false]);
	undoApple();
	undoGold();
	assert.deepEqual([bram.getComponent(Wallet)!.coins, has(bram, 'Apple')], [10, true], 'given back');
	const undoMade = make(move('Apple', 2, undefined, mira)) as ()=>void;
	make(move('gold', 4, undefined, mira));
	assert.deepEqual([mira.getComponent(Wallet)!.coins, listCarried(mira).filter((it) => itemMatchesName(it, 'Apple')).reduce((n, it) => n + it.count, 0)], [4, 2]);
	undoMade();
	assert.equal(has(mira, 'Apple'), false, 'what was made is taken back');
	assert.equal(make(move('gold', 99, bram)), 'Bram has only 10 gold');
	assert.match(String(make(move('Unicorn', 1, undefined, mira))), /no such thing as Unicorn/);
});

test('an item\'s state splits one copy off its stack, stacks only with its like, and goes with it by id', () => {
	const world = new DemoWorld();
	const bram = body(world, 'Bram', 0);
	const mira = body(world, 'Mira', 1);
	const host = { world, hooks: {} } as unknown as GameHost;
	const apples = { ...instantiateDef(getDef('apple')), count: 3 };
	assert.equal(tryInsert(bram, apples), true);
	const bitten = setItemState(bram, apples.id, { remaining: 0.5 });
	assert.ok(bitten.ok && bitten.itemID !== apples.id, 'a copy of its own');
	assert.deepEqual(listCarried(bram).map((it) => [it.count, it.state]), [[2, undefined], [1, { remaining: 0.5 }]]);
	doTransfer(host, { verb: 'give', thing: 'Apple', itemID: bitten.itemID, from: bram, to: mira });
	assert.deepEqual(listCarried(mira).map((it) => [it.id, it.state]), [[bitten.itemID, { remaining: 0.5 }]], 'the bitten one, by its id');
	assert.equal(tryInsert(mira, { ...instantiateDef(getDef('apple')) }), true);
	assert.equal(listCarried(mira).length, 2, 'a fresh apple does not stack with a bitten one');
	doTransfer(host, { verb: 'transfer', kind: TransferKind.Make, thing: 'Apple', state: { remaining: 0.5 }, to: mira });
	assert.deepEqual(listCarried(mira).map((it) => it.count), [2, 1], 'one made bitten stacks with the bitten one');
});

test('a house changes hands by its owner changing, only given or traded from its owner to someone, and a save keeps who owns it', () => {
	/** Bram and Mira, and Bram's Cottage. */
	const town = ():{ world:DemoWorld; bram:GameObject; mira:GameObject; cottage:Interior } => {
		const world = new DemoWorld();
		const house = new GameObject('Cottage', 'Building');
		house.addComponent(Named, { id: 'Cottage' });
		const cottage = house.addComponent(Interior, { owner: 'Bram' });
		world.add(house);
		return { world, bram: body(world, 'Bram', 0), mira: body(world, 'Mira', 1), cottage };
	};
	const { world, bram, mira, cottage } = town();
	const host = { world, hooks: {} } as unknown as GameHost;
	const transfers = gameWorld(host).transfers!;
	assert.deepEqual([transfers.getOwner!('Cottage'), transfers.getOwner!('Bram')], ['Bram', undefined]);
	const give = (from:GameObject, to:GameObject | undefined, verb = 'give'):Transfer<GameObject> => ({ verb, thing: 'Cottage', from, to });
	const refused = [give(mira, bram), give(bram, undefined), give(bram, mira, 'steal')].map((move) => transferRefusal(move, (id) => id));
	assert.deepEqual(refused, ['Cottage is not Mira\'s', 'Cottage can only be given or traded to someone', 'Cottage can only be given or traded to someone']);
	assert.deepEqual([transferRefusal(give(bram, mira), (id) => id), transferRefusal(give(bram, mira, 'trade'), (id) => id)], [undefined, undefined]);
	const fresh = captureWorld(world);
	const undo = doTransfer(host, give(bram, mira));
	assert.equal(cottage.owner, 'Mira');
	const saved = JSON.parse(JSON.stringify(saveWorld(world, fresh))) as WorldSave;
	undo();
	assert.equal(cottage.owner, 'Bram', 'taken back');
	const again = town();
	restoreWorld(again.world, saved, () => undefined);
	assert.equal(again.cottage.owner, 'Mira', 'loaded');
});

test('a thing takes in what its controls use up, a press uses that stock first, anyone takes it out, and a save keeps it', async () => {
	/** A cage, and Bram with three apples; `fresh` is the world before anything was put in. */
	const stage = ():{ world:DemoWorld; bram:GameObject; cage:GameObject } => {
		const world = new DemoWorld();
		const bram = body(world, 'Bram', 0);
		const cage = new GameObject('Cage', 'Cage');
		cage.addComponent(Named, { id: 'Cage' });
		world.add(cage);
		return { world, bram, cage };
	};
	const apples = (go:GameObject):number => listCarried(go).filter((it) => itemMatchesName(it, 'Apple')).reduce((n, it) => n + it.count, 0);
	const { world, bram, cage } = stage();
	const fresh = captureWorld(world);
	assert.equal(tryInsert(bram, instantiateDef(getDef('apple'), 3)), true);
	const host = { world, hooks: {} } as unknown as GameHost;
	const transfers = gameWorld(host).transfers!;
	const director = new ArcDirector<GameObject>()
		.withVerbs((v) => v.addStock())
		.withWorld(gameWorld(host))
		.withControls()
		.addCharacter('Bram', { kit: { verbs: ['wait'] } });
	host.arc = director;
	director.tick(0);
	const drop:Transfer<GameObject> = { verb: 'drop', thing: 'Apple', quantity: 2, from: bram, to: cage };
	assert.equal(refusal(transfers, drop), 'Cage cannot hold things', 'nothing it uses up yet');
	director.getControls()!.addPanel({ on: 'Cage', rows: [{ kind: 'button', name: 'Send', arc: [], uses: { Apple: 1 } }] });
	assert.equal(refusal(transfers, drop), undefined);
	transfers.transfer(drop);
	assert.deepEqual([apples(cage), apples(bram)], [2, 1]);
	assert.equal((await director.getControls()!.press('Cage', 'Send', 'Bram')).status, 'ok');
	assert.deepEqual([apples(cage), apples(bram)], [1, 1], 'its stock first');
	const take:Transfer<GameObject> = { verb: 'pick_up', thing: 'Apple', from: cage, to: bram };
	transfers.transfer({ verb: 'drop', thing: 'Apple', from: bram, to: cage });
	assert.equal(refusal(transfers, take), undefined, 'anyone takes stock out');
	transfers.transfer(take);
	assert.deepEqual([apples(cage), apples(bram)], [1, 1]);
	const bell = new GameObject('Bell', 'Bell');
	bell.addComponent(Named, { id: 'Bell' });
	world.add(bell);
	assert.equal(refusal(transfers, { ...take, from: bell }), 'Bell is not loot');
	const save = saveWorld(world, fresh);
	director.dispose();
	const again = stage();
	restoreWorld(again.world, JSON.parse(JSON.stringify(save)) as WorldSave, () => undefined);
	assert.equal(apples(again.cage), 1);
});

/** A world with Pell and Mira, a cage whose Send uses up `uses`, and the director that runs its controls. */
function cageStage(uses:{ [item:string]:number }):{ world:DemoWorld; pell:GameObject; mira:GameObject; cage:GameObject; director:ArcDirector<GameObject> } {
	const world = new DemoWorld();
	const [pell, mira] = [body(world, 'Pell', 0), body(world, 'Mira', 1)];
	const cage = new GameObject('Cage', 'Cage');
	cage.addComponent(Named, { id: 'Cage' });
	world.add(cage);
	const host = { world, hooks: {} } as unknown as GameHost;
	const director = new ArcDirector<GameObject>()
		.withVerbs((v) => v.addStock())
		.withWorld(gameWorld(host))
		.withControls()
		.addCharacter('Pell', { kit: { verbs: ['wait'] } });
	host.arc = director;
	director.tick(0);
	director.getControls()!.addPanel({ on: 'Cage', rows: [{ kind: 'button', name: 'Send', arc: [], uses }] });
	return { world, pell, mira, cage, director };
}

/** How many `name` `go` carries or holds, over every stack. */
function countIn(go:GameObject, name:string):number {
	return listCarried(go).filter((it) => itemMatchesName(it, name)).reduce((n, it) => n + it.count, 0);
}

test('a drop or give by kind with a quantity counts and moves every stack of it', () => {
	const { pell, mira, cage, director } = cageStage({ BoneShard: 1 });
	const transfers = director.world!.transfers!;
	// A bone shard does not stack: three are three stacks.
	for (let i = 0; i < 3; i++) {
		assert.equal(tryInsert(pell, instantiateDef(getDef('bone_shard'))), true);
	}
	const give:Transfer<GameObject> = { verb: 'give', thing: 'BoneShard', quantity: 2, from: pell, to: mira };
	assert.equal(refusal(transfers, give), undefined);
	const undo = transfers.transfer(give);
	assert.deepEqual([countIn(pell, 'BoneShard'), countIn(mira, 'BoneShard')], [1, 2]);
	undo();
	assert.deepEqual([countIn(pell, 'BoneShard'), countIn(mira, 'BoneShard')], [3, 0], 'its undo takes every one back');
	const drop:Transfer<GameObject> = { verb: 'drop', thing: 'BoneShard', quantity: 3, from: pell, to: cage };
	assert.equal(refusal(transfers, drop), undefined);
	transfers.transfer(drop);
	assert.deepEqual([countIn(pell, 'BoneShard'), countIn(cage, 'BoneShard')], [0, 3]);
	assert.equal(refusal(transfers, { ...give, from: mira, to: pell }), 'Mira has no BoneShard');
	transfers.transfer({ verb: 'give', thing: 'BoneShard', from: cage, to: mira });
	assert.equal(refusal(transfers, { ...drop, from: cage, to: pell, verb: 'give', quantity: 3 }), 'Cage has only 2 BoneShard');
	director.dispose();
});

test('a press uses up the thing\'s stock first, then what its presser carries for what is missing', async () => {
	const { pell, cage, director } = cageStage({ BoneShard: 1, GhoulClaw: 1 });
	const transfers = director.world!.transfers!;
	assert.equal(tryInsert(pell, instantiateDef(getDef('bone_shard'))), true);
	assert.equal(tryInsert(pell, instantiateDef(getDef('bone_shard'))), true);
	assert.equal(tryInsert(pell, instantiateDef(getDef('ghoul_claw'))), true);
	transfers.transfer({ verb: 'drop', thing: 'BoneShard', from: pell, to: cage });
	assert.deepEqual([countIn(cage, 'BoneShard'), countIn(pell, 'BoneShard'), countIn(pell, 'GhoulClaw')], [1, 1, 1]);
	const pressed = await director.getControls()!.press('Cage', 'Send', 'Pell');
	assert.equal(pressed.status, 'ok', showNamingText(pressed.reason ?? ''));
	assert.deepEqual([countIn(cage, 'BoneShard'), countIn(pell, 'BoneShard'), countIn(pell, 'GhoulClaw')], [0, 1, 0], 'the cage\'s shard and Pell\'s claw');
	director.dispose();
});

test('a press counts and takes what its presser carries loose or in a pack, and a basket under another name takes in what it uses up', async () => {
	const world = new DemoWorld();
	const pell = new GameObject('Pell', 'Person');
	pell.addComponent(Named, { id: 'Pell' });
	const loose = pell.addComponent(Container, { size: 4 });
	const human = pell.addComponent(HumanBody);
	world.add(pell);
	const pack = instantiateDef(getDef('traveler_pack'));
	pack.Container!.contents.push(instantiateDef(getDef('apple')));
	human.slots.back = pack;
	loose.contents.push(instantiateDef(getDef('apple')));
	const basket = new GameObject('HutBasket', 'Basket');
	basket.addComponent(Named, { id: 'HutBasket' });
	world.add(basket);
	const host = { world, hooks: {} } as unknown as GameHost;
	const geography = gameWorld(host);
	const director = new ArcDirector<GameObject>().withVerbs((v) => v.addStock()).withWorld({ ...geography, find: (id) => (id === 'Basket' ? basket : geography.find(id)) }).withControls().addCharacter('Pell', { kit: { verbs: ['wait'] } });
	host.arc = director;
	director.tick(0);
	assert.equal(director.getInventory()!.countOf('Pell', 'Apple'), 2, 'loose and in the pack');
	director.getControls()!.addPanel({ on: 'Basket', rows: [{ kind: 'button', name: 'Send', arc: [], uses: { Apple: 2 } }] });
	const pressed = await director.getControls()!.press('Basket', 'Send', 'Pell');
	assert.equal(pressed.status, 'ok', showNamingText(pressed.reason ?? ''));
	assert.equal(listCarried(pell).filter((it) => itemMatchesName(it, 'Apple')).length + pack.Container!.contents.length, 0);
	tryInsert(pell, instantiateDef(getDef('apple')));
	assert.equal(refusal(geography.transfers, { verb: 'drop', thing: 'Apple', from: pell, to: basket }), undefined, 'its panel is found whatever it was put up under');
	director.dispose();
});

test('a walk the player\'s character is sent on, whatever runs it, takes its body from its keys until it ends, and moving takes it back for good', () => {
	const world = new DemoWorld();
	const player = body(world, 'Player', 0);
	player.addComponent(PlayerInput);
	const pilot = player.addComponent(PlayerPilot);
	let replaced = 0;
	const host = { world, hooks: {}, characterOf: () => ({ replaceProgram: () => replaced++ }) } as unknown as GameHost;
	const { routes } = gameWorld(host);
	// A button the player pressed runs its walk in place, with no act of the player's own holding the body.
	routes!.steerToward(player, [5, 0]);
	assert.equal(pilot.claimed, true, 'its body follows the walk, not its keys');
	routes!.stop(player);
	assert.equal(pilot.claimed, false);
	routes!.steerToward(player, [5, 0]);
	pilot.interrupt();
	routes!.steerToward(player, [5, 0]);
	assert.deepEqual([pilot.claimed, replaced], [false, 1], 'taken back, it stays the player\'s for the rest of that walk');
	routes!.stop(player);
	const release = pilot.claim(() => undefined);
	routes!.steerToward(player, [5, 0]);
	routes!.stop(player);
	assert.equal(pilot.claimed, true, 'an act of its own keeps the body past its walk');
	release();
});
