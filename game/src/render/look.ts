import type { RendererLook } from '@arc-director/kindling';
import { mountainsHaze } from '../kit/land/mountains';
import { lookAt, type DayCycle } from './day-cycle';
import { CLEAR_COLOR } from './palette';

/** Sunlit woods and a river: the glen, and the 5v5 temple in the wood. */
export const GLEN_LOOK:RendererLook = {
	background: 0x87b5d9,
	fogNear: 22,
	fogFar: 56,
	exposure: 1.45,
	hemiSky: 0xd7ebff,
	hemiGround: 0x3d6b38,
	hemiIntensity: 1.35,
	fillColor: 0x8fb892,
	fillIntensity: 0.48,
	sun: { color: 0xfff6d8, intensity: 2.65 },
	ink: 0x2b1d12,
};


/** Warm afternoon over the marketplace's square. */
export const MARKETPLACE_LOOK:RendererLook = {
	background: 0x8eb8d4,
	fogNear: 48,
	fogFar: 110,
	exposure: 1.42,
	hemiSky: 0xffe8c4,
	hemiGround: 0x6b5a3a,
	hemiIntensity: 5,
	fillColor: 0xc4a878,
	fillIntensity: 0.4,
	sun: { color: 0xffe2b0, intensity: 2.45 },
	ink: 0x1A1008,
};

/** Torchlit dark under the hills. */
export const DUNGEON_LOOK:RendererLook = {
	background: CLEAR_COLOR,
	fogNear: 18,
	fogFar: 42,
	exposure: 1.15,
	hemiSky: 0x6a7d98,
	hemiGround: 0x1a1410,
	hemiIntensity: 0.24,
	fillColor: 0x243044,
	fillIntensity: 0.12,
	ink: 0x0b0a0e,
};

/**
 * Sunset over the river town: gold light, violet shade and a sky to the horizon. Its haze is whole short of the
 * backdrop's nearer hills at the town camera's `far`, so what the camera stops drawing there has faded out before it
 * goes.
 */
const TOWN_SUNSET:RendererLook = {
	background: 0xf2b877,
	fogNear: 14,
	fogFar: 34,
	exposure: 1.35,
	hemiSky: 0xffd9a8,
	hemiGround: 0x4a4a32,
	hemiIntensity: 2.2,
	fillColor: 0x8a6fa8,
	fillIntensity: 0.35,
	sky: { zenith: 0x6f8fc0, horizon: 0xf2b877 },
	sun: { color: 0xffb36b, intensity: 2.9 },
	ink: 0x2a170c,
};

/** Clear morning light over the town. Each look of the town's day hazes to its sky's horizon, so the fog meets the sky. */
const TOWN_MORNING:RendererLook = {
	background: 0xd2e4f0,
	fogNear: 16,
	fogFar: 38,
	exposure: 1.3,
	hemiSky: 0xfff2dc,
	hemiGround: 0x4a5a3a,
	hemiIntensity: 2,
	fillColor: 0x9fb0c8,
	fillIntensity: 0.35,
	sky: { zenith: 0x5f8fd0, horizon: 0xd2e4f0 },
	sun: { color: 0xfff0d0, intensity: 2.8 },
	ink: 0x2a1d12,
};

/** Noon over the town. */
const TOWN_NOON:RendererLook = {
	...TOWN_MORNING,
	background: 0xcde3f2,
	hemiSky: 0xffffff,
	hemiIntensity: 2.1,
	sky: { zenith: 0x4f86d0, horizon: 0xcde3f2 },
	sun: { color: 0xfff8e8, intensity: 3 },
};

/** Late afternoon: the light goes gold as the sun comes down. */
const TOWN_AFTERNOON:RendererLook = {
	...TOWN_MORNING,
	background: 0xf0d0a0,
	hemiSky: 0xffe6c0,
	hemiIntensity: 2.1,
	sky: { zenith: 0x6a90c8, horizon: 0xf0d0a0 },
	sun: { color: 0xffd090, intensity: 2.9 },
};

