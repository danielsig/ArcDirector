// Turns a folder of source GLBs (Tripo exports, Mixamo-rigged) into slim game GLBs.
//
//   node kindling/scripts/build-models.mjs <srcDir> <outDir> [config.json]
//
// Needs Kindling built (`tsc`): it reuses `dist/assets/retarget.js`.
//
// The config (optional) holds the texture size and per-model fixes:
//   { "textureSize": 1024, "models": { "KnightMale": { "cloth": ["Skirt"] }, "Robe": { "innerShell": true } } }
// - `cloth`: these mesh nodes hang from the hips and blend into the leg on their side toward the hem
//   (for skirts and coat tails that were skinned to the wrong bones).
// - `humanoid`: VRM bone → node name, for a humanoid rigged off Mixamo; it then plays the shared clips.
// - `rigid`: mesh node → bone that carries all of it (a quiver Tripo smeared over the arm and head).
// - `innerShell`: a pitch-black inside for hollow garments (a robe with no legs reads as shadow), its
//   open edges (hem, front slit) closed with black triangles sinking inward.
// - `bow`: rig an unrigged bow (long axis +Y, string on −X) with five bones: `Grip`, `LimbUpper` and
//   `LimbLower` (weights fading out toward the grip), and `StringUpper` / `StringLower` from each tip
//   to the nock (the string's own vertices, all on one of them). The game draws it from code.
// - `bird`: rig an unrigged bird (facing +Z, wings spread along X): `Body`, `Head`, `Tail`, and
//   `WingL` / `WingTipL` / `WingR` / `WingTipR` under `Body`, and `Legs` as a root of its own. The game
//   flaps, hops and pecks it from code.
// - `quadruped`: a Tripo quadruped auto-rig (facing +Z): its bones get plain names (`Root`, `Chest`,
//   `Neck`, `Head`, `UpperArmL`, `ThighL`, `Tail`, …; see `QUADRUPED`) and its own clip is dropped. The
//   game poses it from code.
// - `textureSize`: this model's largest texture side, instead of the config's (small props need less).
// - `keepMagenta`: skip the magenta cleanup (on by default: Tripo leaves hot-pink smears in
//   textures, e.g. in hair, which get repainted from the colors around them).
// - `up`: the direction that is up in the source, `[x, y, z]`; the model is turned so it points +Y
//   (Tripo lays a sheet of props out on a tilted board).
// - `split`: an unrigged sheet of props (rocks, …) becomes one mesh per loose piece, `<Model>_<i>`,
//   biggest across first, each settled on its own flat underside (if it has one) with its origin at the
//   middle of its foot; its node keeps it where it stood. They share the one material, so the game draws
//   any of them with one texture.
//
// Per model: base color textures only, shrunk to JPEG; no animations. A model in several parts
// becomes one skinned mesh per kind of material (opaque, see-through, the black inner shell), its
// textures packed into one atlas (up to twice the texture size), so it costs one draw call per pass. Rigged models get
// `extras.toon.humanoid` (VRM bone name → node name) on the scene, so `humanBone` works.
// All Mixamo-rigged models share one skeleton, so their clips go once into `<outDir>/clips.glb`
// (rotations for every bone, position for the hips only, so clips fit any body; the hips sway over
// the planted foot, as Tripo exports pin them and slide the feet instead). Models on another
// skeleton keep their own clips.
//
// Clips from elsewhere: every GLB in `<srcDir>/clips` is a clip pack on the Unreal mannequin's skeleton
// (`pelvis`, `spine_01`, `thigh_l`, …: what free clip libraries are rigged to), with or without a mesh.
// Its clips join `clips.glb` retargeted, named in snake case (`Sit_Ground_Idle` → `sit_ground_idle`).
// A pack must be a plain GLB: unpack a meshopt-compressed one first.
import { mkdir, readFile, readdir, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { NodeIO } from '@gltf-transform/core';
import { dedup, joinPrimitives, prune, resample, textureCompress } from '@gltf-transform/functions';
import sharp from 'sharp';
import { poseRetargeter, qinv, qmul } from '../dist/assets/retarget.js';

const [srcDir, outDir, configPath] = process.argv.slice(2);
if (!srcDir || !outDir) {
	console.error('usage: node build-models.mjs <srcDir> <outDir> [config.json]');
	process.exit(1);
}
const config = configPath ? JSON.parse(await readFile(configPath, 'utf8')) : {};
const maxSize = config.textureSize ?? 1024;
const MIXAMO = 'mixamorig:';
/** Meters above a clip's lowest ankle within which a foot is on the ground (see `plantFeet`). */
const GROUNDED = 0.04;
/** Meters lower the other foot must get before the weight moves onto it. */
const SHIFT = 0.01;

/** VRM humanoid bone → Mixamo bone. */
const HUMANOID = {
	hips: 'Hips', spine: 'Spine', chest: 'Spine1', upperChest: 'Spine2', neck: 'Neck', head: 'Head',
	leftShoulder: 'LeftShoulder', leftUpperArm: 'LeftArm', leftLowerArm: 'LeftForeArm', leftHand: 'LeftHand',
	rightShoulder: 'RightShoulder', rightUpperArm: 'RightArm', rightLowerArm: 'RightForeArm', rightHand: 'RightHand',
	leftUpperLeg: 'LeftUpLeg', leftLowerLeg: 'LeftLeg', leftFoot: 'LeftFoot', leftToes: 'LeftToeBase',
	rightUpperLeg: 'RightUpLeg', rightLowerLeg: 'RightLeg', rightFoot: 'RightFoot', rightToes: 'RightToeBase',
	...fingers('left', (finger, joint) => `LeftHand${finger}${joint}`),
	...fingers('right', (finger, joint) => `RightHand${finger}${joint}`),
};

/**
 * One hand's VRM finger bones → a rig's, which `bone` names from the finger (`Thumb`, `Index`, `Middle`, `Ring`,
 * `Pinky`) and its joint, 1 to 3 from the knuckle (`leftIndexProximal` → `bone('Index', 1)`).
 */
function fingers(side, bone) {
	const out = {};
	for (const [vrm, finger] of [['Thumb', 'Thumb'], ['Index', 'Index'], ['Middle', 'Middle'], ['Ring', 'Ring'], ['Little', 'Pinky']]) {
		['Proximal', 'Intermediate', 'Distal'].forEach((joint, i) => {
			out[`${side}${vrm}${joint}`] = bone(finger, i + 1);
		});
	}
	return out;
}

/** VRM humanoid bone → the Unreal mannequin's bone: the skeleton of the clip packs in `<srcDir>/clips`. */
const MANNEQUIN = {
	hips: 'pelvis', spine: 'spine_01', chest: 'spine_02', upperChest: 'spine_03', neck: 'neck_01', head: 'head',
	...mannequinSide('left', 'l'),
	...mannequinSide('right', 'r'),
};

/** One side's VRM limb and finger bones → the mannequin's (`leftUpperArm` → `upperarm_l`, `leftIndexProximal` → `index_01_l`). */
function mannequinSide(side, suffix) {
	const out = fingers(side, (finger, joint) => `${finger.toLowerCase()}_0${joint}_${suffix}`);
	for (const [vrm, bone] of [['Shoulder', 'clavicle'], ['UpperArm', 'upperarm'], ['LowerArm', 'lowerarm'], ['Hand', 'hand'], ['UpperLeg', 'thigh'], ['LowerLeg', 'calf'], ['Foot', 'foot'], ['Toes', 'ball']]) {
		out[`${side}${vrm}`] = `${bone}_${suffix}`;
	}
	return out;
}

/** Tripo's quadruped bones by their plain names: `Head_0` is the chest, `Spine_0` the pelvis, `0_` the front legs, `1_` the hind legs. */
const QUADRUPED = {
	'tripo::Root': 'Root',
	'tripo::Head_0': 'Chest',
	'tripo::Head_1': 'Neck',
	'tripo::Head_2': 'Head',
	'tripo::Head_3': 'Muzzle',
	'tripo::Spine_0': 'Pelvis',
	'tripo::Tail_0': 'Tail',
	'tripo::Tail_1': 'TailMid',
	'bone_22': 'TailTip',
	...quadrupedSide('Left', 'L'),
	...quadrupedSide('Right', 'R'),
};

/** One side's leg bones (`tripo::0_Left_Limb_0` → `UpperArmL`). */
function quadrupedSide(side, suffix) {
	const out = {};
	['UpperArm', 'Forearm', 'FrontPaw'].forEach((bone, i) => {
		out[`tripo::0_${side}_Limb_${i}`] = bone + suffix;
	});
	['Thigh', 'Shin', 'HindFoot', 'HindPaw'].forEach((bone, i) => {
		out[`tripo::1_${side}_Limb_${i}`] = bone + suffix;
	});
	return out;
}

/** `walk.001` → `walk`, `Sit_Ground_Idle` → `sit_ground_idle`; Tripo's prompt-named clips get short names. */
function clipName(name) {
	const n = name.replace(/\.\d+$/, '');
	return /receive an item/i.test(n) ? 'receive' : n.toLowerCase().replace(/\s+/g, '_');
}

/** The `.glb` files in `dir`, by name; none when there is no such folder. */
async function glbsIn(dir) {
	const files = await readdir(dir).catch(() => []);
	return files.filter((f) => f.toLowerCase().endsWith('.glb')).sort();
}

const io = new NodeIO();
await mkdir(outDir, { recursive: true });

/** The shared clip library: the first Mixamo-rigged model's skeleton, plus every distinct clip. */
let library = null;

for (const file of await glbsIn(srcDir)) {
	const doc = await io.read(join(srcDir, file));
	const root = doc.getRoot();
	const nodes = root.listNodes();
	const mixamo = nodes.some((n) => n.getName() === `${MIXAMO}Hips`);
	const fixes = config.models?.[basename(file, '.glb')] ?? {};
	if (mixamo) {
		adoptStrayWeights(doc);
	}
	for (const name of fixes.cloth ?? []) {
		hangFromHips(nodes.find((n) => n.getName() === name));
	}
	for (const [name, bone] of Object.entries(fixes.rigid ?? {})) {
		weightToBone(nodes.find((n) => n.getName() === name), MIXAMO + bone);
	}
	if (fixes.innerShell) {
		addInnerShell(doc);
	}
	if (fixes.bow) {
		rigBow(doc);
	}
	if (fixes.bird) {
		rigBird(doc);
	}
	if (fixes.quadruped) {
		nameQuadruped(nodes);
		root.listAnimations().forEach(dropAnimation);
	}
	if (fixes.up) {
		standUp(doc, fixes.up);
	}
	if (fixes.split) {
		splitPieces(doc, basename(file, '.glb'));
	}

	for (const material of root.listMaterials()) {
		material.setNormalTexture(null);
		material.setMetallicRoughnessTexture(null);
		material.setOcclusionTexture(null);
		material.setEmissiveTexture(null);
	}
	for (const ext of root.listExtensionsUsed()) {
		ext.dispose();
	}
	if (mixamo) {
		const humanoid = {};
		for (const [bone, name] of Object.entries(HUMANOID)) {
			if (nodes.some((n) => n.getName() === MIXAMO + name)) {
				humanoid[bone] = MIXAMO + name;
			}
		}
		root.listScenes()[0].setExtras({ toon: { humanoid } });
		if (!library) {
			library = await skeletonOnly(join(srcDir, file));
			// The bone map gives runtime fitting the library's hip height.
			library.getRoot().listScenes()[0].setExtras({ toon: { humanoid } });
		}
		addClips(library, doc);
		root.listAnimations().forEach(dropAnimation);
	} else if (fixes.humanoid) {
		// A humanoid on its own skeleton: the shared clips reach it through this bone map.
		root.listScenes()[0].setExtras({ toon: { humanoid: fixes.humanoid } });
		root.listAnimations().forEach(dropAnimation);
	} else {
		for (const anim of root.listAnimations()) {
			anim.setName(clipName(anim.getName()));
		}
	}

	if (!fixes.keepMagenta) {
		await cleanMagenta(doc);
	}
	const atlased = await mergeParts(doc);
	const size = (fixes.textureSize ?? maxSize) * (atlased ? 2 : 1);

	await doc.transform(
		prune(),
		dedup(),
		textureCompress({ encoder: sharp, targetFormat: 'jpeg', quality: 85, resize: [size, size] }),
		prune(),
	);
	const out = join(outDir, basename(file));
	await io.write(out, doc);
	const own = !mixamo && !fixes.humanoid && root.listAnimations().length;
	console.log(`${basename(file)}: ${((await stat(out)).size / 1048576).toFixed(2)} MB${own ? ` (own clips: ${own})` : ''}`);
}

if (library) {
	for (const file of await glbsIn(join(srcDir, 'clips'))) {
		addClips(library, await io.read(join(srcDir, 'clips', file)), MANNEQUIN);
	}
	await library.transform(resample(), prune({ keepLeaves: true }), dedup());
	const out = join(outDir, 'clips.glb');
	await io.write(out, library);
	console.log(`clips.glb: ${library.getRoot().listAnimations().map((a) => a.getName()).join(', ')}`);
}

/** Hot pink to magenta (hue 295–350°, saturated, blue at least half of red, so burgundy is spared). */
function isMagenta(r, g, b) {
	const mx = Math.max(r, g, b);
	const mn = Math.min(r, g, b);
	if (mx < 70 || mx === mn || (mx - mn) / mx < 0.35 || b < 0.5 * r) {
		return false;
	}
	const hue = mx === r ? (60 * (g - b)) / (mx - mn) : mx === g ? 120 + (60 * (b - r)) / (mx - mn) : 240 + (60 * (r - g)) / (mx - mn);
	const h = (hue + 360) % 360;
	return h > 295 && h < 350;
}

/**
 * Repaints magenta pixels (grown by one pixel to catch blended fringes) from their neighbors,
 * layer by layer from the edge of each smear inward.
 */
async function cleanMagenta(doc) {
	const colorMaps = new Set(doc.getRoot().listMaterials().map((m) => m.getBaseColorTexture()).filter(Boolean));
	for (const tex of colorMaps) {
		const { data, info } = await sharp(Buffer.from(tex.getImage())).raw().toBuffer({ resolveWithObject: true });
		const { width: w, height: h, channels: c } = info;
		const bad = new Uint8Array(w * h);
		let count = 0;
		for (let i = 0; i < w * h; i++) {
			if (isMagenta(data[i * c], data[i * c + 1], data[i * c + 2])) {
				bad[i] = 1;
				count++;
			}
		}
		if (!count) {
			continue;
		}
		const grown = bad.slice();
		for (let i = 0; i < w * h; i++) {
			if (!bad[i]) {
				continue;
			}
			const x = i % w;
			for (const n of [i - 1, i + 1, i - w, i + w]) {
				if (n >= 0 && n < w * h && Math.abs((n % w) - x) <= 1) {
					grown[n] = 1;
				}
			}
		}
		let front = [];
		for (let i = 0; i < w * h; i++) {
			if (grown[i]) {
				front.push(i);
			}
		}
		while (front.length) {
			const filled = [];
			const rest = [];
			for (const i of front) {
				const x = i % w;
				const sum = [0, 0, 0];
				let k = 0;
				for (const n of [i - 1, i + 1, i - w, i + w]) {
					if (n >= 0 && n < w * h && Math.abs((n % w) - x) <= 1 && !grown[n]) {
						sum[0] += data[n * c];
						sum[1] += data[n * c + 1];
						sum[2] += data[n * c + 2];
						k++;
					}
				}
				if (k) {
					filled.push([i, sum.map((v) => Math.round(v / k))]);
				} else {
					rest.push(i);
				}
			}
			if (!filled.length) {
				break;
			}
			for (const [i, rgb] of filled) {
				data.set(rgb, i * c);
				grown[i] = 0;
			}
			front = rest;
		}
		const png = await sharp(data, { raw: { width: w, height: h, channels: c } }).png().toBuffer();
		tex.setImage(new Uint8Array(png)).setMimeType('image/png');
		console.log(`  ${tex.getName() || 'texture'}: repainted ${count} magenta pixels`);
	}
}

/**
 * Tripo sometimes weights a few vertices to an extra joint outside the Mixamo set (`neutral_bone`
 * at the origin) that never moves; their triangles then stretch into spikes as the body animates.
 * Such vertices take the weights of a vertex they share a triangle with.
 */
function adoptStrayWeights(doc) {
	for (const node of doc.getRoot().listNodes()) {
		const skin = node.getSkin();
		if (!skin) {
			continue;
		}
		const stray = new Set(skin.listJoints().flatMap((j, i) => (j.getName().startsWith(MIXAMO) ? [] : [i])));
		if (!stray.size) {
			continue;
		}
		for (const prim of node.getMesh().listPrimitives()) {
			const J = prim.getAttribute('JOINTS_0');
			const W = prim.getAttribute('WEIGHTS_0');
			const idx = prim.getIndices().getArray();
			const j = [];
			const w = [];
			const isStray = (v) => {
				J.getElement(v, j);
				W.getElement(v, w);
				return j.some((x, k) => stray.has(x) && w[k] > 0);
			};
			for (let t = 0; t < idx.length; t += 3) {
				const tri = [idx[t], idx[t + 1], idx[t + 2]];
				const donor = tri.find((v) => !isStray(v));
				if (donor === undefined) {
					continue;
				}
				J.getElement(donor, j);
				W.getElement(donor, w);
				const dj = j.slice();
				const dw = w.slice();
				for (const v of tri.filter(isStray)) {
					J.setElement(v, dj);
					W.setElement(v, dw);
				}
			}
		}
	}
}

/**
 * Reweights a skinned garment: hips at the waist, blending toward the hem into the leg on each
 * vertex's side (+x is the model's left), half each at the middle.
 */
function hangFromHips(node) {
	const skin = node?.getSkin();
	if (!skin) {
		throw new Error(`cloth: no skinned node ${node?.getName()}`);
	}
	const joints = skin.listJoints().map((j) => j.getName());
	const [hips, left, right] = ['Hips', 'LeftUpLeg', 'RightUpLeg'].map((b) => joints.indexOf(MIXAMO + b));
	for (const prim of node.getMesh().listPrimitives()) {
		const pos = prim.getAttribute('POSITION');
		const J = prim.getAttribute('JOINTS_0');
		const W = prim.getAttribute('WEIGHTS_0');
		const top = pos.getMax([])[1];
		const hem = pos.getMin([])[1];
		const p = [];
		for (let i = 0; i < pos.getCount(); i++) {
			pos.getElement(i, p);
			const down = Math.min(1, Math.max(0, (top - p[1]) / (top - hem || 1)));
			const leg = 0.75 * down * down;
			const side = Math.min(1, Math.max(-1, p[0] / 0.1));
			J.setElement(i, [hips, left, right, 0]);
			W.setElement(i, [1 - leg, (leg * (1 + side)) / 2, (leg * (1 - side)) / 2, 0]);
		}
	}
}

/** Every vertex of a skinned mesh node on one bone. */
function weightToBone(node, bone) {
	const joint = node?.getSkin()?.listJoints().findIndex((j) => j.getName() === bone) ?? -1;
	if (joint < 0) {
		throw new Error(`rigid: no skinned node ${node?.getName()} with bone ${bone}`);
	}
	for (const prim of node.getMesh().listPrimitives()) {
		const J = prim.getAttribute('JOINTS_0');
		const W = prim.getAttribute('WEIGHTS_0');
		for (let i = 0; i < J.getCount(); i++) {
			J.setElement(i, [joint, 0, 0, 0]);
			W.setElement(i, [1, 0, 0, 0]);
		}
	}
}

function clamp01(v) {
	return Math.min(1, Math.max(0, v));
}

/** 0 at `a`, 1 at `b`, smooth between (`a` > `b` runs downhill). */
function smoothstep(a, b, v) {
	const t = clamp01((v - a) / (b - a));
	return t * t * (3 - 2 * t);
}

/**
 * Skins the scene's one unrigged mesh node. `bones` are `{ name, parent?, at }` (rest positions in
 * the mesh's space, no rotation), parents first; `weigh(position, vertex)` gives up to four
 * `[bone index, weight]` pairs.
 */
function addSkin(doc, bones, weigh) {
	const root = doc.getRoot();
	const scene = root.listScenes()[0];
	const node = root.listNodes().find((n) => n.getMesh() && !n.getSkin());
	if (!node) {
		throw new Error('addSkin: no unrigged mesh node');
	}
	const buffer = root.listBuffers()[0];
	const joints = [];
	for (const bone of bones) {
		const parent = bone.parent === undefined ? null : bones[bone.parent];
		const at = parent ? bone.at.map((v, k) => v - parent.at[k]) : bone.at;
		const joint = doc.createNode(bone.name).setTranslation(at);
		(parent ? joints[bone.parent] : scene).addChild(joint);
		joints.push(joint);
	}
	const ibm = new Float32Array(bones.length * 16);
	bones.forEach((bone, i) => {
		ibm.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -bone.at[0], -bone.at[1], -bone.at[2], 1], i * 16);
	});
	const skin = doc.createSkin('rig').setSkeleton(joints[0])
		.setInverseBindMatrices(doc.createAccessor().setType('MAT4').setArray(ibm).setBuffer(buffer));
	joints.forEach((j) => skin.addJoint(j));
	node.setSkin(skin);
	for (const prim of node.getMesh().listPrimitives()) {
		const pos = prim.getAttribute('POSITION');
		const n = pos.getCount();
		const J = new Uint16Array(n * 4);
		const W = new Float32Array(n * 4);
		const p = [];
		for (let i = 0; i < n; i++) {
			pos.getElement(i, p);
			const pairs = weigh(p, i).filter(([, w]) => w > 1e-4).slice(0, 4);
			const sum = pairs.reduce((s, [, w]) => s + w, 0) || 1;
			pairs.forEach(([b, w], k) => {
				J[i * 4 + k] = b;
				W[i * 4 + k] = w / sum;
			});
			if (!pairs.length) {
				W[i * 4] = 1;
			}
		}
		prim.setAttribute('JOINTS_0', doc.createAccessor().setType('VEC4').setArray(J).setBuffer(buffer));
		prim.setAttribute('WEIGHTS_0', doc.createAccessor().setType('VEC4').setArray(W).setBuffer(buffer));
	}
}

