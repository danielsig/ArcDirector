import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import * as THREE from 'three';
import { Animator, GameObject, MeshRenderer, humanBone, registerToonClips, registerToonModel } from '@arc-director/kindling';
import { DemoMeshRenderer } from '../../engine/demo-mesh-renderer';
import { DemoWorld } from '../../engine/demo-world';
import { Appearance, HumanBody, Vitals } from '../../engine/components';
import { Container } from '../../items/item-components';
import { BAR_STOOL, Furniture, Tabletop } from '../../kit/furniture/furniture';
import { CHARACTER_MODELS } from '../../render/character-models';
import { CharacterAnimation } from '../CharacterAnimation';
import { CharacterPose } from '../CharacterPose';
import { HeldProps } from '../HeldProps';
import { Reading } from '../Reading';
import { Seated } from '../Seated';

const DT = 1 / 30;
/** Every body that sits: a beast does not. */
const BODIES = Object.keys(CHARACTER_MODELS).filter((id) => !CHARACTER_MODELS[id]!.beast);
/** Where the lips are from the head's joint, as fractions of height, as the move reckons them. */
const LIPS = { ahead: 0.062, up: 0.02 };
/** Where on the tankard the lips go, in its own meters. */
const RIM = new THREE.Vector3(0, 0.135, 0.045);

// The built models, read from disk as the page would fetch them.
const MODELS = 'http://models.test/models/';
const fetchOnline = globalThis.fetch;
globalThis.fetch = (async (req:RequestInfo | URL) => {
	const url = req instanceof Request ? req.url : String(req);
	return url.startsWith(MODELS) ? new Response(readFileSync(`public/models/${url.slice(MODELS.length)}`)) : fetchOnline(req);
}) as typeof fetch;
const loaderGlobals = globalThis as { self?:unknown; ProgressEvent?:unknown; createImageBitmap?:unknown };
loaderGlobals.self ??= globalThis;
loaderGlobals.ProgressEvent ??= class extends Event {};
loaderGlobals.createImageBitmap ??= async () => ({ width: 1, height: 1, close() {} });
await registerToonClips(`${MODELS}clips.glb`);
for (const id of BODIES) {
	await registerToonModel(id, `${MODELS}${id}.glb`, { height: CHARACTER_MODELS[id]!.height });
}

interface Staged {
	world:DemoWorld;
	body:GameObject;
	root:THREE.Object3D;
	at:(bone:string)=>THREE.Vector3;
	pass:(seconds:number)=>void;
}

/** `meshID` sat on a `seat` (a chair) at the origin, sitters facing +Z, a table's top `top` m up before it if `table`, or on its feet. */
function staged(meshID:string, { table, seat = { hasFront: true } }:{ table?:{ x:number; z:number; top:number; w:number; d:number; isRound?:boolean }; seat?:Partial<Pick<Furniture, 'hasFront' | 'floor' | 'feetAhead'>> | null }):Staged {
	const world = new DemoWorld();
	if (seat) {
		const chair = new GameObject('Chair', 'Chair');
		chair.addComponent(Furniture, { kind: 'chair', ...seat });
		world.add(chair);
	}
	if (table) {
		const top = new GameObject('Table', 'Table');
		top.transform.localPosition = { x: table.x, y: 0, z: table.z };
		top.addComponent(Tabletop, table);
		world.add(top);
	}
	const body = new GameObject('Bram', 'NPC');
	body.addComponent(DemoMeshRenderer, { meshID });
	body.addComponent(Appearance, { height: CHARACTER_MODELS[meshID]!.height });
	body.addComponent(Animator);
	body.addComponent(CharacterAnimation);
	body.addComponent(HeldProps);
	body.addComponent(CharacterPose);
	body.addComponent(Reading);
	body.addComponent(HumanBody, { pockets: body.addComponent(Container, { size: 2 }) });
	body.addComponent(Vitals);
	body.addComponent(Seated, { seatID: seat ? 'Chair' : '' });
	world.add(body);
	const pass = (seconds:number):void => {
		for (let s = 0; s < seconds; s += DT) {
			world.step(DT);
		}
	};
	pass(3);
	const root = body.getComponent(MeshRenderer)!.mesh!;
	const at = (bone:string):THREE.Vector3 => {
		root.updateMatrixWorld(true);
		return humanBone(root, bone)!.getWorldPosition(new THREE.Vector3());
	};
	return { world, body, root, at, pass };
}

