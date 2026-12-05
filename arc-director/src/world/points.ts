import type { Axes } from './axes.js';
import { stepToward } from './formation.js';
import { poseOf } from './lookup.js';
import { areaShape } from './placement.js';
import { add } from './vec.js';
import type { HostWorld, Pose, Shape, Vec } from './world-types.js';

/** A place on the ground with a name, where no thing need stand: a spot, a landmark, a zone, or a point. */
export class Ground {
	public readonly pose:Pose;
	public readonly shapes:readonly Shape[];

	constructor(pose:Pose, shapes:readonly Shape[]) {
		this.pose = pose;
		this.shapes = shapes;
	}
}

/** Ground `width` by `depth` round `point`: a rectangle along the ground's `axes`, or with none a disc as wide as its narrower side. */
export function areaGround(point:Vec, width:number, depth:number, axes:Axes | undefined):Ground {
	return new Ground({ point }, axes ? areaShape(axes, width, depth) : [{ type: 'sphere', radius: Math.min(width, depth) / 2 }]);
}

/** A point's name: what it is off, then its paces each way (`Player.north3_east2`). */
const POINT = /^([^().]+)\.((?:[a-z]+\d+(?:\.\d+)?_?)+)$/;
/** One way of them. */
const PACES = /([a-z]+)(\d+(?:\.\d+)?)/g;

/** Whether `text` names a point, not a watch expression, whose dots it shares. */
export function isPoint(text:string):boolean {
	return POINT.test(text);
}

/** `name` with what its point is off renamed by `rename`; a plain name renamed itself. */
export function renameBase(name:string, rename:(base:string)=>string):string {
	const [, base, way] = name.match(POINT) ?? [];
	return base === undefined ? rename(name) : `${rename(base)}.${way}`;
}

/** Places of the ground by name, beside the things of a world: the spots of a `SpotNet`, a land plan's landmarks and zones. */
export interface GroundNames {
	/** Where the place called `name` lies and the ground it takes; none for any other word. */
	find(name:string):Ground | undefined;
}

/**
 * `world` with the ground findable in it as a thing is: each place of `names`, and the points named by their paces from anything
 * there (`Player.north3_east2` is 3 paces north and 2 east of the Player, `Spot7.northeast5` 5 northeast of the spot). Small models
 * draw shapes of their own by these (a ring, a slant, a triangle), where they could not with the parts of a spot laid out to them.
 */
export function withGround(world:HostWorld<unknown>, ...names:readonly (GroundNames | undefined)[]):HostWorld<unknown> {
	const geometry = world.geometry;
	if (!geometry) {
		return world;
	}
	const grounded:HostWorld<unknown> = Object.assign(Object.create(world) as HostWorld<unknown>, {
		find: (id:string):unknown => world.find(id) ?? names.reduce<Ground | undefined>((found, place) => found ?? place?.find(id), undefined) ?? pointAt(grounded, id),
		geometry: Object.assign(Object.create(geometry) as typeof geometry, {
			getPose: (entity:unknown, character?:unknown) => (entity instanceof Ground ? entity.pose : geometry.getPose(entity, character)),
			getShapes: (entity:unknown) => (entity instanceof Ground ? entity.shapes : geometry.getShapes?.(entity)),
		}),
	});
	return grounded;
}

/** The point `name` is, off a thing or place of `world`; none for any other word, a side that is none, or off nothing there. */
function pointAt(world:HostWorld<unknown>, name:string):Ground | undefined {
	const [, base, way] = name.match(POINT) ?? [];
	const from = base === undefined ? undefined : poseOf(world, base);
	let point = from?.point;
	for (const [, side, paces] of way?.matchAll(PACES) ?? []) {
		const step = point && stepToward(world, side, undefined, from);
		point = step && add(point!, step, Number(paces));
	}
	return point && new Ground({ point }, [{ type: 'sphere', radius: 0 }]);
}