/** Vertex groups of a primitive joined by triangles or by sharing a position: [vertex indices]. */
function islands(prim) {
	const pos = prim.getAttribute('POSITION');
	const n = pos.getCount();
	const up = Int32Array.from({ length: n }, (_, i) => i);
	const find = (i) => {
		while (up[i] !== i) {
			up[i] = up[up[i]];
			i = up[i];
		}
		return i;
	};
	const join = (a, b) => {
		up[find(a)] = find(b);
	};
	const seen = new Map();
	const p = [];
	for (let i = 0; i < n; i++) {
		const key = pos.getElement(i, p).map((v) => v.toFixed(5)).join();
		if (seen.has(key)) {
			join(i, seen.get(key));
		} else {
			seen.set(key, i);
		}
	}
	const idx = prim.getIndices().getArray();
	for (let t = 0; t < idx.length; t += 3) {
		join(idx[t], idx[t + 1]);
		join(idx[t], idx[t + 2]);
	}
	const groups = new Map();
	for (let i = 0; i < n; i++) {
		const r = find(i);
		groups.set(r, [...(groups.get(r) ?? []), i]);
	}
	return [...groups.values()];
}

/** A turn about the origin that points `up` (a direction) to +Y, for `[x, y, z]`; null if it already does. */
function turnUp(up) {
	const len = Math.hypot(...up);
	const [ux, uy, uz] = up.map((v) => v / len);
	// Rodrigues: the axis is up × +Y, the angle between them.
	const s = Math.hypot(uz, ux);
	const c = uy;
	if (s < 1e-9) {
		return c > 0 ? null : ([x, y, z]) => [x, -y, -z];
	}
	const [kx, kz] = [-uz / s, ux / s];
	return ([x, y, z]) => {
		const dot = kx * x + kz * z;
		return [
			x * c + (-kz * y) * s + kx * dot * (1 - c),
			y * c + (kz * x - kx * z) * s,
			z * c + (kx * y) * s + kz * dot * (1 - c),
		];
	};
}

