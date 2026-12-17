import * as THREE from 'three';
import { clamp } from 'arc-director/utils';

/**
 * A bone's turn in radians about the model's axes (file frame: the wolf faces +Z, its left side +X), carried by its
 * parent: pitch about X (plus dips the nose and swings a leg back), yaw about Y (plus turns the nose to its left),
 * roll about Z (plus lays it on its right side).
 */
export type Turn = [pitch:number, yaw:number, roll:number];

/** The bones a pose turns (`build-models.mjs` `quadruped`). */
export type WolfBone =
	| 'Root' | 'Chest' | 'Neck' | 'Head' | 'Tail' | 'TailMid' | 'TailTip'
	| 'UpperArmL' | 'ForearmL' | 'FrontPawL' | 'UpperArmR' | 'ForearmR' | 'FrontPawR'
	| 'ThighL' | 'ShinL' | 'HindFootL' | 'HindPawL' | 'ThighR' | 'ShinR' | 'HindFootR' | 'HindPawR';

/** One pose: how far the whole body is raised and moved ahead (model units), and each bone's turn. */
export interface WolfPose {
	lift:number;
	ahead:number;
	turns:{ [bone in WolfBone]?:Turn };
}

/** A point in the wolf's side view, file frame: `y` up, `z` forward, in model units. */
export interface SidePoint {
	y:number;
	z:number;
}

/**
 * A wolf's skeleton at rest, as its model has it ({@link skeletonOf}): its joints in the side view, model units, and how
 * many meters one model unit is drawn. A front leg ends at its wrist, a hind leg's lower bone at its hock.
 */
export interface WolfSkeleton {
	meters:number;
	root:SidePoint;
	chest:SidePoint;
	front:{ hip:SidePoint; knee:SidePoint; end:SidePoint };
	hind:{ hip:SidePoint; knee:SidePoint; end:SidePoint; paw:SidePoint };
}

/** The four legs: front or hind, left or right. */
export type LegName = 'FL' | 'FR' | 'HL' | 'HR';

/** Each leg's bones, top down, and whether it hangs from the chest (front) or the root (hind). */
const LEGS:readonly { leg:LegName; front:boolean; bones:readonly WolfBone[] }[] = [
	{ leg: 'FL', front: true, bones: ['UpperArmL', 'ForearmL', 'FrontPawL'] },
	{ leg: 'FR', front: true, bones: ['UpperArmR', 'ForearmR', 'FrontPawR'] },
	{ leg: 'HL', front: false, bones: ['ThighL', 'ShinL', 'HindFootL', 'HindPawL'] },
	{ leg: 'HR', front: false, bones: ['ThighR', 'ShinR', 'HindFootR', 'HindPawR'] },
];

/** A way of going: the faster ones from a higher speed. */
export interface Gait {
	name:string;
	/** From this speed up (m/s). */
	from:number;
	/** Where in the cycle (0 to 1) each foot sets down. */
	sets:{ [leg in LegName]:number };
	/** The share of the cycle a foot is on the ground. */
	stance:number;
	/** How far the body goes in one cycle (model units). */
	stride:number;
	/** How high a foot swings, how far the body sinks below standing, and how much it bobs (model units). */
	lift:number;
	crouch:number;
	bob:number;
	/** How far the body rocks nose to tail, once a cycle (radians). */
	rock:number;
}

/**
 * The gaits, slowest first: the walk sets each foot down in turn (left hind, left front, right hind, right front), the
 * trot moves diagonal pairs together, the gallop lands the hind pair and then the front pair, flying between.
 */
export const GAITS:readonly Gait[] = [
	{ name: 'walk', from: 0, sets: { HL: 0, FL: 0.25, HR: 0.5, FR: 0.75 }, stance: 0.65, stride: 0.3, lift: 0.05, crouch: 0.025, bob: 0.004, rock: 0 },
	{ name: 'trot', from: 1.6, sets: { FL: 0, HR: 0, FR: 0.5, HL: 0.5 }, stance: 0.5, stride: 0.42, lift: 0.06, crouch: 0.035, bob: 0.008, rock: 0 },
	{ name: 'gallop', from: 3, sets: { HL: 0, HR: 0.1, FR: 0.45, FL: 0.55 }, stance: 0.3, stride: 0.9, lift: 0.07, crouch: 0.05, bob: 0.008, rock: 0.04 },
];

