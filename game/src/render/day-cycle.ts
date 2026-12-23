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
 * first; their colors, light and haze, while the way the light comes from is the sun's or the moon's on `sunPath`), the
 * hour its clock starts at, how many seconds of play an hour lasts, and the `far` land and mountains round its horizon
 * as colored at the start (a backdrop's: `RendererLook.sky.land` and `mountains`), which the hour's light tints
 * ({@link farTint}).
 */
export interface DayCycle {
	looks:readonly DayLook[];
	sunPath:SunPath;
	startHour:number;
	hourSeconds:number;
	far?:{ land:{ color:number; top:number }; mountains:{ color:number; top:number } };
}

/**
 * The sun's way across the sky, in degrees and hours: how far north of the equator the scene lies (`latitude`), how far
 * north of it the sun stands in the season (`declination`: 23 at midsummer, 0 at the equinoxes, -23 at midwinter), and
 * the hour it stands highest, due south (`noon`). The full moon goes the opposite way: up in the east as the sun sets,
 * highest at midnight past `noon`, down in the west as it rises.
 */
export interface SunPath {
	latitude:number;
	declination:number;
	noon:number;
}

/** A way from the ground, its length 1. */
interface Way {
	x:number;
	y:number;
	z:number;
}

/**
 * How high the sun or the moon lights the land from at the least, as the sine of its height over the horizon (4 degrees),
 * so a light setting never shines up from under the ground.
 */
const LOWEST_LIGHT = Math.sin(THREE.MathUtils.degToRad(4));

/** The hour of the day `seconds` of play after it was `from` (the cycle's start), 0 up to 24. */
export function hourAt(cycle:DayCycle, seconds:number, from = cycle.startHour):number {
	return (((from + seconds / cycle.hourSeconds) % 24) + 24) % 24;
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

/** How the scene looks at `hour`, lit from where the sun or the moon stands then ({@link lightFrom}). */
export function lookAt(cycle:DayCycle, hour:number):RendererLook {
	const { from: { look: p }, to: { look: q }, t } = between(cycle, hour);
	const sun = p.sun && q.sun ? { color: mixColor(p.sun.color, q.sun.color, t), intensity: mix(p.sun.intensity, q.sun.intensity, t), from: lightFrom(cycle.sunPath, hour) } : undefined;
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

/**
 * The way from the ground toward the sun at `hour` on `path`: turned round the pole by the hour, a whole turn a day,
 * from due south at its noon; under the ground at night.
 */
export function sunAt(path:SunPath, hour:number):Way {
	const turn = ((hour - path.noon) / 24) * 2 * Math.PI;
	const latitude = THREE.MathUtils.degToRad(path.latitude);
	const declination = THREE.MathUtils.degToRad(path.declination);
	// The sun's way in the sky's own frame (east, north and up), its north turned to -Z.
	const level = Math.cos(declination) * Math.cos(turn);
	return {
		x: -Math.cos(declination) * Math.sin(turn),
		y: Math.sin(declination) * Math.sin(latitude) + level * Math.cos(latitude),
		z: level * Math.sin(latitude) - Math.sin(declination) * Math.cos(latitude),
	};
}

/** Whether the full moon is up at `hour` on `path`: while the sun, opposite it, is down. */
export function isMoonUp(path:SunPath, hour:number):boolean {
	return sunAt(path, hour).y < 0;
}

/** The way the light comes from at `hour`: the sun while it is up, else the full moon opposite it, never lower than {@link LOWEST_LIGHT}. */
export function lightFrom(path:SunPath, hour:number):Way {
	const sun = sunAt(path, hour);
	const way = new THREE.Vector3(sun.x, sun.y, sun.z).multiplyScalar(sun.y < 0 ? -1 : 1);
	if (way.y < LOWEST_LIGHT) {
		way.setY(0).setLength(Math.sqrt(1 - LOWEST_LIGHT ** 2)).setY(LOWEST_LIGHT);
	}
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
