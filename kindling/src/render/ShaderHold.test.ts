import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as THREE from 'three';
import { ShaderHold, type BuildingProgram } from './ShaderHold.js';

/** A hold over a fake three: each material gets its own program when built, ready once `ready` has it. */
function fakeHold():{ hold:ShaderHold; built:THREE.Material[]; ready:Set<THREE.Material> } {
	const built:THREE.Material[] = [];
	const ready = new Set<THREE.Material>();
	const programs = new Map<THREE.Material, BuildingProgram>();
	const hold = new ShaderHold(
		(objects) => {
			for (const object of objects) {
				const material = (object as THREE.Mesh).material as THREE.Material;
				built.push(material);
				programs.set(material, { isReady: () => ready.has(material) } as BuildingProgram);
			}
		},
		(material) => programs.get(material),
	);
	return { hold, built, ready };
}

/** Whether anything visible is drawn with a material whose shaders are not built: a frame would wait on it. */
function waitsInFrame(scene:THREE.Scene, ready:Set<THREE.Material>):boolean {
	let waits = false;
	scene.traverseVisible((object) => {
		waits ||= object instanceof THREE.Mesh && !ready.has(object.material as THREE.Material);
	});
	return waits;
}

describe('ShaderHold', () => {
	it('hides what comes with a new material until its shaders are built, and builds each material once', () => {
		const scene = new THREE.Scene();
		const { hold, built, ready } = fakeHold();
		const stone = new THREE.MeshStandardMaterial();
		const wall = new THREE.Mesh(new THREE.BoxGeometry(), stone);
		scene.add(wall);
		hold.update(scene);
		assert.equal(wall.visible, false);
		const tower = new THREE.Mesh(new THREE.BoxGeometry(), stone);
		scene.add(tower);
		hold.update(scene);
		assert.equal(tower.visible, false, 'one with the same material waits as well');
		assert.deepEqual(built, [stone]);
		ready.add(stone);
		hold.update(scene);
		assert.deepEqual([wall.visible, tower.visible, hold.size], [true, true, 0]);
		const gate = new THREE.Mesh(new THREE.BoxGeometry(), stone);
		scene.add(gate);
		hold.update(scene);
		assert.equal(gate.visible, true, 'its shaders built, it shows at once');
		assert.equal(built.length, 1);
	});

	it('builds a material again for what draws it otherwise (instanced), and once it is changed', () => {
		const scene = new THREE.Scene();
		const built:string[] = [];
		const programs = new Map<THREE.Material, BuildingProgram>();
		const hold = new ShaderHold(
			(objects) => {
				for (const object of objects) {
					const material = (object as THREE.Mesh).material as THREE.Material;
					built.push(`${(object as THREE.InstancedMesh).isInstancedMesh ? 'instanced' : 'plain'} v${material.version}`);
					programs.set(material, { isReady: () => true } as BuildingProgram);
				}
			},
			(material) => programs.get(material),
		);
		const plank = new THREE.MeshStandardMaterial();
		scene.add(new THREE.InstancedMesh(new THREE.BoxGeometry(), plank, 4));
		hold.update(scene);
		scene.add(new THREE.Mesh(new THREE.BoxGeometry(), plank));
		hold.update(scene);
		plank.needsUpdate = true;
		hold.update(scene);
		hold.update(scene);
		assert.deepEqual(built, ['instanced v0', 'plain v0', 'instanced v1', 'plain v1']);
	});

	it('builds all that arrives in one frame in one build, and a material drawn two ways one way a frame', () => {
		const scene = new THREE.Scene();
		const builds:string[][] = [];
		const programs = new Map<THREE.Material, BuildingProgram>();
		const hold = new ShaderHold(
			(objects) => {
				builds.push(objects.map((object) => object.name));
				for (const object of objects) {
					programs.set((object as THREE.Mesh).material as THREE.Material, { isReady: () => true } as BuildingProgram);
				}
			},
			(material) => programs.get(material),
		);
		const stone = new THREE.MeshStandardMaterial();
		const add = (name:string, mesh:THREE.Mesh):THREE.Mesh => {
			mesh.name = name;
			scene.add(mesh);
			return mesh;
		};
		add('wall', new THREE.Mesh(new THREE.BoxGeometry(), stone));
		add('tower', new THREE.Mesh(new THREE.BoxGeometry(), stone));
		add('roof', new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()));
		const paving = add('paving', new THREE.InstancedMesh(new THREE.BoxGeometry(), stone, 4));
		hold.update(scene);
		assert.deepEqual(builds, [['wall', 'roof']]);
		assert.equal(paving.visible, false, 'drawn another way, it waits its turn');
		hold.update(scene);
		hold.update(scene);
		assert.deepEqual(builds, [['wall', 'roof'], ['paving']]);
		assert.equal(paving.visible, true);
	});

	it('never lets a frame draw a shader still building, however things arrive', () => {
		const scene = new THREE.Scene();
		const { hold, built, ready } = fakeHold();
		const materials = Array.from({ length: 30 }, () => new THREE.MeshStandardMaterial());
		let held = 0;
		for (let frame = 0; frame < 120; frame++) {
			// A castle's pieces arrive a few a frame, and each material's shaders take 5 to 20 frames to build.
			if (frame < 60) {
				scene.add(new THREE.Mesh(new THREE.BoxGeometry(), materials[(frame * 7) % materials.length]));
			}
			built.forEach((material, i) => frame >= i * 2 + 5 + (i % 4) * 5 && ready.add(material));
			hold.update(scene);
			held += hold.size;
			assert.equal(waitsInFrame(scene, ready), false, `frame ${frame}`);
		}
		assert.equal(built.length, materials.length, 'each built once');
		assert.equal(hold.size, 0, 'all shown in the end');
		assert.ok(held > 0);
	});
});