/** How far (m/s) below a gait's `from` the wolf keeps it, so it does not flicker between two. */
const KEEP_GAIT = 0.25;

/** The gait for `speed` (m/s), keeping `current` until the speed has clearly left it. */
export function gaitFor(speed:number, current:Gait):Gait {
	const fits = GAITS.filter((g) => speed >= g.from).at(-1) ?? GAITS[0]!;
	return fits.from < current.from && speed >= current.from - KEEP_GAIT ? current : fits;
}

/** 0 to 1 as `x` goes 0 to 1, slow at both ends. */
function ease(x:number):number {
	const c = clamp(x, 0, 1);
	return c * c * (3 - 2 * c);
}

/**
 * Where a foot is at one moment of a gait: ahead of its rest spot and above the ground (model units), how far a hind
 * foot's heel tilts up off upright and the paw curls (radians), and whether it is on the ground.
 */
export interface Foot {
	ahead:number;
	up:number;
	heel:number;
	curl:number;
	planted:boolean;
}

const STILL:Foot = { ahead: 0, up: 0, heel: 0, curl: 0, planted: true };

/** How far ahead of where they stand the hind feet go (model units), as the hock stands behind the hip. */
const HIND_HOME = 0.04;
/** How far a hind heel lifts (radians) per model unit its paw has fallen behind mid-step, so the leg still reaches it. */
const HEEL_LIFT = 4;

/**
 * `leg`'s foot at `phase` (cycles gone, from distance moved). On the ground it moves back exactly as far as the body
 * goes ahead, so it stays where it landed; in the air it swings forward to land ahead again.
 */
export function footAt(gait:Gait, leg:LegName, phase:number):Foot {
	const p = ((phase - gait.sets[leg]) % 1 + 1) % 1;
	const reach = gait.stride * gait.stance;
	const hind = leg === 'HL' || leg === 'HR';
	const home = hind ? HIND_HOME : 0;
	if (p < gait.stance) {
		const ahead = reach / 2 - p * gait.stride;
		return { ahead: home + ahead, up: 0, heel: hind ? HEEL_LIFT * Math.max(0, -ahead) : 0, curl: 0, planted: true };
	}
	const s = (p - gait.stance) / (1 - gait.stance);
	const arc = Math.sin(Math.PI * s);
	const heel = hind ? HEEL_LIFT * (reach / 2) * (1 - ease(s)) + 0.5 * arc : 0;
	return { ahead: home + reach * (ease(s) - 0.5), up: gait.lift * arc, heel, curl: 1.2 * arc, planted: false };
}

/** How the body is carried: raised and moved ahead (model units), its pitch, and the chest's pitch on top of it. */
interface Body {
	lift:number;
	ahead:number;
	pitch:number;
	chest:number;
}

function add(a:SidePoint, b:SidePoint):SidePoint {
	return { y: a.y + b.y, z: a.z + b.z };
}

function sub(a:SidePoint, b:SidePoint):SidePoint {
	return { y: a.y - b.y, z: a.z - b.z };
}

/** `p` pitched by `a`, as a turn about X moves it. */
function pitched(p:SidePoint, a:number):SidePoint {
	return { y: p.y * Math.cos(a) - p.z * Math.sin(a), z: p.y * Math.sin(a) + p.z * Math.cos(a) };
}

/** The pitch that takes straight up to `v`'s direction. */
function angleOf(v:SidePoint):number {
	return Math.atan2(v.z, v.y);
}

function wrap(a:number):number {
	return Math.atan2(Math.sin(a), Math.cos(a));
}

/** A two-bone limb at rest: its bones' lengths and directions, and which way its middle joint bends. */
interface Limb {
	upper:number;
	lower:number;
	upperAngle:number;
	lowerAngle:number;
	bend:number;
}

function limbOf(hip:SidePoint, knee:SidePoint, end:SidePoint):Limb {
	const upperAngle = angleOf(sub(knee, hip));
	return {
		upper: Math.hypot(knee.y - hip.y, knee.z - hip.z),
		lower: Math.hypot(end.y - knee.y, end.z - knee.z),
		upperAngle,
		lowerAngle: angleOf(sub(end, knee)),
		bend: Math.sign(wrap(upperAngle - angleOf(sub(end, hip)))),
	};
}