/** Applies `turn` to a primitive's positions and normals. */
function turnPrim(prim, turn) {
	for (const semantic of ['POSITION', 'NORMAL']) {
		const acc = prim.getAttribute(semantic);
		for (let i = 0, v = []; acc && i < acc.getCount(); i++) {
			acc.setElement(i, turn(acc.getElement(i, v)));
		}
	}
}

/** Turns every mesh about the origin so `up` points +Y. */
function standUp(doc, up) {
	const turn = turnUp(up);
	for (const prim of turn ? doc.getRoot().listMeshes().flatMap((m) => m.listPrimitives()) : []) {
		turnPrim(prim, turn);
	}
}

/**
 * The flat underside a piece rests on, as the (area-weighted) normal of its faces pointing within about 35°
 * of straight down; undefined when they are under a tenth of it (an open-bottomed shell has none).
 */
function baseNormal(prim) {
	const pos = prim.getAttribute('POSITION').getArray();
	const idx = prim.getIndices().getArray();
	const sum = [0, 0, 0];
	let total = 0;
	let base = 0;
	for (let t = 0; t < idx.length; t += 3) {
		const [a, b, c] = [idx[t] * 3, idx[t + 1] * 3, idx[t + 2] * 3];
		const u = [0, 1, 2].map((k) => pos[b + k] - pos[a + k]);
		const v = [0, 1, 2].map((k) => pos[c + k] - pos[a + k]);
		const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
		const area = Math.hypot(...n);
		total += area;
		if (area > 0 && n[1] / area < -0.82) {
			base += area;
			n.forEach((x, k) => {
				sum[k] += x;
			});
		}
	}
	return base > total * 0.1 ? sum : undefined;
}

