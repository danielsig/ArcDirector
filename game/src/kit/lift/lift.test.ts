import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { range } from 'arc-director/utils';
import { GameObject } from '@arc-director/kindling';
import { Seated } from '../../characters/Seated';
import { lookWorld } from '../../director/perception';
import { HumanBody, Named, Vitals } from '../../engine/components';
import { DemoWorld } from '../../engine/demo-world';
import { Container } from '../../items/item-components';
import { decodeGlyphChunk } from '../../world/decode-glyph-chunk';
import { Lift, lift } from './lift';

/** A lift called `Lift` on open grass, and the world it stands in, stepped `seconds` at a time. */
function scene():{ world:DemoWorld; it:Lift; pass:(seconds:number)=>void } {
	const world = new DemoWorld();
	const { chunk } = decodeGlyphChunk({ id: 'yard', origin: { cx: 0, cz: 0 }, legend: { '.': { def: 'grass', height: 0 } }, tiles: range(16).map(() => '.'.repeat(16)) });
	world.terrain.register(chunk);
	lift.spawn(world, chunk, [{ def: 'lift', glyph: '', localX: 8, localZ: 8, name: 'Lift', locked: false }]);
	const it = world.findNamed('Lift')!.getComponent(Lift)!;
	const pass = (seconds:number):void => range(seconds * 10).forEach(() => it.update(0.1));
	return { world, it, pass };
}

describe('Lift', () => {
	it('goes to the floor it is called to and stops there, its bed the ground its riders stand on', () => {
		const { world, it, pass } = scene();
		const { x, z } = it.gameObject.transform.position;
		assert.equal(it.setField('call', 'top').ok, true);
		pass(3);
		assert.equal(it.getFields().floor, 'middle');
		pass(5);
		assert.deepEqual(it.getFields(), { call: 'top', lever: 0, floor: 'top' });
		assert.ok(Math.abs((world.terrain.sample(x, z)?.worldY ?? 0) - 6) < 1e-6);
	});

	it('goes the way its lever is held, and let go, settles at the nearest floor', () => {
		const { it, pass } = scene();
		it.setField('lever', 1);
		pass(4);
		it.setField('lever', 0);
		pass(2);
		assert.deepEqual(it.getFields(), { call: 'middle', lever: 0, floor: 'middle' });
		assert.ok(Math.abs(it.height - 3) < 1e-6);
	});

	it('tells whoever sits in it that it is in it', () => {
		const { world, it } = scene();
		const pell = new GameObject('Pell', 'Person');
		pell.addComponent(Named, { id: 'Pell' });
		pell.addComponent(Vitals);
		pell.addComponent(HumanBody, { pockets: pell.addComponent(Container, { size: 8 }) });
		world.add(pell);
		pell.addComponent(Seated).settle(it.gameObject);
		assert.match(lookWorld(pell, 'A yard.').ambient ?? '', /^You are in Lift\. /);
	});

	it('refuses what is not its own to set', () => {
		const { it } = scene();
		assert.equal(it.setField('floor', 'top').ok, false);
		assert.equal(it.setField('call', 'roof').ok, false);
	});
});