/** Where a hip of `skeleton` is with the body carried so. */
function hipAt(skeleton:WolfSkeleton, front:boolean, body:Body):SidePoint {
	const root = { y: skeleton.root.y + body.lift, z: skeleton.root.z + body.ahead };
	if (!front) {
		return add(root, pitched(sub(skeleton.hind.hip, skeleton.root), body.pitch));
	}
	const chest = add(root, pitched(sub(skeleton.chest, skeleton.root), body.pitch));
	return add(chest, pitched(sub(skeleton.front.hip, skeleton.chest), body.pitch + body.chest));
}

/** How far each bone of `limb` turns from rest (in the model, not from its parent) for it to reach from `hip` to `end`. */
function reachTo(limb:Limb, hip:SidePoint, end:SidePoint):[number, number] {
	const d = sub(end, hip);
	const far = clamp(Math.hypot(d.y, d.z), Math.abs(limb.upper - limb.lower) + 1e-4, limb.upper + limb.lower - 1e-4);
	const open = Math.acos(clamp((limb.upper ** 2 + far ** 2 - limb.lower ** 2) / (2 * limb.upper * far), -1, 1));
	const upper = angleOf(d) + limb.bend * open;
	const knee = add(hip, { y: limb.upper * Math.cos(upper), z: limb.upper * Math.sin(upper) });
	return [wrap(upper - limb.upperAngle), wrap(angleOf(sub(end, knee)) - limb.lowerAngle)];
}

function pitch(a:number):Turn {
	return [a, 0, 0];
}

/** Pitches `bones` by `pitches`, one each. */
function setTurns(turns:WolfPose['turns'], bones:readonly WolfBone[], pitches:number[]):void {
	bones.forEach((bone, i) => {
		turns[bone] = pitch(pitches[i] ?? 0);
	});
}

/**
 * The leg bones' turns of `skeleton` for each foot where `feet` puts it, the body carried as `body`. A paw on the ground lies
 * flat; a hind foot stays as upright as it stands.
 */
function legTurns(skeleton:WolfSkeleton, body:Body, feet:{ [leg in LegName]:Foot }):WolfPose['turns'] {
	const turns:WolfPose['turns'] = {};
	const frontLimb = limbOf(skeleton.front.hip, skeleton.front.knee, skeleton.front.end);
	const hindLimb = limbOf(skeleton.hind.hip, skeleton.hind.knee, skeleton.hind.end);
	const hindFoot = sub(skeleton.hind.paw, skeleton.hind.end);
	for (const { leg, front, bones } of LEGS) {
		const foot = feet[leg];
		const hip = hipAt(skeleton, front, body);
		const carried = body.pitch + (front ? body.chest : 0);
		if (front) {
			const end = { y: skeleton.front.end.y + foot.up, z: skeleton.front.end.z + foot.ahead };
			const [upper, lower] = reachTo(frontLimb, hip, end);
			setTurns(turns, bones, [upper - carried, lower - upper, foot.curl - lower]);
			continue;
		}
		const paw = { y: skeleton.hind.paw.y + foot.up, z: skeleton.hind.paw.z + foot.ahead };
		const [upper, lower] = reachTo(hindLimb, hip, sub(paw, pitched(hindFoot, foot.heel)));
		setTurns(turns, bones, [upper - carried, lower - upper, foot.heel - lower, foot.curl - foot.heel]);
	}
	return turns;
}

const PLANTED:{ [leg in LegName]:Foot } = { FL: STILL, FR: STILL, HL: STILL, HR: STILL };

/** `skeleton`'s body carried as `body`, its feet where `feet` puts them, and the head and tail turned as `rest` says. */
function posed(skeleton:WolfSkeleton, body:Body, feet:{ [leg in LegName]:Foot }, rest:WolfPose['turns']):WolfPose {
	return { lift: body.lift, ahead: body.ahead, turns: { Root: pitch(body.pitch), Chest: pitch(body.chest), ...rest, ...legTurns(skeleton, body, feet) } };
}

/** Standing at game time `t`: breathing, the head drifting, the tail swaying slowly. */
export function standPose(skeleton:WolfSkeleton, t:number):WolfPose {
	const breath = Math.sin(t * Math.PI * 2 * 0.25);
	const sway = Math.sin(t * Math.PI * 2 * 0.3);
	return posed(skeleton, { lift: -0.01 + 0.003 * breath, ahead: 0, pitch: 0, chest: 0.015 * breath }, PLANTED, {
		Neck: [0.05 * Math.sin(t * 0.37), 0.25 * Math.sin(t * 0.23), 0],
		Head: [0, 0.15 * Math.sin(t * 0.31 + 1), 0],
		Tail: [0, 0.12 * sway, 0],
		TailMid: [0, 0.12 * sway, 0],
		TailTip: [0, 0.1 * sway, 0],
	});
}

