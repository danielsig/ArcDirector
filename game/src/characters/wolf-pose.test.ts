import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as THREE from 'three';
import { GAITS, applyPose, footAt, gaitFor, movePose, skeletonOf, standPose, bitePose, type Gait, type LegName, type SidePoint, type WolfPose, type WolfSkeleton } from './wolf-pose';

const [WALK, TROT, GALLOP] = GAITS as [Gait, Gait, Gait];

/** The wolf model's skeleton as its bones stand at rest. */
const REST:WolfSkeleton = {
	meters: 1.575,
	root: { y: 0.044, z: 0 },
	chest: { y: 0.397, z: -0.074 },
	front: { hip: { y: 0.37, z: 0.157 }, knee: { y: 0.244, z: 0.145 }, end: { y: 0.064, z: 0.161 } },
	hind: { hip: { y: 0.346, z: -0.243 }, knee: { y: 0.244, z: -0.247 }, end: { y: 0.127, z: -0.333 }, paw: { y: 0.044, z: -0.321 } },
};

function along(from:SidePoint, angle:number, length:number):SidePoint {
	return { y: from.y + length * Math.cos(angle), z: from.z + length * Math.sin(angle) };
}

function pitched(p:SidePoint, a:number):SidePoint {
	return { y: p.y * Math.cos(a) - p.z * Math.sin(a), z: p.y * Math.sin(a) + p.z * Math.cos(a) };
}

function relative(a:SidePoint, b:SidePoint):SidePoint {
	return { y: a.y - b.y, z: a.z - b.z };
}

function angleOf(v:SidePoint):number {
	return Math.atan2(v.z, v.y);
}

function length(v:SidePoint):number {
	return Math.hypot(v.y, v.z);
}

/** Where `leg`'s foot touches the ground in `pose`, worked out bone by bone from the hip down (front: the wrist, hind: the paw). */
function footOf(pose:WolfPose, leg:LegName):SidePoint {
	const turn = (bone:string):number => pose.turns[bone as keyof WolfPose['turns']]?.[0] ?? 0;
	const side = leg.endsWith('L') ? 'L' : 'R';
	const root = { y: REST.root.y + pose.lift, z: REST.root.z + pose.ahead };
	const body = turn('Root');
	if (leg.startsWith('F')) {
		const chest = turn('Chest');
		const c = pitched(relative(REST.chest, REST.root), body);
		const h = pitched(relative(REST.front.hip, REST.chest), body + chest);
		const hip = { y: root.y + c.y + h.y, z: root.z + c.z + h.z };
		const upper = body + chest + turn(`UpperArm${side}`);
		const lower = upper + turn(`Forearm${side}`);
		const knee = along(hip, angleOf(relative(REST.front.knee, REST.front.hip)) + upper, length(relative(REST.front.knee, REST.front.hip)));
		return along(knee, angleOf(relative(REST.front.end, REST.front.knee)) + lower, length(relative(REST.front.end, REST.front.knee)));
	}
	const h = pitched(relative(REST.hind.hip, REST.root), body);
	const hip = { y: root.y + h.y, z: root.z + h.z };
	const upper = body + turn(`Thigh${side}`);
	const lower = upper + turn(`Shin${side}`);
	const foot = lower + turn(`HindFoot${side}`);
	const knee = along(hip, angleOf(relative(REST.hind.knee, REST.hind.hip)) + upper, length(relative(REST.hind.knee, REST.hind.hip)));
	const hock = along(knee, angleOf(relative(REST.hind.end, REST.hind.knee)) + lower, length(relative(REST.hind.end, REST.hind.knee)));
	return along(hock, angleOf(relative(REST.hind.paw, REST.hind.end)) + foot, length(relative(REST.hind.paw, REST.hind.end)));
}

const LEGS:LegName[] = ['FL', 'FR', 'HL', 'HR'];
/** Where a leg's foot touches the ground standing at rest. */
const GROUND:{ [leg in LegName]:SidePoint } = { FL: REST.front.end, FR: REST.front.end, HL: REST.hind.paw, HR: REST.hind.paw };