/** The town's bar, a bar stool before it: its edge 0.45 m before the seat, its top 0.95 m up. */
const BAR = { x: 0, z: 0.87, top: 0.946, w: 4, d: 0.836 };
/** How far an elbow may be over its hand on a table, and how far over the top either may be (m). */
const ELBOW_OVER_HAND = 0.02;
const NEAR_TOP = 0.1;

/** A table as the furnishings draw one up to a chair: its edge 0.32 m before the seat, its top 0.84 m up. */
const TABLE = { x: 0, z: 0.63, top: 0.84, w: 0.92, d: 0.62 };

/** The tankard in `root`'s right hand, if it holds one. */
function cupIn(root:THREE.Object3D):THREE.Object3D | undefined {
	return humanBone(root, 'rightHand')!.children.find((child) => !(child as THREE.Bone).isBone);
}

/** Where the lips of `body` are. */
function lipsOf(staged:Staged):THREE.Vector3 {
	const height = CHARACTER_MODELS[staged.root.userData.meshID as string]!.height;
	const yaw = staged.body.transform.yaw;
	return staged.at('head').add(new THREE.Vector3(-Math.sin(yaw) * LIPS.ahead * height, LIPS.up * height, -Math.cos(yaw) * LIPS.ahead * height));
}

describe('Seated at a table', () => {
	it('finds the table before its chair, and none where nothing stands before it', () => {
		assert.deepEqual(staged('Hero', { table: TABLE }).body.getComponent(Seated)!.table, { top: 0.84, edge: 0.35, yaw: Math.PI });
		assert.equal(staged('Hero', {}).body.getComponent(Seated)!.table, undefined);
	});

	it('turns on a stool to the round table beside it', () => {
		const { body } = staged('Hero', { table: { x: 0.78, z: 0, top: 0.84, w: 1.1, d: 1.1, isRound: true }, seat: { hasFront: false } });
		assert.ok(body.getComponent(Seated)!.table);
		assert.ok(Math.abs(Math.cos(body.transform.yaw - 3 * Math.PI / 2) - 1) < 1e-6, 'it faces the table');
	});

	it('leans on it, both forearms lying on the top, the elbows never over the hands, whatever the size of the body', () => {
		const tables = {
			'a chair at a table': { table: TABLE },
			'a stool at a round table': { table: { x: 0.78, z: 0, top: 0.84, w: 1.1, d: 1.1, isRound: true }, seat: { hasFront: false } },
			'a bar stool at a bar': { table: BAR, seat: BAR_STOOL },
		};
		const wrong:string[] = [];
		for (const [where, setup] of Object.entries(tables)) {
			for (const meshID of BODIES) {
				const { body, at } = staged(meshID, setup);
				assert.ok(body.getComponent(Seated)!.tableArms > 0.99, meshID);
				for (const hand of ['left', 'right']) {
					const wrist = at(`${hand}Hand`).y - setup.table.top;
					const elbow = at(`${hand}LowerArm`).y - setup.table.top;
					if (elbow > wrist + ELBOW_OVER_HAND || Math.max(wrist, elbow) > NEAR_TOP || Math.min(wrist, elbow) < 0) {
						wrong.push(`${where}, ${meshID}'s ${hand}: elbow ${elbow.toFixed(3)} m, wrist ${wrist.toFixed(3)} m over the top`);
					}
				}
			}
		}
		assert.deepEqual(wrong, []);
	});

	it('sits up on a bar stool, its feet on the footrest and its knees under the bar top, whatever the size of the body', () => {
		const wrong:string[] = [];
		for (const meshID of BODIES) {
			const { at } = staged(meshID, { table: BAR, seat: BAR_STOOL });
			const hips = at('hips').y - BAR_STOOL.floor;
			const feet = Math.max(...['leftFoot', 'rightFoot'].map((foot) => Math.abs(at(foot).y - BAR_STOOL.floor - 0.14)));
			const knees = Math.max(...['leftLowerLeg', 'rightLowerLeg'].map((knee) => at(knee).y));
			if (Math.abs(hips - 0.65) > 0.05 || feet > 0.05 || knees > BAR.top - 0.09) {
				wrong.push(`${meshID}: hips ${hips.toFixed(3)} m over the footrest, feet ${feet.toFixed(3)} m off it, knees ${knees.toFixed(3)} m up`);
			}
		}
		assert.deepEqual(wrong, []);
	});

	it('sits upright with its hands down where there is no table', () => {
		const { at } = staged('Hero', {});
		assert.ok(at('leftHand').y < 0.7);
	});
});