/** Going by `gait`, `phase` cycles in: every foot on its own beat, the body bobbing and rocking, the tail swinging. */
export function movePose(skeleton:WolfSkeleton, gait:Gait, phase:number):WolfPose {
	const beat = Math.PI * 2 * phase;
	const rock = gait.rock * Math.sin(beat);
	const body = { lift: -gait.crouch + gait.bob * Math.cos(2 * beat), ahead: 0, pitch: rock, chest: -0.6 * rock };
	const feet = { FL: footAt(gait, 'FL', phase), FR: footAt(gait, 'FR', phase), HL: footAt(gait, 'HL', phase), HR: footAt(gait, 'HR', phase) };
	const swing = 0.15 * Math.sin(beat);
	return posed(skeleton, body, feet, {
		Neck: [0.08 + 0.03 * Math.cos(2 * beat) - 0.4 * rock, 0, 0],
		Head: [-0.05, 0, 0],
		Tail: [-0.1, swing, 0],
		TailMid: [0, swing, 0],
		TailTip: [0, swing, 0],
	});
}

/** When in a bite (0 to 1) the jaws close: the moment the blow lands. */
export const BITE_HIT = 0.4;

/** `u` of the way through a bite: drawn back with the head up, a lunge with the head low, and back again. Feet stay put. */
export function bitePose(skeleton:WolfSkeleton, u:number):WolfPose {
	const draw = Math.sin(Math.PI * Math.min(1, u / (0.8 * BITE_HIT)));
	const lunge = u < BITE_HIT ? ease((u - 0.6 * BITE_HIT) / (0.4 * BITE_HIT)) : 1 - ease((u - BITE_HIT) / (1 - BITE_HIT));
	const body = { lift: -0.03 * draw - 0.035 * lunge, ahead: -0.03 * draw + 0.045 * lunge, pitch: -0.04 * draw + 0.04 * lunge, chest: 0.06 * lunge };
	return posed(skeleton, body, PLANTED, {
		Neck: [-0.3 * draw + 0.35 * lunge, 0, 0],
		Head: [-0.15 * draw + 0.3 * lunge, 0, 0],
		Tail: [0.3 * draw, 0, 0],
	});
}

/** How high the root rises lying on its side, so the flank rests on the ground (model units). */
const LYING = 0.088;

/** `u` of the way through falling onto its `side` (1 its right, -1 its left): legs gone slack, head down. */
export function fallPose(u:number, side:number):WolfPose {
	const e = Math.min(1, u) ** 2;
	return {
		lift: LYING * e,
		ahead: 0,
		turns: {
			Root: [0, 0, side * (Math.PI / 2) * e],
			Neck: [0.25 * e, -side * 0.25 * e, 0],
			Head: [0.2 * e, 0, 0],
			Tail: [0.6 * e, 0, 0],
			UpperArmL: pitch(-0.35 * e),
			ForearmL: pitch(0.4 * e),
			FrontPawL: pitch(0.5 * e),
			UpperArmR: pitch(-0.2 * e),
			ForearmR: pitch(0.3 * e),
			FrontPawR: pitch(0.5 * e),
			ThighL: pitch(0.45 * e),
			ShinL: pitch(-0.25 * e),
			HindPawL: pitch(0.5 * e),
			ThighR: pitch(0.3 * e),
			ShinR: pitch(-0.15 * e),
			HindPawR: pitch(0.5 * e),
		},
	};
}

const NO_TURN:Turn = [0, 0, 0];

/** `a` moved `w` (0 to 1) of the way to `b`, bone by bone. */
export function blendPose(a:WolfPose, b:WolfPose, w:number):WolfPose {
	const turns:WolfPose['turns'] = {};
	for (const bone of new Set([...Object.keys(a.turns), ...Object.keys(b.turns)]) as Set<WolfBone>) {
		const [p, q] = [a.turns[bone] ?? NO_TURN, b.turns[bone] ?? NO_TURN];
		turns[bone] = [p[0] + (q[0] - p[0]) * w, p[1] + (q[1] - p[1]) * w, p[2] + (q[2] - p[2]) * w];
	}
	return { lift: a.lift + (b.lift - a.lift) * w, ahead: a.ahead + (b.ahead - a.ahead) * w, turns };
}

