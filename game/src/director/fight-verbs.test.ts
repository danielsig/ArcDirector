import { stepPhysics, type GameObject } from '@arc-director/kindling';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ArcDirector, type ArcResult } from 'arc-director';
import { CharacterMotor } from '../characters/CharacterMotor';
import { NPCInput } from '../characters/NPCInput';
import { Vitals } from '../engine/components';
import { DemoWorld } from '../engine/demo-world';
import { DUNGEON } from '../scenes/dungeon/dungeon-scene';
import { decodeGlyphChunk } from '../world/decode-glyph-chunk';
import { inLineOfSight } from '../world/path';
import { spawnChunkEntities, spawnNPC } from '../world/spawn';
import type { GameHost } from './adapter';
import { addHurt, fightVerbs } from './fight-verbs';
import type { CharacterCtx } from './game-types';
import { gameWorld } from './game-world';

const DT = 1 / 30;

/**
 * The dungeon's Pillared Hall with a bone archer of the Horde two cells north of the column at cell (15, 19) and
 * Seraphine, a healer of no collective, two cells south of it: the column stands on the line between them.
 */
function hall():{ world:DemoWorld; director:ArcDirector<CharacterCtx, GameObject>; archer:GameObject; healer:GameObject } {
	const world = new DemoWorld();
	const decoded = DUNGEON.chunks.map(decodeGlyphChunk);
	for (const { chunk } of decoded) {
		spawnChunkEntities(world, chunk);
		world.terrain.register(chunk);
	}
	const spawn = (id:string, meshID:string, x:number, z:number, equip:string[]):GameObject => spawnNPC(world, { id, meshID, cell: [x, z], hp: 8, equip });
	const archer = spawn('BoneArcher1', 'SkeletonArcher', 15, 17, ['bone_bow']);
	const healer = spawn('Seraphine', 'Shaman', 15, 21, ['shaman_staff']);
	world.reindex();
	const host = { world, hooks: {} } as unknown as GameHost;
	const director = new ArcDirector<CharacterCtx, GameObject>()
		.withVerbs((v) => addHurt(v.addStock(), host))
		.withRPG(fightVerbs(host))
		.withWorld(gameWorld(host))
		.withContext((id) => {
			const go = world.findNamed(id);
			return go && { world, character: go, npc: go.getComponent(NPCInput)! };
		})
		.addCollective('Horde', { kit: { verbs: ['attack'] }, characters: { BoneArcher1: { tags: ['Archer'] } } })
		.addCharacter('Seraphine', { tags: ['Healer'], kit: { verbs: ['wait'] } });
	(host as { arc:typeof director }).arc = director;
	return { world, director, archer, healer };
}

/** The archer's attack on Seraphine, `world` and its director stepped until it ends or 20 seconds pass. */
async function shoot(world:DemoWorld, director:ArcDirector<CharacterCtx, GameObject>):Promise<ArcResult | undefined> {
	let done:ArcResult | undefined;
	void director.character('BoneArcher1')!.perform({ verb: 'attack', args: { target: 'Seraphine' } }).then((r) => {
		done = r;
	});
	for (let s = 0; s < 20 && !done; s += DT) {
		world.time += DT;
		world.runTimers();
		director.tick(DT);
		world.forEachComponent(CharacterMotor, (motor) => motor.update(DT));
		stepPhysics(world, DT);
		world.reindex();
		await new Promise((resolve) => setTimeout(resolve, 0));
	}
	return done;
}

/** What a result says, its names as ids. */
function said(result:ArcResult | undefined):string | undefined {
	return typeof result?.reason === 'function' ? result.reason((id) => id) : result?.reason;
}

/** What each of `shots` arrows the archer looses at Seraphine does, in a hall whose chance is drawn from `seed`. */
async function volley(seed:number, shots:number):Promise<(string | undefined)[]> {
	const { world, director } = hall();
	world.seed = seed;
	const out:(string | undefined)[] = [];
	for (let shot = 0; shot < shots; shot += 1) {
		out.push(said(await shoot(world, director)));
	}
	director.dispose();
	return out;
}

test('an archer with a column in its way walks round it for a clear shot, and shoots', async (t) => {
	const { world, director, archer, healer } = hall();
	// Every shot misses, so the result names whom it shot at.
	t.mock.method(world, 'chance', () => 0.999);
	const line = () => inLineOfSight(world, 'sound', archer.transform.position, healer.transform.position);
	assert.equal(line(), false, 'the column stands between them');
	const start = { x: archer.transform.position.x, z: archer.transform.position.z };
	const done = await shoot(world, director);
	assert.deepEqual([done?.status, said(done)], ['ok', 'missed Seraphine'], 'it shot');
	const moved = Math.hypot(archer.transform.position.x - start.x, archer.transform.position.z - start.z);
	assert.ok(moved > 0.3 && moved < 2.5, `it stepped out from behind the column and no farther: ${moved.toFixed(2)} m`);
	assert.ok(line(), 'from where it shot, the line is clear');
	director.dispose();
});

test('hurt takes hit points from whoever it names, though no kit has it, and refuses one who is not alive', async () => {
	const { director, healer } = hall();
	const seraphine = director.character('Seraphine')!;
	const hurt = (target:string, amount:number) => seraphine.perform({ verb: 'hurt', args: { target, amount } }, undefined, true);
	const done = await hurt('Seraphine', 3);
	assert.equal(done.status, 'ok');
	assert.equal(healer.getComponent(Vitals)!.hp, 5);
	assert.equal((await hurt('Nobody', 3)).status, 'failed');
	director.dispose();
});

test('the same seed plays the same fight, shot for shot', async () => {
	const first = await volley(7, 3);
	assert.deepEqual(await volley(7, 3), first);
	assert.notDeepEqual(await volley(8, 3), first, 'another seed, another fight');
});