describe('wolf gaits', () => {
	it('trots on diagonal pairs: each front foot lifts and lands with the hind foot across from it', () => {
		const beat = (leg:LegName, phase:number):[boolean, number] => [footAt(TROT, leg, phase).planted, footAt(TROT, leg, phase).up];
		for (let phase = 0.01; phase < 1; phase += 0.05) {
			assert.deepEqual(beat('FL', phase), beat('HR', phase));
			assert.deepEqual(beat('FR', phase), beat('HL', phase));
			assert.notEqual(footAt(TROT, 'FL', phase).planted, footAt(TROT, 'FR', phase).planted);
		}
	});

	it('walks one foot at a time, left hind, left front, right hind, right front, never on fewer than two', () => {
		const sets = LEGS.map((leg) => ({ leg, at: WALK.sets[leg] })).sort((a, b) => a.at - b.at).map((s) => s.leg);
		assert.deepEqual(sets, ['HL', 'FL', 'HR', 'FR']);
		for (let phase = 0; phase < 1; phase += 0.01) {
			assert.ok(LEGS.filter((leg) => footAt(WALK, leg, phase).planted).length >= 2);
		}
	});

	it('keeps every planted foot where it landed while the body goes on, in every gait', () => {
		for (const gait of GAITS) {
			for (const leg of LEGS) {
				let landed:number | undefined;
				for (let phase = 0; phase < 2; phase += 0.005) {
					if (!footAt(gait, leg, phase).planted) {
						landed = undefined;
						continue;
					}
					const foot = footOf(movePose(REST, gait, phase), leg);
					const z = foot.z + phase * gait.stride;
					landed ??= z;
					assert.ok(Math.abs(z - landed) < 1e-3, `${gait.name} ${leg} slides ${(z - landed).toFixed(4)} at ${phase.toFixed(3)}`);
					assert.ok(Math.abs(foot.y - GROUND[leg].y) < 1e-3, `${gait.name} ${leg} off the ground at ${phase.toFixed(3)}`);
				}
			}
		}
	});

	it('keeps its feet where they stand while it breathes and bites', () => {
		for (const pose of [standPose(REST, 0), standPose(REST, 3.1), bitePose(REST, 0.2), bitePose(REST, 0.4), bitePose(REST, 0.7)]) {
			for (const leg of LEGS) {
				const foot = footOf(pose, leg);
				assert.ok(Math.abs(foot.y - GROUND[leg].y) < 1e-3 && Math.abs(foot.z - GROUND[leg].z) < 1e-3, `${leg} moved`);
			}
		}
	});

	it('trots from a trot\'s speed up, and keeps trotting a little below it before it walks again', () => {
		assert.equal(gaitFor(TROT.from, WALK), TROT);
		assert.equal(gaitFor(TROT.from - 0.1, TROT), TROT);
		assert.equal(gaitFor(TROT.from - 0.5, TROT), WALK);
		assert.equal(gaitFor(GALLOP.from + 1, WALK), GALLOP);
	});
});

describe('applyPose', () => {
	it('turns a bone about the model\'s own axes, whatever turns its parents have at rest', () => {
		const root = new THREE.Group();
		const scene = new THREE.Group();
		scene.rotation.y = Math.PI;
		const rig = new THREE.Bone();
		rig.name = 'Root';
		rig.quaternion.set(0, Math.SQRT1_2, 0, Math.SQRT1_2);
		const thigh = new THREE.Bone();
		thigh.name = 'ThighL';
		thigh.position.set(0.24, 0.3, 0.07);
		thigh.quaternion.setFromEuler(new THREE.Euler(2.9, 0.4, -0.2));
		const shin = new THREE.Bone();
		shin.name = 'ShinL';
		shin.position.set(0, 0.1, 0);
		root.add(scene);
		scene.add(rig);
		rig.add(thigh);
		thigh.add(shin);
		const inModel = (bone:THREE.Object3D):THREE.Vector3 => {
			root.updateMatrixWorld(true);
			return scene.worldToLocal(bone.getWorldPosition(new THREE.Vector3()));
		};
		const rest = inModel(shin).sub(inModel(thigh));
		applyPose(root, { lift: 0, ahead: 0, turns: { ThighL: [0.5, 0, 0] } });
		const posed = inModel(shin).sub(inModel(thigh));
		const expected = rest.clone().applyAxisAngle(new THREE.Vector3(1, 0, 0), 0.5);
		assert.ok(posed.distanceTo(expected) < 1e-6, `${posed.toArray()} is not ${expected.toArray()}`);
	});
});

describe('skeletonOf', () => {
	it('reads each joint where its bone stands at rest in the model, however the bones above it turn, posed or not, and the scale it is drawn at', () => {
		const root = new THREE.Group();
		root.position.set(5, 1, -3);
		root.rotation.y = 0.7;
		const model = new THREE.Group();
		model.rotation.y = Math.PI;
		model.scale.setScalar(REST.meters);
		root.add(model);
		const rig = new THREE.Bone();
		rig.name = 'Root';
		rig.position.set(0, REST.root.y, REST.root.z);
		rig.quaternion.setFromEuler(new THREE.Euler(0.2, Math.PI / 2, 0));
		model.add(rig);
		const { front, hind } = REST;
		const joints:[string, SidePoint][] = [['Chest', REST.chest], ['UpperArmL', front.hip], ['ForearmL', front.knee], ['FrontPawL', front.end], ['ThighL', hind.hip], ['ShinL', hind.knee], ['HindFootL', hind.end], ['HindPawL', hind.paw]];
		for (const [name, { y, z }] of joints) {
			const bone = new THREE.Bone();
			bone.name = name;
			bone.position.set(0.07, y, z).sub(rig.position).applyQuaternion(rig.quaternion.clone().invert());
			rig.add(bone);
		}
		applyPose(root, { lift: 0.05, ahead: 0, turns: { Root: [0.4, 0, 0] } });
		const read = skeletonOf(root);
		const points = (skeleton:WolfSkeleton):number[] => [skeleton.root, skeleton.chest, ...Object.values(skeleton.front), ...Object.values(skeleton.hind)].flatMap(({ y, z }) => [y, z]);
		assert.equal(read.meters, REST.meters);
		points(read).forEach((v, i) => assert.ok(Math.abs(v - points(REST)[i]!) < 1e-6, `${v} is not ${points(REST)[i]}`));
	});
});
