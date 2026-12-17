import type { RendererLook } from '@arc-director/kindling';
import * as THREE from 'three';

/** How a scene looks at one hour of its day, and how dark it is then, 0 in daylight to 1 at night: lamps burn from half. */
export interface DayLook {
	hour:number;
	look:RendererLook;
	darkness:number;
}

/**
 * A scene's day: how it looks through the hours (`looks`, by hour, the day going round from the last back to the
 * first), the hour its clock starts at, how many seconds of play an hour lasts, and the `far` land and mountains round
 * its horizon as colored at the start (a backdrop's: `RendererLook.sky.land` and `mountains`), which the hour's light
 * tints ({@link farTint}).
 */
export interface DayCycle {
	looks:readonly DayLook[];
	startHour:number;
	hourSeconds:number;
	far?:{ land:{ color:number; top:number }; mountains:{ color:number; top:number } };
}

/** The hour of the day `seconds` of play into a scene, 0 up to 24. */
export function hourAt(cycle:DayCycle, seconds:number):number {
	return (((cycle.startHour + seconds / cycle.hourSeconds) % 24) + 24) % 24;
}

/** The two looks `hour` falls between, and how far it is from the first to the second, 0 to 1. */
function between(cycle:DayCycle, hour:number):{ from:DayLook; to:DayLook; t:number } {
	const looks = cycle.looks;
	const next = looks.findIndex((one) => one.hour > hour);
	const to = looks[next < 0 ? 0 : next]!;
	const from = looks[next < 0 ? looks.length - 1 : (next + looks.length - 1) % looks.length]!;
	const span = (to.hour - from.hour + 24) % 24 || 24;
	return { from, to, t: ((hour - from.hour + 24) % 24) / span };
}

const a = new THREE.Color();
const b = new THREE.Color();

/** `from` to `to` at `t`, as colors. */
function mixColor(from:number, to:number, t:number):number {
	return a.setHex(from).lerp(b.setHex(to), t).getHex();
}

const mix = (from:number, to:number, t:number):number => from + (to - from) * t;

/** How dark it is at `hour`. */
export function darknessAt(cycle:DayCycle, hour:number):number {
	const { from, to, t } = between(cycle, hour);
	return mix(from.darkness, to.darkness, t);
}

/** How the scene looks at `hour`, its sun (or moon) where it stands at `sunHour`. */
export function lookAt(cycle:DayCycle, hour:number, sunHour = hour):RendererLook {
	const { from: { look: p }, to: { look: q }, t } = between(cycle, hour);
	const sun = p.sun && q.sun ? { color: mixColor(p.sun.color, q.sun.color, t), intensity: mix(p.sun.intensity, q.sun.intensity, t), from: sunFrom(cycle, sunHour) } : undefined;
	return {
		background: mixColor(p.background, q.background, t),
		fogNear: mix(p.fogNear, q.fogNear, t),
		fogFar: mix(p.fogFar, q.fogFar, t),
		exposure: mix(p.exposure, q.exposure, t),
		hemiSky: mixColor(p.hemiSky, q.hemiSky, t),
		hemiGround: mixColor(p.hemiGround, q.hemiGround, t),
		hemiIntensity: mix(p.hemiIntensity, q.hemiIntensity, t),
		fillColor: mixColor(p.fillColor, q.fillColor, t),
		fillIntensity: mix(p.fillIntensity, q.fillIntensity, t),
		...p.sky && q.sky ? { sky: { zenith: mixColor(p.sky.zenith, q.sky.zenith, t), horizon: mixColor(p.sky.horizon, q.sky.horizon, t) } } : {},
		...sun ? { sun } : {},
		...p.ink !== undefined && q.ink !== undefined ? { ink: mixColor(p.ink, q.ink, t) } : {},
	};
}

/** The way from the ground to the sun (or the moon) at `hour`, turned from the way at each look round it. */
function sunFrom(cycle:DayCycle, hour:number):{ x:number; y:number; z:number } | undefined {
	const { from: { look: p }, to: { look: q }, t } = between(cycle, hour);
	if (!p.sun?.from || !q.sun?.from) {
		return p.sun?.from ?? q.sun?.from;
	}
	const way = new THREE.Vector3(p.sun.from.x, p.sun.from.y, p.sun.from.z).normalize()
		.lerp(new THREE.Vector3(q.sun.from.x, q.sun.from.y, q.sun.from.z).normalize(), t)
		.normalize();
	return { x: way.x, y: way.y, z: way.z };
}

const lit = new THREE.Color();
const baseLit = new THREE.Color();
const sunLit = new THREE.Color();

/** How bright a linear color looks. */
const luminance = (c:THREE.Color):number => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;

/** All the light `look` sheds on the land, the sky's and the sun's together, into `out`. */
function landLight(look:RendererLook, out:THREE.Color):THREE.Color {
	out.setHex(look.hemiSky).multiplyScalar(look.hemiIntensity);
	return look.sun ? out.add(sunLit.setHex(look.sun.color).multiplyScalar(look.sun.intensity)) : out;
}

/**
 * The tint far scenery colored for the `base` look takes in `look` (a backdrop of mountains): as much dimmer as the light
 * on the land is then than in `base`, and turned from the base light's color to its own. White at the base, dim and blue
 * under the moon.
 */
export function farTint(look:RendererLook, base:RendererLook):number {
	landLight(look, lit);
	landLight(base, baseLit);
	const brightness = Math.min(1, luminance(lit) / luminance(baseLit));
	lit.setRGB(lit.r / baseLit.r, lit.g / baseLit.g, lit.b / baseLit.b);
	return lit.multiplyScalar(brightness / Math.max(lit.r, lit.g, lit.b)).getHex();
}

/** `look` at its hour of `cycle`, its haze over the cycle's far land and mountains as the hour's light tints them. */
export function withFar(cycle:DayCycle, look:RendererLook):RendererLook {
	if (!cycle.far || !look.sky) {
		return look;
	}
	const tint = new THREE.Color(farTint(look, lookAt(cycle, cycle.startHour)));
	const tinted = ({ color, top }:{ color:number; top:number }):{ color:number; top:number } => ({ color: new THREE.Color(color).multiply(tint).getHex(), top });
	return { ...look, sky: { ...look.sky, land: tinted(cycle.far.land), mountains: tinted(cycle.far.mountains) } };
}
