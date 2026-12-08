import { GameObject, Rigidbody, Time, resetTime } from '@arc-director/kindling';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ArcDirector, EmoteKind, parseArc, type ArcResult } from 'arc-director';
import { BoxCollider, HumanBody, Named, Vitals } from '../engine/components';
import { DemoWorld } from '../engine/demo-world';
import type { GameHost } from '../director/adapter';
import { emoteHost, emoteRefusal } from '../director/emote-host';
import type { CharacterCtx } from '../director/game-types';
import { gameWorld } from '../director/game-world';
import { Container } from '../items/item-components';
import { GLEN_CHUNKS } from '../scenes/glen/glen-map';
import { decodeGlyphChunk } from '../world/decode-glyph-chunk';
import { spawnChunkEntities } from '../world/spawn';
import { CharacterMotor } from './CharacterMotor';
import { CharacterPose } from './CharacterPose';
import type { EmoteRow } from './emote-rows';
import { NPCInput } from './NPCInput';
import { WALL_CLEARANCE, wallSpot, wayOf, type BodySide } from './wall-spots';

const DT = 1 / 30;
const ROWS:{ readonly [emote:string]:EmoteRow } = {
	lean: { kind: EmoteKind.At, seen: 'leaning', seenTo: 'leaning against {target}', part: 'body', durations: { endless: Infinity }, clips: [{ clip: 'none' }], side: 'back', gap: 0.2 },
	cross_arms: { seen: 'arms crossed', durations: { endless: Infinity }, clips: [{ clip: 'none' }] },
	handshake: { kind: EmoteKind.With, seenTo: 'shaking hands with {target}', invites: 'holding out a hand to {target}', reach: 0.8, clips: [{ clip: 'none' }] },
};
const SIDES:readonly BodySide[] = ['back', 'front', 'left', 'right'];

function glen():DemoWorld {
	resetTime(0);
	const world = new DemoWorld();
	for (const file of GLEN_CHUNKS) {
		const { chunk } = decodeGlyphChunk(file);
		spawnChunkEntities(world, chunk);
		world.terrain.register(chunk);
	}
	world.reindex();
	return world;
}

function body(world:DemoWorld, id:string, x:number, z:number):GameObject {
	const go = new GameObject(id, 'Person');
	go.transform.localPosition = { x, y: 0, z };
	go.addComponent(Named, { id });
	go.addComponent(NPCInput);
	go.addComponent(CharacterMotor);
	go.addComponent(CharacterPose);
	go.addComponent(Rigidbody, { kinematic: true });
	go.addComponent(BoxCollider, { size: { x: 0.45, y: 1.8, z: 0.45 }, pad: 0.36 });
	go.addComponent(HumanBody, { pockets: go.addComponent(Container, { size: 8 }) });
	go.addComponent(Vitals);
	world.add(go);
	world.reindex();
	return go;
}

/** Bram and Ann, who have no minds, out in the glen by the Cottage: `run` an Arc, `pass` time with bodies moved as they are steered. */
function staged():{
	world:DemoWorld;
	host:GameHost;
	director:ArcDirector<CharacterCtx, GameObject>;
	bram:GameObject;
	ann:GameObject;
	run:(id:string, arc:string)=>Promise<ArcResult>;
	pass:(seconds:number)=>Promise<void>;
	shown:(id:string)=>string[];
} {
	const world = glen();
	const bram = body(world, 'Bram', 18.5, 14.5);
	const ann = body(world, 'Ann', 19.5, 14.5);
	const host = { world, hooks: {}, scene: {} } as unknown as GameHost;
	const director = new ArcDirector<CharacterCtx, GameObject>()
		.withVerbs((v) => v.addStock())
		.withWorld(gameWorld(host))
		.withContext((id) => {
			const go = world.findNamed(id);
			return go && { world, character: go, npc: go.getComponent(NPCInput)! };
		})
		.withEmotes(emoteHost(host, ROWS))
		.addCharacter('Bram', { kit: { verbs: ['go_to', 'emote'] } })
		.addCharacter('Ann', { kit: { verbs: ['go_to', 'emote'] } });
	(host as { arc:typeof director }).arc = director;
	const pass = async (seconds:number):Promise<void> => {
		for (let s = 0; s < seconds; s += DT) {
			Time.time += DT;
			director.tick(DT);
			world.forEachComponent(CharacterMotor, (motor) => motor.update(DT));
			world.forEachComponent(Rigidbody, (rb, go) => {
				go.transform.position.x += rb.velocity.x * DT;
				go.transform.position.z += rb.velocity.z * DT;
			});
			world.reindex();
			await new Promise((resolve) => setTimeout(resolve, 0));
		}
	};
	const run = (id:string, arc:string):Promise<ArcResult> => {
		const character = director.character(id)!;
		return character.enact(parseArc(arc, character.activeVerbs()));
	};
	const shown = (id:string):string[] => [...director.getEmotes()!.getShown(id).values()].map((emote) => emote.action);
	return { world, host, director, bram, ann, run, pass, shown };
}

