import { GameObject } from '@arc-director/kindling';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { ArcDirector, ItemBehaviorsFeature, parseArcText, showNamingText } from 'arc-director';
import { NPCInput } from '../characters/NPCInput';
import type { GameHost } from '../director/adapter';
import type { CharacterCtx } from '../director/game-types';
import { gameWorld } from '../director/game-world';
import { setItemState } from '../director/items';
import { kernelsOf } from '../director/kernels';
import { inventoryOf } from '../director/perception';
import { HumanBody, idOf, Light, Named, Vitals } from '../engine/components';
import { DemoMeshRenderer } from '../engine/demo-mesh-renderer';
import { DemoWorld } from '../engine/demo-world';
import { getDef } from './defs';
import { fillHeight } from './goods';
import { instantiateDef, itemID } from './instance';
import { listCarried, tryInsert } from './inventory';
import { Container, Item } from './item-components';
import { spawnDefAt } from './pickup';
import { draughtBehaviors } from './potion';

/** The liquid of draught `go`, lying about, as its mesh is now. */
function liquidOf(go:GameObject):THREE.Mesh {
	return go.getComponent(DemoMeshRenderer)!.mesh!.userData.liquid as THREE.Mesh;
}

/** `m` meters in microns, as near as a mesh keeps it. */
const microns = (m:number):number => Math.round(m * 1e6);

/** How high the liquid of draught `go` stands over its foot, in microns: none where it is empty. */
function levelOf(go:GameObject):number | undefined {
	const liquid = liquidOf(go);
	liquid.geometry.computeBoundingBox();
	return liquid.visible ? microns(liquid.geometry.boundingBox!.max.y) : undefined;
}

test('a draught lying about stands as full as its remaining, and glows while any is left', () => {
	const world = new DemoWorld();
	const go = spawnDefAt(world, 'mana_draught', 0, 0, 0, undefined);
	go.getComponent(DemoMeshRenderer)!.update(0);
	const liquid = liquidOf(go).material as THREE.MeshToonMaterial;
	assert.equal(levelOf(go), microns(fillHeight(1)));
	assert.ok(liquid.emissiveIntensity > 0);
	assert.equal(go.getComponent(Light)?.enabled, true);
	setItemState(go, go.id, { remaining: 0.5 });
	assert.equal(levelOf(go), microns(fillHeight(0.5)));
	assert.ok(fillHeight(0) < fillHeight(0.5) && fillHeight(0.5) < fillHeight(1));
	// As sight names it.
	setItemState(go, idOf(go), { remaining: 0 });
	assert.deepEqual([levelOf(go), liquid.emissiveIntensity, go.getComponent(Light)?.enabled], [undefined, 0, false]);
});

test('a healing draught heals its drinker a sip at a time, half of it gone each, then the flask is', async () => {
	const world = new DemoWorld();
	const mira = new GameObject('Mira', 'Person');
	mira.addComponent(Named, { id: 'Mira' });
	mira.addComponent(NPCInput);
	mira.addComponent(Vitals, { hp: 2, maxHP: 10 });
	mira.addComponent(HumanBody, { pockets: mira.addComponent(Container, { size: 8 }) });
	world.add(mira);
	assert.equal(tryInsert(mira, instantiateDef(getDef('healing_draught'))), true);
	const host = { world, hooks: {} } as unknown as GameHost;
	const director = new ArcDirector<CharacterCtx, GameObject>()
		.withVerbs((v) => v.addStock())
		.withItemBehaviors(draughtBehaviors())
		.withWorld(gameWorld(host))
		.withContext(() => ({ world, character: mira, npc: mira.getComponent(NPCInput)! }))
		.withKernels((ctx) => kernelsOf(world, ctx.character))
		.withInventory((ctx) => inventoryOf(ctx.character))
		.addCharacter('Mira', { kit: { verbs: ['use'] } });
	const sip = async ():Promise<void> => {
		const done = await director.character('Mira')!.enact(parseArcText(`use(${itemID(getDef('healing_draught'))})`, director.verbs));
		assert.equal(done.status, 'ok', showNamingText(done.reason ?? ''));
		await new Promise((resolve) => setTimeout(resolve, 0));
	};
	await sip();
	assert.deepEqual([mira.getComponent(Vitals)!.hp, listCarried(mira).map((it) => it.state)], [5, [{ remaining: 0.5 }]]);
	await sip();
	assert.deepEqual([mira.getComponent(Vitals)!.hp, listCarried(mira)], [8, []]);
	director.dispose();
});

test('a flask that leaks runs dry lying about as well as carried, and is gone once read so', () => {
	const world = new DemoWorld();
	const go = spawnDefAt(world, 'mana_draught', 0, 0, 0, undefined);
	go.getComponent(Item)!.state = { remaining: 0.5, at: -100 };
	const type = itemID(getDef('mana_draught'));
	const director = new ArcDirector<CharacterCtx, GameObject>()
		.withVerbs((v) => v.addStock())
		.withItemBehaviors({ [type]: { effects: {}, state: { remaining: { start: 1, min: 0, rate: -0.01 } } } })
		.withWorld(gameWorld({ world, hooks: {} } as unknown as GameHost));
	const words = director.getFeature(ItemBehaviorsFeature)!.itemWords({ id: idOf(go), type, state: go.getComponent(Item)!.state });
	assert.deepEqual([words?.words, world.findByID(go.id)], [[], undefined]);
	director.dispose();
});