/** Dusk: the sun going down, the sky going violet over a red west. */
const TOWN_DUSK:RendererLook = {
	background: 0xc07a6a,
	fogNear: 12,
	fogFar: 32,
	exposure: 1.25,
	hemiSky: 0x8a7aa8,
	hemiGround: 0x2a2a30,
	hemiIntensity: 1.1,
	fillColor: 0x5a5a8a,
	fillIntensity: 0.3,
	sky: { zenith: 0x2a3560, horizon: 0xc07a6a },
	sun: { color: 0xff8a5a, intensity: 0.8 },
	ink: 0x1a1018,
};

/**
 * A full moon over the town: cold blue light and a dark sky, the haze drawn in, so the street lamps'
 * warm pools stand out and the outskirts sink into the dark.
 */
const TOWN_NIGHT:RendererLook = {
	background: 0x1a2a4a,
	fogNear: 10,
	fogFar: 30,
	exposure: 1.2,
	hemiSky: 0x3a4f80,
	hemiGround: 0x0c1018,
	hemiIntensity: 0.9,
	fillColor: 0x2a3a66,
	fillIntensity: 0.35,
	sky: { zenith: 0x050a1a, horizon: 0x1a2a4a },
	sun: { color: 0x9fb8ff, intensity: 0.9 },
	ink: 0x05070d,
};

/** Dawn: pink in the east, the sun just up. */
const TOWN_DAWN:RendererLook = {
	...TOWN_DUSK,
	background: 0xf0b090,
	hemiSky: 0xffd0b0,
	hemiGround: 0x3a3a30,
	hemiIntensity: 1.6,
	fillColor: 0x8a7fb0,
	sky: { zenith: 0x7a8fc0, horizon: 0xf0b090 },
	sun: { color: 0xffb080, intensity: 2 },
};

/**
 * The town's day: from sunset (`TOWN_LOOK`, where it starts) through a moonlit night and back, an hour every 40 s. Its
 * sun goes as in early summer at the 40th parallel, highest at 13:00, so it sets in the west-north-west a little before 20:00,
 * and the full moon stands highest at 01:00, a third of the way up the southern sky.
 */
export const TOWN_DAY:DayCycle = {
	looks: [
		{ hour: 5, look: TOWN_NIGHT, darkness: 1 },
		{ hour: 6.5, look: TOWN_DAWN, darkness: 0.4 },
		{ hour: 9, look: TOWN_MORNING, darkness: 0 },
		{ hour: 13, look: TOWN_NOON, darkness: 0 },
		{ hour: 17, look: TOWN_AFTERNOON, darkness: 0 },
		{ hour: 18.5, look: TOWN_SUNSET, darkness: 0.3 },
		{ hour: 19.5, look: TOWN_DUSK, darkness: 0.75 },
		{ hour: 21, look: TOWN_NIGHT, darkness: 1 },
	],
	sunPath: { latitude: 40, declination: 15, noon: 13 },
	startHour: 18.5,
	hourSeconds: 40,
	far: mountainsHaze(),
};

/**
 * The workshop's day: the town's, its haze three times as far out (the workshop's camera zooms out twice as far as
 * most, over what is built) and no far land round it, from noon.
 */
export const WORKSHOP_DAY:DayCycle = {
	looks: TOWN_DAY.looks.map((at) => ({ ...at, look: { ...at.look, fogNear: at.look.fogNear * 3, fogFar: at.look.fogFar * 3 } })),
	sunPath: TOWN_DAY.sunPath,
	startHour: 12,
	hourSeconds: TOWN_DAY.hourSeconds,
};

/** The town at the hour its day starts: sunset, the sun low in the west-north-west. */
export const TOWN_LOOK:RendererLook = lookAt(TOWN_DAY, TOWN_DAY.startHour);

/** The workshop at the hour its day starts. */
export const WORKSHOP_LOOK:RendererLook = lookAt(WORKSHOP_DAY, WORKSHOP_DAY.startHour);
