import type { AudioSource, SfxPatch } from '@arc-director/kindling';
import { clamp, getOrAdd } from 'arc-director/utils';

/** Flames this many meters across (a hearth's) sound as written below; others scale from them. */
const FULL_SIZE = 1.2;

/** The flames flaring up for a breath: a soft low swell, their filter opening as it rises. */
const FLARE:SfxPatch = {
	vary: 0.3,
	layers: [{ kind: 'noise', dur: 1.8, cutoff: 420, cutoffTo: 650, q: 0.5, attack: 0.7, release: 1, gain: 0.4 }],
};

/** One snap of wood: a bright crack, a short knock of its body and a ringing of the split. */
const SNAP_LAYERS:SfxPatch['layers'] = [
	{ kind: 'noise', dur: 0.006, cutoff: 4500, filter: 'highpass', gain: 0.8 },
	{ kind: 'noise', dur: 0.03, cutoff: 1900, filter: 'bandpass', q: 3, gain: 1.2 },
	{ kind: 'noise', dur: 0.08, cutoff: 900, filter: 'bandpass', q: 7, gain: 0.6 },
];

/** A pop of wood splitting in the heat. */
const SNAP:SfxPatch = { vary: 0.45, gain: 1.4, layers: SNAP_LAYERS };

/** A double pop: the split giving way twice. */
const DOUBLE_SNAP:SfxPatch = {
	vary: 0.45,
	gain: 1.2,
	layers: [...SNAP_LAYERS, ...SNAP_LAYERS.map((layer) => ({ ...layer, when: 0.05, gain: (layer.gain ?? 1) * 0.7 }))],
};

/** Steam whistling out of the wood as its sap boils: a high, airy hiss rising and fading, `dur` seconds long. */
function steam(dur:number):SfxPatch {
	return {
		vary: 0.5,
		layers: [
			{ kind: 'noise', dur, cutoff: 5200, cutoffTo: 7600, filter: 'bandpass', q: 5, attack: dur * 0.3, release: dur * 0.6, gain: 0.5 },
			{ kind: 'noise', dur, cutoff: 7000, filter: 'highpass', q: 0.7, attack: dur * 0.3, release: dur * 0.6, gain: 0.12 },
		],
	};
}

const HISS = steam(0.45);
const LONG_HISS = steam(1.3);

/**
 * A wood fire `share` the size of a hearth's: the low, breathing roar of its flames, a bed of fine crackle, and now and
 * then a flare, a pop or two of wood splitting and a whistle of steam. A small fire crackles and pops less, and
 * hisses far less.
 */
function fire(share:number):SfxPatch {
	return {
		gain: 0.16,
		layers: [
			// The roar rolls and fades as the flames breathe: a steady bed of noise sounds like running water.
			{ kind: 'rumble', dur: 1, rate: 3, cutoff: 300, q: 0.6, gain: 0.3 },
			{ kind: 'crackle', dur: 1, rate: Math.round(6 + 34 * share), cutoff: 3800, q: 0.6, gain: 0.45 + 0.6 * share },
		],
		sporadic: [
			{ patch: FLARE, every: 6 },
			{ patch: SNAP, every: 2.6 / share },
			{ patch: DOUBLE_SNAP, every: 9 / share },
			{ patch: HISS, every: 16 / share ** 2 },
			{ patch: LONG_HISS, every: 40 / share ** 2 },
		],
	};
}

/** Fire sounds by size, so fires of one size share their patch. */
const FIRES = new Map<number, SfxPatch>();

/** Sets `source` looping a wood fire with flames `size` m across: the bigger, the louder and the farther heard. */
export function playFireSound(source:AudioSource, size:number):void {
	const share = clamp(Math.round(size / FULL_SIZE * 20) / 20, 0.2, 1.3);
	source.hear = 3.5 + 5.5 * share;
	source.gain = share ** 0.7;
	source.loop = getOrAdd(FIRES, share, () => fire(share));
}