/**
 * One mesh per loose piece of each unrigged mesh (see `split`), biggest across first: each settled on its own
 * flat underside if it has one (sheets are never laid out quite level), then stood with its foot on the origin.
 */
function splitPieces(doc, name) {
	const root = doc.getRoot();
	const scene = root.listScenes()[0];
	const buffer = root.listBuffers()[0];
	const pieces = [];
	for (const node of root.listNodes().filter((n) => n.getMesh() && !n.getSkin())) {
		const mesh = node.getMesh();
		for (const prim of mesh.listPrimitives()) {
			const idx = prim.getIndices().getArray();
			for (const verts of islands(prim)) {
				const remap = new Map(verts.map((v, i) => [v, i]));
				const piece = doc.createPrimitive().setMaterial(prim.getMaterial());
				for (const semantic of prim.listSemantics()) {
					const src = prim.getAttribute(semantic);
					const size = src.getElementSize();
					const out = new (src.getArray().constructor)(verts.length * size);
					for (let i = 0, e = []; i < verts.length; i++) {
						out.set(src.getElement(verts[i], e), i * size);
					}
					piece.setAttribute(semantic, doc.createAccessor().setType(src.getType()).setArray(out).setBuffer(buffer));
				}
				const tris = [];
				for (let t = 0; t < idx.length; t += 3) {
					if (remap.has(idx[t])) {
						tris.push(remap.get(idx[t]), remap.get(idx[t + 1]), remap.get(idx[t + 2]));
					}
				}
				piece.setIndices(doc.createAccessor().setType('SCALAR').setArray(new (verts.length > 65535 ? Uint32Array : Uint16Array)(tris)).setBuffer(buffer));
				const base = baseNormal(piece);
				const turn = base && turnUp(base.map((v) => -v));
				if (turn) {
					turnPrim(piece, turn);
				}
				// The foot's middle: centered on the ground, standing on its lowest point.
				const pos = piece.getAttribute('POSITION');
				const min = [Infinity, Infinity, Infinity];
				const max = [-Infinity, -Infinity, -Infinity];
				for (let i = 0, p = []; i < pos.getCount(); i++) {
					pos.getElement(i, p).forEach((v, a) => {
						min[a] = Math.min(min[a], v);
						max[a] = Math.max(max[a], v);
					});
				}
				const foot = [(min[0] + max[0]) / 2, min[1], (min[2] + max[2]) / 2];
				for (let i = 0, p = []; i < pos.getCount(); i++) {
					pos.setElement(i, pos.getElement(i, p).map((v, a) => v - foot[a]));
				}
				pieces.push({ piece, foot, across: Math.max(max[0] - min[0], max[2] - min[2]) });
			}
			prim.dispose();
		}
		node.dispose();
		mesh.dispose();
	}
	pieces.sort((a, b) => b.across - a.across).forEach(({ piece, foot }, i) => {
		const mesh = doc.createMesh(`${name}_${i}`).addPrimitive(piece);
		scene.addChild(doc.createNode(`${name}_${i}`).setMesh(mesh).setTranslation(foot));
	});
}