test('a body leans on a wall it can get to with the side it is asked: its back, its front, its left or its right', () => {
	const { world, director, bram } = staged();
	const cottage = world.findNamed('Cottage')!;
	for (const side of SIDES) {
		for (const target of [cottage, undefined]) {
			const spot = wallSpot(bram, side, target);
			assert.ok(spot, side);
			const way = wayOf(side, spot.facing);
			const y = (world.terrain.sample(spot.at.x, spot.at.z)?.worldY ?? 0) + 1.1;
			const hit = world.linecast({ x: spot.at.x, y, z: spot.at.z }, { x: spot.at.x + way.x, y, z: spot.at.z + way.z }, { filter: (go) => !go.getComponent(Rigidbody) });
			assert.ok(hit && Math.hypot(hit.point.x - spot.at.x, hit.point.z - spot.at.z) < WALL_CLEARANCE + 0.01, `its ${side} is to the wall`);
		}
	}
	director.dispose();
});

test('it walks to the wall and crosses its arms there; walking off ends the pose and not the arms, a blow ends those too', async () => {
	const { director, bram, run, pass, shown } = staged();
	const leaning = run('Bram', 'emote(lean, Cottage) ; emote(cross_arms)');
	await pass(12);
	assert.equal((await leaning).status, 'ok');
	assert.deepEqual(shown('Bram'), ['lean', 'cross_arms']);
	const there = { x: bram.transform.position.x, z: bram.transform.position.z };
	void run('Bram', 'go_to(Ann)');
	await pass(2);
	assert.ok(Math.hypot(bram.transform.position.x - there.x, bram.transform.position.z - there.z) > 0.5, 'it got away');
	assert.deepEqual(shown('Bram'), ['cross_arms']);
	bram.getComponent(CharacterPose)!.emote.drop();
	assert.deepEqual(shown('Bram'), [], 'the director knows');
	director.dispose();
});

test('whoever has no mind shakes a hand held out to it; the fallen do not', async () => {
	const { world, host, director, ann, run, pass, shown } = staged();
	void run('Bram', 'emote(handshake, Ann)');
	await pass(1);
	assert.deepEqual([shown('Bram'), shown('Ann')], [['handshake'], ['handshake']]);
	await pass(4);
	assert.deepEqual([shown('Bram'), shown('Ann')], [[], []]);
	ann.getComponent(Vitals)!.hp = 0;
	const refused = run('Bram', 'emote(handshake, Ann)');
	await pass(1);
	assert.equal((await refused).status, 'failed');
	const bram = world.findNamed('Bram')!;
	const why = emoteRefusal(host, bram, { action: 'handshake', target: 'Ann' }, ROWS);
	assert.equal(typeof why === 'function' ? why((id) => id) : why, 'Ann does not join', 'told before it walks');
	assert.equal(emoteRefusal(host, bram, { action: 'cross_arms' }, ROWS), undefined);
	director.dispose();
});
