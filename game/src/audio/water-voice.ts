/** Tiles of still water that sound half as loud as the open sea: a lake about 70 tiles across. */
const SIZE_HALF = 5000;
/** The current (the length of a tile's `flow`) that is half way to the loudest rush. */
const FLOW_HALF = 0.5;

/** How loud each voice of a stretch of water is, 0 to 1 of its patch. */
export interface WaterVoice {
	/** Soft drops and laps with no noise in them: small still water. */
	ripple:number;
	/** The steady rush of flowing water. */
	rush:number;
	/** Waves breaking and washing back: wide still water. */
	waves:number;
}

/**
 * How water `size` tiles large (`Infinity` where it runs on past the map's edge) sounds where its current is `flow`
 * (0 for still water). Its loudness grows smoothly with size and with flow, and its character goes from soft ripples on
 * small still water to rushing noise on fast or wide water; nothing in it jumps.
 *
 * | water                         | size     | flow | ripple | rush  | waves |
 * | ----------------------------- | -------- | ---- | ------ | ----- | ----- |
 * | a puddle inside the map (1×1) | 1        | 0    | 0      | 0     | 0     |
 * | a pond (20×20)                | 400      | 0    | 0.073  | 0     | 0.000 |
 * | a lake (50×50)                | 2500     | 0    | 0.296  | 0     | 0.037 |
 * | a brook inside the map (1×30) | 30       | 1    | 0.223  | 0.396 | 0.050 |
 * | a river out past the edge     | Infinity | 1    | 0      | 0.889 | 0.111 |
 * | the sea                       | Infinity | 0    | 0      | 0     | 1     |
 */
export function waterVoice(size:number, flow:number):WaterVoice {
	// How wide and how fast, each 0 to 1: one tile and still water are 0, the open sea and a torrent near 1.
	const wide = 1 - SIZE_HALF / (Math.max(1, size) - 1 + SIZE_HALF);
	const fast = flow / (flow + FLOW_HALF);
	const loud = 1 - (1 - wide) * (1 - fast);
	// Wide water breaks into waves only once it is very wide; any current rushes.
	const noisy = 1 - (1 - wide * wide) * (1 - fast);
	const breaking = (1 - fast) ** 2;
	return {
		ripple: loud * (1 - noisy),
		rush: loud * noisy * (1 - breaking),
		waves: loud * noisy * breaking,
	};
}