function rigBow(doc) {
	const prim = doc.getRoot().listMeshes()[0].listPrimitives()[0];
	const pos = prim.getAttribute('POSITION');
	const [min, max] = [pos.getMin([]), pos.getMax([])];
	const height = max[1] - min[1];
	const mid = (min[1] + max[1]) / 2;
	// Grip half-length: both Tripo bows hold about 0.19 of their height on each side of the middle.
	const grip = 0.19 * height;
	const p = [];
	const box = (vs) => {
		const lo = [Infinity, Infinity, Infinity];
		const hi = [-Infinity, -Infinity, -Infinity];
		for (const v of vs) {
			pos.getElement(v, p);
			p.forEach((c, k) => {
				lo[k] = Math.min(lo[k], c);
				hi[k] = Math.max(hi[k], c);
			});
		}
		return { lo, hi };
	};
	// The string: one long, thin island.
	const string = islands(prim).map((vs) => ({ vs, ...box(vs) })).find(({ lo, hi }) =>
		hi[1] - lo[1] > 0.6 * height && hi[0] - lo[0] < 0.05 * height && hi[2] - lo[2] < 0.05 * height);
	if (!string) {
		throw new Error('bow: no string found');
	}
	const onString = new Set(string.vs);
	const stringX = (string.lo[0] + string.hi[0]) / 2;
	const stringZ = (string.lo[2] + string.hi[2]) / 2;
	// The grip's middle, where the hand and the arrow sit.
	let gripX = 0;
	let k = 0;
	for (let i = 0; i < pos.getCount(); i++) {
		if (!onString.has(i) && Math.abs(pos.getElement(i, p)[1] - mid) < 0.05 * height) {
			gripX += p[0];
			k++;
		}
	}
	gripX /= k || 1;
	addSkin(doc, [
		{ name: 'Grip', at: [gripX, mid, 0] },
		{ name: 'LimbUpper', parent: 0, at: [gripX, mid + grip, 0] },
		{ name: 'LimbLower', parent: 0, at: [gripX, mid - grip, 0] },
		{ name: 'StringUpper', parent: 1, at: [stringX, string.hi[1], stringZ] },
		{ name: 'StringLower', parent: 2, at: [stringX, string.lo[1], stringZ] },
	], (v, i) => {
		const upper = v[1] >= mid;
		if (onString.has(i)) {
			return [[upper ? 3 : 4, 1]];
		}
		const limb = clamp01((Math.abs(v[1] - mid) - grip) / (height / 2 - grip));
		return [[0, 1 - limb], [upper ? 1 : 2, limb]];
	});
}

/** Renames a Tripo quadruped's bones (`QUADRUPED`); throws when one is missing, so a changed rig is not built half-named. */
function nameQuadruped(nodes) {
	for (const [from, to] of Object.entries(QUADRUPED)) {
		const node = nodes.find((n) => n.getName() === from);
		if (!node) {
			throw new Error(`quadruped: no bone ${from}`);
		}
		node.setName(to);
	}
}

