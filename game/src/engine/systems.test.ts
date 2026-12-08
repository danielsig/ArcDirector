import { GameObject } from '@arc-director/kindling';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { GameHost } from '../director/adapter';
import { DemoWorld } from './demo-world';
import { DirectorPulse } from './systems';

test('the director gets each frame of game time, its minds thinking only while the AI is on', () => {
	const world = new DemoWorld();
	const pulses:[number, boolean][] = [];
	const director = { observe: () => undefined, pulse: (dt:number, isThinking:boolean) => pulses.push([dt, isThinking]) } as unknown as GameHost;
	const systems = new GameObject('Systems', 'Systems');
	const pulse = systems.addComponent(DirectorPulse, { director });
	world.add(systems);
	pulse.update(0.5);
	world.arcDirectorOn = false;
	pulse.update(0.25);
	world.arcDirectorOn = true;
	pulse.update(0.5);
	assert.deepEqual(pulses, [[0.5, true], [0.25, false], [0.5, true]]);
});
