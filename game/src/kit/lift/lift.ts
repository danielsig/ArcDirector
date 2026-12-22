import * as THREE from 'three';
import type { Control, ControlKind, JsonValue, Made, ValueSpec } from 'arc-director';
import { Component, type Cover, type GameObject } from '@arc-director/kindling';
import { BoxCollider } from '../../engine/components';
import { DemoMeshRenderer } from '../../engine/demo-mesh-renderer';
import { Furniture } from '../furniture/furniture';
import { CART_FLOOR } from '../props/dressing-plan';
import { propParts } from '../props/prop-meshes';
import { sharedMesh, thingAt, type Sense, type Thing } from '../thing';

/** How high each of its floors stands over its foot (m), by name: where it is called to. */
const FLOORS = { bottom: 0, middle: 3, top: 6 } as const;
type Floor = keyof typeof FLOORS;
const FLOOR_NAMES = Object.keys(FLOORS) as Floor[];

/** How fast it goes up and down (m/s), its lever full over. */
const SPEED = 1;

/** Meters across its bed and along it: a cart's. */
const SIZE = { x: 1.2, z: 1.4 } as const;

/** What its values may be set to: the floor it is called to, and the lever the hand holds over (-1 down, 1 up). `floor`, where it is, is only read. */
const LIFT_FIELDS:{ readonly [name:string]:ValueSpec } = {
	call: { type: 'option', options: FLOOR_NAMES },
	lever: { type: 'number', min: -1, max: 1 },
};

/** The kinds of row its panel holds: one of its floors to call it to, a lever that springs back, and where it is now. */
export const LIFT_KINDS:{ readonly [kind:string]:ControlKind<GameObject> } = {
	selector: { holds: 'option', help: 'one of its options' },
	lever: { holds: 'number', returns: true, help: 'a lever that springs back to the middle once let go' },
};

/** Its panel: the floor to call it to, its lever, and the floor it is at. */
const LIFT_ROWS:readonly Control[] = [{ kind: 'selector', name: 'call' }, { kind: 'lever', name: 'lever' }, { kind: 'selector', name: 'floor' }];

/**
 * A lift: a cart's bed that rises and sinks between its floors, ridden by whoever sits in it. Called to a floor
 * (`call`), it goes there and stops; its lever, while held over, takes it up or down, and let go, it settles at the
 * nearest floor. Feet rest on its bed wherever it stands, through a terrain cover.
 */
export class Lift extends Component {
	public static override saved = ['call', 'height'];
	public call:Floor = 'bottom';
	/** How high its bed stands over its foot now (m). */
	public height = 0;
	/** Where the hand holds its lever over: -1 down to 1 up, 0 let go. */
	public lever = 0;
	private _foot = 0;
	private _cover:Cover | undefined;

	/** The rows of the panel it is worked by. */
	public get rows():readonly Control[] {
		return LIFT_ROWS;
	}

	/** The floor it is nearest. */
	public get floor():Floor {
		return FLOOR_NAMES.reduce((best, one) => (Math.abs(FLOORS[one] - this.height) < Math.abs(FLOORS[best] - this.height) ? one : best));
	}

	public override awake():void {
		const terrain = this.gameObject.world?.terrain;
		const { x, z } = this.gameObject.transform.position;
		this._foot = this.gameObject.transform.position.y;
		this._cover = { bounds: { minX: x - SIZE.x / 2, maxX: x + SIZE.x / 2, minZ: z - SIZE.z / 2, maxZ: z + SIZE.z / 2 }, sample: () => this._foot + this.height };
		terrain?.addCover(this._cover);
	}

	public override onDestroy():void {
		if (this._cover) {
			this.gameObject.world?.terrain.removeCover(this._cover);
		}
	}

	/** Its values, as watches read them (`Lift.floor`). */
	public getFields():{ readonly [name:string]:JsonValue } {
		return { call: this.call, lever: this.lever, floor: this.floor };
	}

	/** What its values may be set to; `floor` is only read. */
	public getFieldSpecs():{ readonly [name:string]:ValueSpec } {
		return LIFT_FIELDS;
	}

	/** Its `call` or `lever` set (read as its spec takes it already); its undo sets it back. Its lever let go, it is called to the nearest floor. */
	public setField(name:string, value:JsonValue):Made {
		const [call, lever] = [this.call, this.lever];
		if (name === 'call' && typeof value === 'string' && value in FLOORS) {
			this.call = value as Floor;
		}
		else if (name === 'lever' && typeof value === 'number') {
			this.lever = value;
			this.call = value === 0 ? this.floor : this.call;
		}
		else {
			return { ok: false, reason: `${name} is not the lift's` };
		}
		return { ok: true, undo: () => {
			[this.call, this.lever] = [call, lever];
		} };
	}

	public override update(dt:number):void {
		const to = this.lever > 0 ? FLOORS.top : this.lever < 0 ? FLOORS.bottom : FLOORS[this.call];
		const step = SPEED * (this.lever === 0 ? 1 : Math.abs(this.lever)) * dt;
		this.height += Math.max(-step, Math.min(step, to - this.height));
		this.gameObject.transform.position.y = this._foot + this.height;
	}

	public sense():Sense {
		return {
			kind: 'Lift',
			tags: ['lift'],
			interactable: true,
			movable: false,
			examine: (name) => `${name} is a lift: a cart's bed on ropes, between its floors (${FLOOR_NAMES.join(', ')}).`,
		};
	}
}

/** A cart's parts, posed as one mesh: the lift's bed. */
function createLiftMesh():THREE.Group {
	const group = new THREE.Group();
	for (const part of propParts('cart')) {
		const mesh = new THREE.Mesh(part.geom, part.mat);
		mesh.position.set(part.x, part.y, part.z);
		mesh.rotation.set(part.rx, part.ry, part.rz);
		mesh.castShadow = part.castShadow;
		group.add(mesh);
	}
	return group;
}

/** A lift, named by whoever put it down, sat in as a cart is. */
export const lift:Thing = {
	defs: ['lift'],
	spawn: (world, chunk, ents) => ents.forEach((ent) => {
		const go:GameObject = thingAt(chunk, ent, `lift_${chunk.id}_${ent.localX}_${ent.localZ}`, 'Lift');
		go.transform.yaw = ent.yaw ?? 0;
		go.addComponent(DemoMeshRenderer, { meshID: 'lift' });
		go.addComponent(BoxCollider, { size: { x: SIZE.x, y: 1, z: SIZE.z } });
		go.addComponent(Lift);
		go.addComponent(Furniture, { kind: 'cart', places: 2, width: 0.9, floor: CART_FLOOR });
		world.add(go);
	}),
	meshes: { lift: sharedMesh(createLiftMesh) },
};
