import { GameObject } from '@arc-director/kindling';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { HumanBody } from '../engine/components';
import { DemoWorld } from '../engine/demo-world';
import { putAwayHeld, toggleHeld } from './equip';
import { getDef } from './defs';
import { instantiateDef } from './instance';
import { slotItem } from './inventory';

/** A body in `world` with empty hands. */
function body(world:DemoWorld):{ go:GameObject; human:HumanBody } {
	const go = new GameObject('Hand');
	const human = go.addComponent(HumanBody);
	world.add(go);
	return { go, human };
}

describe('toggleHeld', () => {
	it('takes a sword in the right hand and a torch in the left', () => {
		const world = new DemoWorld();
		const { go, human } = body(world);
		const [sword, torch] = [instantiateDef(getDef('iron_sword')), instantiateDef(getDef('wooden_torch'))];
		toggleHeld(go, sword, world);
		toggleHeld(go, torch, world);
		assert.equal(slotItem(human, 'hands.right.held'), sword);
		assert.equal(slotItem(human, 'hands.left.held'), torch);
	});

	it('takes an item into its own hand though that hand is full, and twice leaves that hand empty', () => {
		const world = new DemoWorld();
		const { go, human } = body(world);
		const [torch, other] = [instantiateDef(getDef('wooden_torch')), instantiateDef(getDef('wooden_torch'))];
		toggleHeld(go, torch, world);
		toggleHeld(go, other, world);
		assert.equal(slotItem(human, 'hands.left.held'), other);
		toggleHeld(go, other, world);
		assert.equal(slotItem(human, 'hands.left.held'), null);
	});
});

describe('putAwayHeld', () => {
	it('empties both hands', () => {
		const world = new DemoWorld();
		const { go, human } = body(world);
		toggleHeld(go, instantiateDef(getDef('iron_sword')), world);
		toggleHeld(go, instantiateDef(getDef('wooden_torch')), world);
		putAwayHeld(go, world);
		assert.equal(slotItem(human, 'hands.right.held'), null);
		assert.equal(slotItem(human, 'hands.left.held'), null);
	});
});
