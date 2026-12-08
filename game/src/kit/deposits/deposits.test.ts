import { captureWorld, GameObject, restoreWorld, saveWorld, type WorldSave } from '@arc-director/kindling';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { showNamingText } from 'arc-director';
import { range, sum } from 'arc-director/utils';
import { findObject } from '../../director/names';
import { HumanBody } from '../../engine/components';
import { DemoMeshRenderer } from '../../engine/demo-mesh-renderer';
import { DemoWorld } from '../../engine/demo-world';
import { getDef } from '../../items/defs';
import { instantiateDef } from '../../items/instance';
import { Container, Item } from '../../items/item-components';
import { useItem } from '../../items/use';
import { decodeGlyphChunk } from '../../world/decode-glyph-chunk';
import { Deposit, toolHelp } from './deposits';
import { IRON_ROCK_ACROSS } from './iron-rock';

/** A meadow with a tree, an iron rock and a clay bank in a row, and a woodsman by them carrying `tools`. */
function glade(tools:readonly string[] = ['axe', 'pickaxe', 'shovel']) {
	const world = new DemoWorld();
	const rows = range(16).map((z) => (z === 4 ? '..Y..i..c.......' : '.'.repeat(16)));
	const legend = {
		'.': { def: 'grass' as const, height: 0 },
		'Y': { kind: 'entity' as const, def: 'tree', over: '.' },
		'i': { kind: 'entity' as const, def: 'iron_rock', over: '.' },
		'c': { kind: 'entity' as const, def: 'clay_bank', over: '.' },
	};
	const { chunk } = decodeGlyphChunk({ id: 'glade', origin: { cx: 0, cz: 0 }, legend, tiles: rows, names: { Y: 'Oak', i: 'IronRock', c: 'ClayBank' } });
	world.terrain.register(chunk);
	world.terrain.load(chunk);
	const woodsman = new GameObject('Woodsman', 'Person');
	woodsman.transform.localPosition = { x: 5.5, y: 0, z: 6 };
	woodsman.addComponent(HumanBody, { pockets: woodsman.addComponent(Container, { size: 8 }) });
	woodsman.getComponent(Container)!.contents.push(...tools.map((tool) => instantiateDef(getDef(tool))));
	world.add(woodsman);
	/** `woodsman` uses `tool` on `target`: what came of it, in the names ids give. */
	const use = (tool:string, target:string):string => {
		const done = useItem(woodsman, woodsman.getComponent(Container)!.contents.find((it) => it.defID === tool)!, world.findByID(target)!);
		return `${done.ok ? 'ok' : 'no'}: ${showNamingText(done.reason)}`;
	};
	/** How many of item def `defID` lie on the ground. */
	const lying = (defID:string):number => sum(world.objects.flatMap((go) => go.getComponent(Item)?.defID === defID ? [go.getComponent(Item)!.count] : []));
	return { world, chunk, use, lying };
}

describe('Deposit', () => {
	it('felled by an Axe, a tree leaves its stump and 20 Wood in one stack on the ground, and gives no more', () => {
		const { world, chunk, use, lying } = glade();
		assert.equal(use('axe', 'Oak'), 'ok: felled, leaving 20 Wood on the ground');
		assert.equal(lying('wood'), 20);
		assert.equal(world.objects.filter((go) => go.getComponent(Item)?.defID === 'wood').length, 1, 'one stack');
		assert.equal(chunk.entities.find((ent) => ent.name === 'Oak')?.felled, true, 'its chunk draws its stump');
		assert.equal(world.findByID('Oak')!.getComponent(DemoMeshRenderer)!.meshID, 'tree_stump', 'no tree to sight any more');
		assert.equal(use('axe', 'Oak'), 'no: Oak is felled');
		assert.equal(lying('wood'), 20);
	});

	it('refuses any tool but its own, naming it', () => {
		const { use, lying } = glade();
		assert.equal(use('shovel', 'Oak'), 'no: Oak needs an Axe');
		assert.equal(use('axe', 'IronRock'), 'no: IronRock needs a Pickaxe');
		assert.equal(use('pickaxe', 'ClayBank'), 'no: ClayBank needs a Shovel');
		assert.equal(lying('wood') + lying('iron_ore') + lying('clay'), 0);
	});

	it('gives iron ore to a Pickaxe and clay to a Shovel, and shows it spent', () => {
		const { world, use, lying } = glade();
		assert.equal(use('pickaxe', 'IronRock'), 'ok: mined out, leaving 6 IronOre on the ground');
		assert.equal(use('shovel', 'ClayBank'), 'ok: dug out, leaving 10 Clay on the ground');
		assert.deepEqual([lying('iron_ore'), lying('clay')], [6, 10]);
		assert.deepEqual(['IronRock', 'ClayBank'].map((id) => world.findByID(id)!.getComponent(DemoMeshRenderer)!.meshID), ['iron_rock_spent', 'clay_bank_spent']);
		assert.equal(use('shovel', 'ClayBank'), 'no: ClayBank is dug out');
	});

	it('lays what it gives clear of itself, though its gatherer faces it close up, by the name minds write', () => {
		const { world, use } = glade();
		const rock = world.findByID('IronRock')!.transform.position;
		const woodsman = world.findByID('Woodsman')!;
		woodsman.transform.localPosition = { x: rock.x, y: 0, z: rock.z + 1 };
		woodsman.transform.yaw = 0;
		world.reindex();
		use('pickaxe', 'IronRock');
		const ore = world.objects.find((go) => go.getComponent(Item)?.defID === 'iron_ore')!.transform.position;
		assert.ok(Math.hypot(ore.x - rock.x, ore.z - rock.z) > IRON_ROCK_ACROSS / 2 + 0.2, `ore at ${ore.x}, ${ore.z}`);
		assert.equal(findObject(world, 'IronOre')?.getComponent(Item)?.defID, 'iron_ore', 'known by the name minds write');
	});

	it('is saved as gathered: a felled tree loads felled, an unmined rock unmined', () => {
		const { world, use } = glade();
		const fresh = captureWorld(world);
		use('axe', 'Oak');
		const saved = JSON.parse(JSON.stringify(saveWorld(world, fresh))) as WorldSave;
		const again = glade();
		restoreWorld(again.world, saved, () => undefined);
		const [oak, rock] = ['Oak', 'IronRock'].map((id) => again.world.findByID(id)!.getComponent(Deposit)!);
		assert.deepEqual([oak!.isSpent, rock!.isSpent], [true, false]);
		assert.equal(again.chunk.entities.find((ent) => ent.name === 'Oak')?.felled, true);
		assert.equal(again.use('axe', 'Oak'), 'no: Oak is felled');
	});

	it('teaches each tool\'s holder what it gathers from', () => {
		assert.deepEqual(toolHelp(), {
			Axe: { effects: {}, help: 'use on a Tree: fells it, leaving 20 Wood' },
			Pickaxe: { effects: {}, help: 'use on an IronRock: mines it, leaving 6 IronOre' },
			Shovel: { effects: {}, help: 'use on a ClayBank: digs it out, leaving 10 Clay' },
		});
	});
});
