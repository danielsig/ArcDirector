import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ArcDirector } from 'arc-director';
import { GameHost } from '../director/adapter';
import { DemoWorld } from '../engine/demo-world';
import { MENU_SCENES, SCENES } from './scene-registry';

describe('the player', () => {
	for (const scene of Object.values(SCENES)) {
		it(`can gesture, pick up, use, give and trade in ${scene.id}`, () => {
			// The host reads its page's address; there is none here.
			Object.assign(globalThis, { window: { location: { search: '', pathname: '/' } } });
			const host = new GameHost(new DemoWorld(), [], [], scene);
			host.bind(scene.direct(host, host.configure(new ArcDirector())));
			Reflect.deleteProperty(globalThis, 'window');
			const verbs = host.arc!.character('Player')?.activeVerbs();
			const lacks = ['say', 'go_to', 'emote', 'pick_up', 'drop', 'use', 'give', 'offer', 'examine'].filter((verb) => !verbs?.has(verb));
			assert.deepEqual(lacks, []);
			assert.ok(MENU_SCENES.includes(scene) || ['equip', 'unequip', 'sit', 'sleep', 'close', 'read', 'fish'].every((verb) => verbs!.has(verb)), 'and lives in what the workshop builds');
			const people = host.arc!.defaultKit;
			assert.ok(scene.id !== 'workshop' || (typeof people === 'object' && ['sit', 'sleep'].every((verb) => people.verbs.includes(verb))), 'as do the people there');
		});
	}
});