describe('Drink', () => {
	it('keeps a tankard standing on the table, lifts it to the lips for a sip and sets it back', () => {
		for (const meshID of BODIES) {
			const sat = staged(meshID, { table: TABLE });
			const cup = cupIn(sat.root);
			assert.ok(cup, meshID);
			const rest = cup.getWorldPosition(new THREE.Vector3());
			assert.ok(Math.abs(rest.y - TABLE.top) < 0.02, `${meshID}: it stands on the top`);
			sat.body.getComponent(CharacterPose)!.drink.sip('ale');
			let nearest = Infinity;
			for (let s = 0; s < 3.4; s += DT) {
				sat.pass(DT);
				nearest = Math.min(nearest, cup.localToWorld(RIM.clone()).distanceTo(lipsOf(sat)));
			}
			assert.ok(nearest < 0.03, `${meshID}: the rim comes within ${nearest.toFixed(3)} m of the lips`);
			const back = cup.getWorldPosition(new THREE.Vector3());
			assert.ok(back.distanceTo(rest) < 0.08 && Math.abs(back.y - TABLE.top) < 0.03, `${meshID}: it is set back down, ${back.distanceTo(rest).toFixed(3)} m from where it stood, ${(back.y - TABLE.top).toFixed(3)} m over the top`);
		}
	});

	it('takes a sip now and then at a table', () => {
		const sat = staged('Hero', { table: TABLE });
		const lips = ():number => cupIn(sat.root)!.localToWorld(RIM.clone()).distanceTo(lipsOf(sat));
		let nearest = Infinity;
		for (let s = 0; s < 32; s += 0.1) {
			sat.pass(0.1);
			nearest = Math.min(nearest, lips());
		}
		assert.ok(nearest < 0.05);
	});

	it('lifts a drink used standing from the hand and takes it away after', () => {
		const stood = staged('Hero', { seat: null });
		assert.equal(cupIn(stood.root), undefined);
		stood.body.getComponent(CharacterPose)!.drink.sip('ale');
		stood.pass(DT);
		const cup = cupIn(stood.root)!;
		let nearest = Infinity;
		for (let s = 0; s < 3.4; s += DT) {
			stood.pass(DT);
			nearest = Math.min(nearest, cup.localToWorld(RIM.clone()).distanceTo(lipsOf(stood)));
		}
		assert.ok(nearest < 0.03);
		assert.equal(cupIn(stood.root), undefined);
	});

	it('lifts nothing for what is not drunk', () => {
		const stood = staged('Hero', { seat: null });
		stood.body.getComponent(CharacterPose)!.drink.sip('iron_sword');
		stood.pass(1);
		assert.equal(cupIn(stood.root), undefined);
	});
});