/** Rigs a bird by regions of its bounding box (fractions fitted to Tripo's raven, wings spread). */
function rigBird(doc) {
	const pos = doc.getRoot().listMeshes()[0].listPrimitives()[0].getAttribute('POSITION');
	const [min, max] = [pos.getMin([]), pos.getMax([])];
	const span = max[0] - min[0];
	const h = max[1] - min[1];
	const d = max[2] - min[2];
	const X = (f) => f * span;
	const Y = (f) => min[1] + f * h;
	const Z = (f) => f * d;
	const shoulder = Y(0.75);
	const hip = [0, Y(0.4), Z(0.15)];
	// The wing's leading edge and how wide each painted feather is, front to back, and how much less
	// each feather behind the leading one follows `WingTip`.
	const lead = Z(0.335);
	const featherWidth = Z(0.026);
	const featherDrop = 0.05;
	addSkin(doc, [
		// Pivots at the hips, so leaning tips the bird over its feet.
		{ name: 'Body', at: hip },
		{ name: 'Head', parent: 0, at: [0, Y(0.8), Z(0.06)] },
		{ name: 'Tail', parent: 0, at: [0, Y(0.42), Z(-0.12)] },
		{ name: 'WingL', parent: 0, at: [X(0.07), shoulder, 0] },
		{ name: 'WingTipL', parent: 3, at: [X(0.12), shoulder, 0] },
		{ name: 'WingR', parent: 0, at: [-X(0.07), shoulder, 0] },
		{ name: 'WingTipR', parent: 5, at: [-X(0.12), shoulder, 0] },
		// A root of its own, so the feet stay planted whatever the body does.
		{ name: 'Legs', at: hip },
	], ([x, y, z]) => {
		const ax = Math.abs(x);
		const left = x > 0;
		// Fades in from the spine across the wing's root, so folding the wing pulls the back with it;
		// inside the body only the back (high, behind the shoulder) follows, not the chest.
		const back = smoothstep(Y(0.6), Y(0.7), y) * (1 - smoothstep(Z(0.02), Z(0.1), z));
		const inside = 1 - smoothstep(X(0.05), X(0.08), ax);
		const wing = smoothstep(0, X(0.22), ax) * smoothstep(Y(0.42), Y(0.52), y) * (1 - inside * (1 - back));
		// Rises all the way out to the feather tips, so turning the tip curls the wing gradually; each
		// feather back from the leading one turns a little less, so folded they lie the same way.
		const feather = Math.max(0, Math.floor((lead - z) / featherWidth));
		const tip = smoothstep(X(0.12), X(0.45), ax) * Math.max(0, 1 - featherDrop * feather);
		const legs = (1 - smoothstep(X(0.06), X(0.08), ax)) * (1 - smoothstep(Y(0.34), Y(0.4), y)) * smoothstep(Z(0.05), Z(0.1), z);
		const rest = 1 - wing - legs;
		const head = rest * smoothstep(Y(0.74), Y(0.84), y);
		// Reaches forward under the rump and up the back, so the tail moves the body it grows from.
		const tail = rest * (1 - smoothstep(Y(0.48), Y(0.62), y)) * smoothstep(Z(0.05), Z(-0.12), z);
		return [
			[0, Math.max(0, rest - head - tail)],
			[1, head],
			[2, tail],
			[left ? 3 : 5, wing * (1 - tip)],
			[left ? 4 : 6, wing * tip],
			[7, legs],
		];
	});
}

/**
 * Joins a model's skinned parts into one mesh on the first part's node, one primitive per kind of
 * material, packing each kind's base color textures into one atlas. Returns whether it made an atlas.
 */
async function mergeParts(doc) {
	const root = doc.getRoot();
	const parts = root.listNodes().filter((n) => n.getMesh() && n.getSkin());
	const prims = parts.flatMap((n) => n.getMesh().listPrimitives());
	const skin = parts[0]?.getSkin();
	if (prims.length < 2) {
		return false;
	}
	const still = (n) => n.getTranslation().every((v) => Math.abs(v) < 1e-6) && n.getScale().every((v) => Math.abs(v - 1) < 1e-6)
		&& Math.abs(n.getRotation()[3]) > 1 - 1e-6;
	if (parts.some((n) => n.getSkin() !== skin || !still(n))) {
		console.warn('  parts differ in skin or transform: not merged');
		return false;
	}
	const kinds = new Map();
	for (const prim of prims) {
		const m = prim.getMaterial();
		const kind = [m?.getAlphaMode(), m?.getDoubleSided(), m?.getName() === 'inner_shell'].join();
		kinds.set(kind, [...(kinds.get(kind) ?? []), prim]);
	}
	let atlased = false;
	const mesh = doc.createMesh(parts[0].getMesh().getName());
	for (const group of kinds.values()) {
		const materials = [...new Set(group.map((p) => p.getMaterial()))];
		const material = materials.length > 1 ? await atlas(doc, materials, group) : materials[0];
		atlased ||= materials.length > 1;
		group.forEach((prim) => prim.setMaterial(material));
		const joined = group.length > 1 ? joinPrimitives(group) : group[0];
		mesh.addPrimitive(joined);
	}
	for (const part of parts) {
		const old = part.getMesh();
		part.setMesh(null);
		if (part !== parts[0]) {
			part.setSkin(null);
		}
		old.dispose();
	}
	parts[0].setMesh(mesh);
	return atlased;
}

/**
 * One material for `materials` (used by `prims`): their base color textures (tinted by their color
 * factors; a flat swatch where there is none) packed into one square atlas of power-of-two tiles,
 * each primitive's UVs moved into its tile.
 */
async function atlas(doc, materials, prims) {
	const tiles = [];
	for (const m of materials) {
		const tex = m.getBaseColorTexture();
		const [r, g, b] = m.getBaseColorFactor();
		let img;
		let side = 16;
		if (tex) {
			const meta = await sharp(Buffer.from(tex.getImage())).metadata();
			side = 2 ** Math.round(Math.log2(Math.max(meta.width, meta.height)));
			img = await sharp(Buffer.from(tex.getImage())).removeAlpha().resize(side, side, { fit: 'fill' }).linear([r, g, b], [0, 0, 0]).raw().toBuffer();
		} else {
			img = Buffer.alloc(side * side * 3);
			for (let i = 0; i < side * side; i++) {
				img.set([r, g, b].map((c) => Math.round(255 * c ** (1 / 2.2))), i * 3);
			}
		}
		tiles.push({ m, side, img });
	}
	// Quadtree packing: power-of-two squares, biggest first, always fit a square of their total area.
	tiles.sort((x, y) => y.side - x.side);
	const area = tiles.reduce((sum, t) => sum + t.side * t.side, 0);
	const S = 2 ** Math.ceil(Math.log2(Math.sqrt(area)));
	const free = [{ x: 0, y: 0, side: S }];
	for (const t of tiles) {
		free.sort((p, q) => p.side - q.side);
		let cell = free.splice(free.findIndex((f) => f.side >= t.side), 1)[0];
		while (cell.side > t.side) {
			const h = cell.side / 2;
			free.push({ x: cell.x + h, y: cell.y, side: h }, { x: cell.x, y: cell.y + h, side: h }, { x: cell.x + h, y: cell.y + h, side: h });
			cell = { x: cell.x, y: cell.y, side: h };
		}
		Object.assign(t, { x: cell.x, y: cell.y });
	}
	const png = await sharp({ create: { width: S, height: S, channels: 3, background: '#000' } })
		.composite(tiles.map((t) => ({ input: t.img, raw: { width: t.side, height: t.side, channels: 3 }, left: t.x, top: t.y })))
		.png().toBuffer();
	// Into each tile, half a texel in from its edges so neighbors do not bleed in.
	const done = new Set();
	for (const prim of prims) {
		const t = tiles.find((tile) => tile.m === prim.getMaterial());
		const uv = prim.getAttribute('TEXCOORD_0');
		if (!uv || done.has(uv)) {
			continue;
		}
		done.add(uv);
		const flat = !t.m.getBaseColorTexture();
		const a = [];
		for (let i = 0; i < uv.getCount(); i++) {
			uv.getElement(i, a);
			const [u, v] = flat ? [0.5, 0.5] : a;
			uv.setElement(i, [(t.x + 0.5 + u * (t.side - 1)) / S, (t.y + 0.5 + v * (t.side - 1)) / S]);
		}
	}
	const texture = doc.createTexture('atlas').setImage(new Uint8Array(png)).setMimeType('image/png');
	return doc.createMaterial(materials[0].getName()).setBaseColorTexture(texture)
		.setAlphaMode(materials[0].getAlphaMode()).setDoubleSided(materials[0].getDoubleSided())
		.setRoughnessFactor(1).setMetallicFactor(0);
}

