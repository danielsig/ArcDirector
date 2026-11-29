import type { Hand } from '@arc-director/kindling';
import { EmoteKind, EmotePart, type EmoteDef } from 'arc-director';
import type { BodySide } from './wall-spots';

/** A clip of the library (`clips.glb`), or a stretch of it. */
export interface EmoteClip {
	clip:string;
	/** From and to seconds of it. Default: all of it. */
	from?:number;
	to?:number;
	rate?:number;
	/** Seconds to ease into it, and, with no exit, out of it: getting down to the ground takes longer than a gesture. */
	fade?:number;
}

/** How this game shows an emote. */
export interface EmoteLook {
	/** What it plays, one at random each time: over and over for as long as it lasts. */
	clips:readonly EmoteClip[];
	/** Played first and last around one held: sitting down, standing up. */
	enter?:EmoteClip;
	exit?:EmoteClip;
	/** One done `With` another: what it plays until its partner joins. Default: `clips`. */
	waiting?:EmoteClip;
	/** The seconds each word a mind may choose for how long stands for, the first its default. Without it, the clip's own length. */
	durations?:Readonly<Record<string, number>>;
	/** The bones it moves, by a part of their names, each with those below it. Default: its part's ({@link PART_BONES}). */
	only?:readonly string[];
	/** The hands it takes, empty. */
	hands?:readonly Hand[];
	/** One done `At` a place that leans: which side of the body is to the wall. Without it, it is done facing its target. */
	side?:BodySide;
	/** How far its middle is from the wall it leans on, or from the edge of what it is done by (m). */
	gap?:number;
}

type Without<T, K extends string> = T extends unknown ? Omit<T, K> : never;

/** An emote of this game: what it is, and how it looks. To add one, add it to {@link EMOTES}. */
export type EmoteRow = Without<EmoteDef, 'play' | 'invite' | 'args' | 'getSpot'> & EmoteLook;

/** How long a move made over and over lasts. */
const MOVE = { short: 3, long: 10, indefinite: Infinity };
/** How long a pose is kept: until something ends it, where a mind does not say. */
const POSE = { indefinite: Infinity, short: 6, long: 25 };
const BOTH:readonly Hand[] = ['left', 'right'];

/** The bones each part moves. A part not named here moves them all, unless its row says (`only`). */
export const PART_BONES:Readonly<Record<string, readonly string[]>> = {
	[EmotePart.Arms]: ['LeftShoulder', 'RightShoulder'],
	[EmotePart.Head]: ['Neck'],
};

/** Getting down to the ground and up (s), where no clip shows it. */
const GETTING_DOWN = 0.8;

/**
 * Every emote there is. The name is what a mind writes: each costs a few tokens of every think, none may be a tone of
 * `say` (`sob`), and no two may share a word. Told to bow, a 12B model wrote `kneel_working` in 3 thinks of 4 while that
 * was one; as `tinker`, it bowed in 4 of 4.
 */
export const EMOTES:Readonly<Record<string, EmoteRow>> = {
	wave: { kind: EmoteKind.Toward, seen: 'waving', durations: MOVE, seenTo: 'waving to {target}', clips: [{ clip: 'greet_01', to: 3 }], only: ['RightShoulder'] },
	clap: { kind: EmoteKind.Toward, seen: 'clapping', durations: MOVE, seenTo: 'clapping for {target}', clips: [{ clip: 'clap', to: 4 }], hands: BOTH },
	cheer: { kind: EmoteKind.Toward, seen: 'cheering', durations: MOVE, seenTo: 'cheering for {target}', clips: [{ clip: 'cheer', from: 2, to: 5 }] },
	cross_arms: {
		kind: EmoteKind.Toward,
		seen: 'standing with arms crossed',
		durations: POSE,
		seenTo: 'standing with arms crossed before {target}',
		enter: { clip: 'fold_arms', from: 1, to: 3.5 },
		clips: [{ clip: 'fold_arms', from: 3.5, to: 13.5 }],
		exit: { clip: 'fold_arms', from: 14, to: 16.5 },
		hands: BOTH,
	},
	bow: { kind: EmoteKind.Toward, seen: 'bowing', part: EmotePart.Body, seenTo: 'bowing to {target}', clips: [{ clip: 'bow', from: 1.3, to: 4.6 }] },
	sit_down: { seen: 'sitting on the ground', part: EmotePart.Body, durations: POSE, kind: EmoteKind.At, seenTo: 'sitting on the ground by {target}', clips: [{ clip: 'sit_ground_idle', fade: GETTING_DOWN }] },
	weep: { seen: 'sitting on the ground crying', part: EmotePart.Body, durations: POSE, kind: EmoteKind.At, seenTo: 'sitting on the ground crying by {target}', clips: [{ clip: 'sit_ground_crying', fade: GETTING_DOWN }], hands: BOTH },
	meditate: { seen: 'meditating cross-legged', part: EmotePart.Body, durations: POSE, kind: EmoteKind.At, seenTo: 'meditating cross-legged by {target}', clips: [{ clip: 'meditate', fade: GETTING_DOWN }], hands: BOTH },
	kneel: { kind: EmoteKind.Toward, seen: 'kneeling', part: EmotePart.Body, durations: POSE, seenTo: 'kneeling before {target}', enter: { clip: 'kneel' }, clips: [{ clip: 'kneel', from: 2.9, to: 2.9, fade: GETTING_DOWN }] },
	catch_breath: { kind: EmoteKind.Toward, seen: 'kneeling, worn out', part: EmotePart.Body, durations: POSE, seenTo: 'kneeling before {target}, worn out', clips: [{ clip: 'kneeling_tired', fade: GETTING_DOWN }] },
	tinker: {
		seen: 'kneeling at work',
		part: EmotePart.Body,
		durations: POSE,
		kind: EmoteKind.At,
		seenTo: 'kneeling at work on {target}',
		enter: { clip: 'fixing_kneeling', to: 1.6 },
		clips: [{ clip: 'fixing_kneeling', from: 1.6, to: 4.8 }],
		exit: { clip: 'fixing_kneeling', from: 4.8 },
		hands: BOTH,
	},
	pray: { kind: EmoteKind.Toward, seen: 'praying on their knees', part: EmotePart.Body, durations: POSE, seenTo: 'praying on their knees before {target}', clips: [{ clip: 'pray', fade: GETTING_DOWN }], hands: BOTH },
	crouch: { seen: 'crouching', part: EmotePart.Body, durations: POSE, kind: EmoteKind.At, seenTo: 'crouching by {target}', clips: [{ clip: 'crouch_idle', fade: GETTING_DOWN }] },
	jump: { seen: 'jumping', part: EmotePart.Body, clips: [{ clip: 'jump' }] },
	dance: { kind: EmoteKind.Toward, seen: 'dancing', part: EmotePart.Body, durations: POSE, seenTo: 'dancing for {target}', clips: [{ clip: 'dance_01' }, { clip: 'dance_03' }, { clip: 'dance_04' }] },
};
