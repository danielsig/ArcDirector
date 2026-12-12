import type { Dial } from 'arc-director';
import type { DemoWorld } from '../engine/demo-world';

/** What the sky is doing. A game adds its own words. */
export const Weather = {
	Clear: 'clear',
	Snow: 'snow',
} as const;
export type Weather = (typeof Weather)[keyof typeof Weather] | (string & {});

/** How each weather reads to a mind; clear says nothing. */
const SEEN:{ readonly [weather:string]:string } = {
	[Weather.Snow]: 'It is snowing: flakes fall all around.',
};

/** The `weather` dial: what the sky over `world` is doing, `snow` drawn falling wherever the camera looks. */
export function weatherDial(world:DemoWorld):Dial<unknown> {
	return {
		options: Object.values(Weather),
		help: 'what the sky is doing: snow makes it snow everywhere',
		get: () => world.weather,
		set: (value) => {
			const before = world.weather;
			world.weather = String(value) as Weather;
			return { ok: true, undo: () => {
				world.weather = before;
			} };
		},
	};
}

/** The weather as a mind senses it, the same for all; none while it is clear. */
export function weatherSense(world:DemoWorld):()=>string | undefined {
	return () => SEEN[world.weather];
}