/**
 * Single-sided materials plus a pitch-black copy of every surface facing inward, and black triangles
 * closing each open edge loop (a robe's hem and the slit up its front) into a crevice that sinks to
 * a point inside the loop, so nothing shows through the gap.
 */
function addInnerShell(doc) {
	const black = doc.createMaterial('inner_shell').setBaseColorFactor([0, 0, 0, 1]).setRoughnessFactor(1).setMetallicFactor(0);
	for (const material of doc.getRoot().listMaterials()) {
		material.setDoubleSided(false);
	}
	for (const node of doc.getRoot().listNodes().filter((n) => n.getMesh())) {
		const mesh = node.getMesh();
		const hips = node.getSkin()?.listJoints().findIndex((j) => j.getName() === `${MIXAMO}Hips`) ?? -1;
		for (const prim of mesh.listPrimitives()) {
			const idx = prim.getIndices().getArray();
			const flipped = idx.slice();
			for (let i = 0; i < flipped.length; i += 3) {
				flipped[i + 1] = idx[i + 2];
				flipped[i + 2] = idx[i + 1];
			}
			const loops = openLoops(prim);
			const count = prim.getAttribute('POSITION').getCount();
			const inner = doc.createPrimitive().setMaterial(black).setMode(prim.getMode());
			for (const semantic of prim.listSemantics()) {
				// One more vertex per loop, its middle: on the hips if skinned (the hem swings round it).
				const source = prim.getAttribute(semantic);
				const size = source.getElementSize();
				const array = new (source.getArray().constructor)((count + loops.length) * size);
				array.set(source.getArray());
				loops.forEach((loop, k) => {
					const fill = { POSITION: loop.middle, JOINTS_0: [Math.max(hips, 0), 0, 0, 0], WEIGHTS_0: [1, 0, 0, 0], NORMAL: [0, -1, 0] }[semantic];
					array.set(fill ?? [], (count + k) * size);
				});
				source.setArray(array);
				inner.setAttribute(semantic, source);
			}
			const caps = loops.flatMap((loop, k) => loop.edges.flatMap(([from, to]) => [to, from, count + k]));
			const all = new (count + loops.length > 65535 ? Uint32Array : idx.constructor)([...flipped, ...caps]);
			inner.setIndices(doc.createAccessor().setType('SCALAR').setArray(all).setBuffer(prim.getIndices().getBuffer()));
			mesh.addPrimitive(inner);
		}
	}
}

/**
 * A primitive's open edge loops (edges only one triangle has, welded by position), each with its
 * edges (vertex indices, in their triangle's order) and the middle of its vertices.
 */
function openLoops(prim) {
	const pos = prim.getAttribute('POSITION');
	const idx = prim.getIndices().getArray();
	const at = (v) => pos.getElement(v, []);
	const weld = new Map();
	const welded = Array.from({ length: pos.getCount() }, (_, v) => {
		const key = at(v).map((c) => Math.round(c * 1e4)).join();
		return weld.get(key) ?? (weld.set(key, v), v);
	});
	const uses = new Map();
	for (let t = 0; t < idx.length; t += 3) {
		for (let e = 0; e < 3; e++) {
			const [from, to] = [idx[t + e], idx[t + ((e + 1) % 3)]];
			const key = [welded[from], welded[to]].sort((x, y) => x - y).join();
			uses.set(key, [...(uses.get(key) ?? []), [from, to]]);
		}
	}
	const open = [...uses.values()].filter((u) => u.length === 1).map(([edge]) => edge);
	// Loops: edges joined through shared (welded) vertices.
	const loops = [];
	const left = new Set(open);
	while (left.size) {
		const loop = [left.values().next().value];
		left.delete(loop[0]);
		const ends = new Set(loop[0].map((v) => welded[v]));
		for (let grew = true; grew;) {
			grew = false;
			for (const edge of left) {
				if (edge.some((v) => ends.has(welded[v]))) {
					loop.push(edge);
					left.delete(edge);
					edge.forEach((v) => ends.add(welded[v]));
					grew = true;
				}
			}
		}
		const points = [...ends].map(at);
		const middle = [0, 1, 2].map((k) => points.reduce((sum, q) => sum + q[k], 0) / points.length);
		loops.push({ edges: loop, middle });
	}
	return loops;
}

/** Disposes a clip with its samplers, so `prune` can drop the keyframe data. */
function dropAnimation(anim) {
	for (const sampler of anim.listSamplers()) {
		sampler.dispose();
	}
	anim.dispose();
}

/** A copy of a model with its skeleton nodes and nothing else. */
async function skeletonOnly(path) {
	const doc = await io.read(path);
	const root = doc.getRoot();
	for (const node of root.listNodes()) {
		node.setMesh(null);
		node.setSkin(null);
	}
	root.listAnimations().forEach(dropAnimation);
	for (const prop of [...root.listMeshes(), ...root.listSkins(), ...root.listMaterials(), ...root.listTextures()]) {
		prop.dispose();
	}
	for (const ext of root.listExtensionsUsed()) {
		ext.dispose();
	}
	return doc;
}

/**
 * Removes the hips' steady drift across the ground (x, z), keeping sway and bob, so a walk plays in
 * place and the game moves the character.
 */
function inPlace(times, xyz) {
	const n = times.length;
	const span = times[n - 1] - times[0] || 1;
	const dx = xyz[(n - 1) * 3] - xyz[0];
	const dz = xyz[(n - 1) * 3 + 2] - xyz[2];
	for (let i = 0; i < n; i++) {
		const t = (times[i] - times[0]) / span;
		xyz[i * 3] -= dx * t;
		xyz[i * 3 + 2] -= dz * t;
	}
}

/**
 * Tripo pins the hips on the ground (x, z), so a weight shift slides the feet under a still body.
 * Moves the hips (`xyz`, one per key) so the foot bearing the weight (the lower one, while on the
 * ground) stays put. `feet` holds both ankles' positions at each key.
 */
function plantFeet(xyz, feet) {
	const ground = Math.min(...feet.flat().map((p) => p[1])) + GROUNDED;
	let support = feet[0][0][1] < feet[0][1][1] ? 0 : 1;
	let dx = 0;
	let dz = 0;
	for (let f = 1; f < feet.length; f++) {
		if (feet[f][1 - support][1] < feet[f][support][1] - SHIFT) {
			support = 1 - support;
		}
		const [before, now] = [feet[f - 1][support], feet[f][support]];
		if (now[1] < ground) {
			dx += before[0] - now[0];
			dz += before[2] - now[2];
		}
		xyz[f * 3] += dx;
		xyz[f * 3 + 2] += dz;
	}
}