/** A bone of a posed instance: its rest turn and place, where it stands at rest in the model, and its parent's rest turn in the model. */
interface RigBone {
	bone:THREE.Object3D;
	rest:THREE.Quaternion;
	at:THREE.Vector3;
	home:SidePoint;
	parent:THREE.Quaternion;
	parentInverse:THREE.Quaternion;
}

/** A posed instance's bones, and the loaded model they hang in, just under the instance's root. */
interface Rig {
	model:THREE.Object3D;
	bones:Map<WolfBone, RigBone>;
}

const ALL_BONES:readonly WolfBone[] = ['Root', 'Chest', 'Neck', 'Head', 'Tail', 'TailMid', 'TailTip', ...LEGS.flatMap((l) => l.bones)];
const rigs = new WeakMap<THREE.Object3D, Rig>();
const place = new THREE.Vector3();

/** `root`'s bones as they stand at rest, read the first time it is posed or measured. The model's frame is the loaded scene's, just under `root`. */
function rigOf(root:THREE.Object3D):Rig {
	const known = rigs.get(root);
	if (known) {
		return known;
	}
	const model = root.children[0] ?? root;
	model.updateWorldMatrix(true, true);
	const bones = new Map<WolfBone, RigBone>();
	for (const name of ALL_BONES) {
		const bone = root.getObjectByName(name);
		if (!bone) {
			continue;
		}
		const parent = new THREE.Quaternion();
		for (let n = bone.parent; n && n.parent !== root; n = n.parent) {
			parent.premultiply(n.quaternion);
		}
		const { y, z } = model.worldToLocal(bone.getWorldPosition(place));
		bones.set(name, { bone, rest: bone.quaternion.clone(), at: bone.position.clone(), home: { y, z }, parent, parentInverse: parent.clone().invert() });
	}
	const rig = { model, bones };
	rigs.set(root, rig);
	return rig;
}

/** The bone whose place at rest is each joint of a {@link WolfSkeleton}: the left legs', as the right ones mirror them. */
const JOINTS = {
	root: 'Root',
	chest: 'Chest',
	front: { hip: 'UpperArmL', knee: 'ForearmL', end: 'FrontPawL' },
	hind: { hip: 'ThighL', knee: 'ShinL', end: 'HindFootL', paw: 'HindPawL' },
} as const satisfies { [joint:string]:WolfBone | { [joint:string]:WolfBone } };

/** The skeleton of the wolf model `root` draws, read from its bones at rest and the scale it is drawn at. Throws for a bone it lacks. */
export function skeletonOf(root:THREE.Object3D):WolfSkeleton {
	const { model, bones } = rigOf(root);
	const home = (bone:WolfBone):SidePoint => {
		const found = bones.get(bone);
		if (!found) {
			throw new Error(`the wolf model has no bone ${bone}`);
		}
		return found.home;
	};
	const { front, hind } = JOINTS;
	return {
		meters: model.scale.y,
		root: home(JOINTS.root),
		chest: home(JOINTS.chest),
		front: { hip: home(front.hip), knee: home(front.knee), end: home(front.end) },
		hind: { hip: home(hind.hip), knee: home(hind.knee), end: home(hind.end), paw: home(hind.paw) },
	};
}

const euler = new THREE.Euler();
const turn = new THREE.Quaternion();
const offset = new THREE.Vector3();

/** Sets the rig's bones to `pose`: each turn about the model's axes, made local through its parent's rest turn. */
export function applyPose(root:THREE.Object3D, pose:WolfPose):void {
	for (const [name, b] of rigOf(root).bones) {
		const [x, y, z] = pose.turns[name] ?? NO_TURN;
		turn.setFromEuler(euler.set(x, y, z, 'YXZ'));
		b.bone.quaternion.copy(b.parentInverse).multiply(turn).multiply(b.parent).multiply(b.rest);
		if (name === 'Root') {
			b.bone.position.copy(b.at).add(offset.set(0, pose.lift, pose.ahead).applyQuaternion(b.parentInverse));
		}
	}
}
