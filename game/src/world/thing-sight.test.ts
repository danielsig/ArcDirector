import { GameObject } from '@arc-director/kindling';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { HumanBody, Named } from '../engine/components';
import { DemoWorld } from '../engine/demo-world';
import { examineWorld, lookWorld, noticeOf, tagsOf } from '../director/perception';
import { getDef } from '../items/defs';
import { instantiateDef } from '../items/instance';
import { Container } from '../items/item-components';
import { SCENES } from '../scenes/scene-registry';
import { decodeGlyphChunk } from './decode-glyph-chunk';
import { spawnChunkEntities } from './spawn';
import { syncDressingColliders } from '../kit/props/dressing-colliders';
import { syncFurniture } from '../kit/furniture/furniture';
import { Interior } from '../kit/houses/interior';

/** Scenery by the hundred, which minds notice only with the tool to work it, if at all (`noticeOf`). */
const SCENERY = ['tree', 'boulder', 'pillar'];

/**
 * What a mind is told of every named thing of every scene's map, as it stands at the start: its tags, how it is seen
 * from beside it (a house or a room from just outside it), and what `examine` says. This text reaches the models, so it may change only on purpose:
 * `UPDATE_SNAPSHOTS=1` writes it anew to `thing-sight/<scene>.txt`.
 */
for (const scene of Object.values(SCENES)) {
	test(`what minds are told of the ${scene.id}'s things is unchanged`, () => {
		const world = new DemoWorld();
		// Every chunk's tiles first, as a game starts: a house's walls may run on into the next chunk.
		const chunks = scene.chunks.map((file) => decodeGlyphChunk(file).chunk);
		chunks.forEach((chunk) => world.terrain.register(chunk));
		chunks.forEach((chunk) => spawnChunkEntities(world, chunk));
		syncDressingColliders(world);
		syncFurniture(world);
		world.reindex();
		const watcher = new GameObject('Watcher', 'Person');
		watcher.addComponent(Named, { id: 'Watcher' });
		world.add(watcher);
		const things = world.objects.filter((go) => go !== watcher && go.getComponent(Named) && !SCENERY.some((tag) => tagsOf(go).includes(tag)));
		const lines = things.map((go) => {
			const id = go.getComponent(Named)!.id;
			const place = go.getComponent(Interior)?.bounds;
			watcher.transform.localPosition = place
				? { x: place.maxX + 0.5, y: 0, z: (place.minZ + place.maxZ) / 2 }
				: { x: go.transform.position.x + 0.5, y: 0, z: go.transform.position.z + 0.5 };
			const seen = lookWorld(watcher, '').objects.find((row) => row.id === id);
			const told = seen ? JSON.stringify({ ...seen, point: undefined, facing: undefined }) : 'unseen';
			return `${id} [${tagsOf(go).join(' ')}] ${told} ${examineWorld(go, watcher)}`;
		});
		const text = `${lines.sort().join('\n')}\n`;
		const file = new URL(`./thing-sight/${scene.id}.txt`, import.meta.url);
		if (process.env.UPDATE_SNAPSHOTS || !existsSync(file)) {
			mkdirSync(new URL('./thing-sight/', import.meta.url), { recursive: true });
			writeFileSync(file, text);
		}
		assert.equal(text, readFileSync(file, 'utf8'));
	});
}

test('trees catch the eye of whoever carries an axe, rocks of whoever carries a pickaxe, pillars of no one but those with controls', () => {
	const character = new GameObject('Wulf', 'Person');
	const pockets = character.addComponent(Container, { size: 8 });
	character.addComponent(HumanBody, { pockets });
	const notice = noticeOf((id) => id === 'Gate');
	const noticed = (thing = 'Pillar1'):string[] => Object.entries(notice).filter(([, rule]) => rule(character, { id: thing, point: [0, 0], tags: [] })).map(([tag]) => tag);
	assert.deepEqual(noticed(), []);
	assert.deepEqual(noticed('Gate'), ['pillar']);
	pockets.contents.push(instantiateDef(getDef('axe')));
	assert.deepEqual(noticed(), ['tree']);
	pockets.contents.push(instantiateDef(getDef('pickaxe')));
	assert.deepEqual(noticed(), ['tree', 'rock']);
});