/** `node`'s position in the scene for one pose: `local` gives each node's rotation, `offset` its translation. */
function positionOf(node, local, offset) {
	const chain = [];
	for (let n = node; n; n = n.getParentNode()) {
		chain.unshift(n);
	}
	let turn = [0, 0, 0, 1];
	let at = [0, 0, 0];
	for (const n of chain) {
		const moved = qmul(qmul(turn, [...offset(n), 0]), qinv(turn));
		at = at.map((v, k) => v + moved[k]);
		turn = qmul(turn, local(n));
	}
	return at;
}

/** A track's value at time `t`: a lerp between keys of `size` numbers; rotations (4) take the short way, normalized. */
function sampleTrack(times, keys, t, size) {
	let i = 0;
	while (i < times.length - 1 && times[i + 1] <= t) {
		i++;
	}
	const j = Math.min(i + 1, times.length - 1);
	const u = j === i ? 0 : Math.min(1, Math.max(0, (t - times[i]) / (times[j] - times[i])));
	const a = Array.from(keys.subarray(i * size, i * size + size));
	const b = Array.from(keys.subarray(j * size, j * size + size));
	if (size !== 4) {
		return a.map((v, k) => v + (b[k] - v) * u);
	}
	const sign = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3] < 0 ? -1 : 1;
	const q = a.map((v, k) => v + (sign * b[k] - v) * u);
	const len = Math.hypot(...q) || 1;
	return q.map((v) => v / len);
}

/** A gltf-transform document's rest pose, for `poseRetargeter`. */
function rigOf(doc) {
	const order = [];
	const parent = new Map();
	const rest = new Map();
	const visit = (node, up) => {
		order.push(node.getName());
		parent.set(node.getName(), up?.getName());
		rest.set(node.getName(), node.getRotation());
		node.listChildren().forEach((c) => visit(c, node));
	};
	doc.getRoot().listScenes()[0].listChildren().forEach((n) => visit(n, undefined));
	return { order, parent, rest };
}

/** One animation's samplers for `path` (`rotation`, `translation`), by the name of the node each moves. */
function samplersOf(anim, path) {
	return new Map(anim.listChannels()
		.filter((c) => c.getTargetPath() === path)
		.map((c) => [c.getTargetNode().getName(), c.getSampler()]));
}

/** `node`'s value in `samplers` at time `t`, of `size` numbers; undefined when nothing moves it. */
function sampled(samplers, node, t, size) {
	const sampler = samplers.get(node.getName());
	return sampler && sampleTrack(sampler.getInput().getArray(), sampler.getOutput().getArray(), t, size);
}

/**
 * Copies `src`'s clips that `lib` lacks onto `lib`'s rig, retargeted; hips keep position (scaled to
 * `lib`'s hip height, moved over the planted foot, see {@link plantFeet}), other bones rotation only.
 * `humanoid` (VRM bone → `src`'s node) is for a `src` on another skeleton: each of `lib`'s bones is
 * driven by the one in its role, where without it namesakes drive each other.
 */
function addClips(lib, src, humanoid = {}) {
	const libRoot = lib.getRoot();
	const have = new Set(libRoot.listAnimations().map((a) => a.getName()));
	const byName = new Map(libRoot.listNodes().map((n) => [n.getName(), n]));
	const roles = libRoot.listScenes()[0].getExtras().toon.humanoid;
	const drivers = new Map(Object.entries(humanoid).map(([role, bone]) => [roles[role], bone]));
	const source = (bone) => drivers.get(bone) ?? bone;
	const driven = new Map([...byName.keys()].map((bone) => [source(bone), bone]));
	const hips = byName.get(roles.hips);
	const srcNodes = src.getRoot().listNodes();
	const srcHips = srcNodes.find((n) => n.getName() === source(roles.hips));
	const ankles = [byName.get(roles.leftFoot), byName.get(roles.rightFoot)];
	const buffer = libRoot.listBuffers()[0] ?? lib.createBuffer();
	const retarget = poseRetargeter(rigOf(src), rigOf(lib), source);
	const hipsScale = hips.getWorldMatrix()[13] / srcHips.getWorldMatrix()[13];
	for (const anim of src.getRoot().listAnimations()) {
		const name = clipName(anim.getName());
		if (have.has(name)) {
			continue;
		}
		have.add(name);
		const clip = lib.createAnimation(name);
		// Tripo rigs share bone names but not rest orientations: carry rotations over in world space,
		// pose by pose at every track's key times.
		const tracks = samplersOf(anim, 'rotation');
		const moves = samplersOf(anim, 'translation');
		const times = [...new Set([...tracks.values(), ...moves.values()].flatMap((t) => [...t.getInput().getArray()]))].sort((a, b) => a - b);
		const retargeted = new Map([...tracks.keys()].filter((bone) => driven.has(bone)).map((bone) => [driven.get(bone), new Float32Array(times.length * 4)]));
		const hipsKeys = new Float32Array(times.length * 3);
		const feet = [];
		times.forEach((t, f) => {
			const turns = new Map(srcNodes.map((n) => [n.getName(), sampled(tracks, n, t, 4)]));
			const pose = retarget((bone) => turns.get(bone));
			for (const [bone, keys] of retargeted) {
				keys.set(pose.get(bone) ?? [0, 0, 0, 1], f * 4);
			}
			// Where the source's hips stand in its scene, whatever moves them (a root bone above them too).
			const at = positionOf(srcHips, (n) => turns.get(n.getName()) ?? n.getRotation(), (n) => sampled(moves, n, t, 3) ?? n.getTranslation())
				.map((v) => v * hipsScale);
			hipsKeys.set(at, f * 3);
			const local = (n) => (retargeted.has(n.getName()) ? pose.get(n.getName()) : n.getRotation());
			feet.push(ankles.map((ankle) => positionOf(ankle, local, (n) => (n === hips ? at : n.getTranslation()))));
		});
		plantFeet(hipsKeys, feet);
		inPlace(times, hipsKeys);
		const input = lib.createAccessor().setType('SCALAR').setArray(Float32Array.from(times)).setBuffer(buffer);
		const keyed = [...retargeted].map(([bone, keys]) => [byName.get(bone), 'rotation', keys]);
		for (const [node, path, keys] of [...keyed, [hips, 'translation', hipsKeys]]) {
			const output = lib.createAccessor().setType(path === 'rotation' ? 'VEC4' : 'VEC3').setArray(keys).setBuffer(buffer);
			const sampler = lib.createAnimationSampler().setInput(input).setOutput(output).setInterpolation('LINEAR');
			clip.addSampler(sampler).addChannel(lib.createAnimationChannel().setTargetNode(node).setTargetPath(path).setSampler(sampler));
		}
	}
}

