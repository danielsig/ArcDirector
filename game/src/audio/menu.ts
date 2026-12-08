import { Audio, type SfxHandle, type SfxLayer, type SfxPatch } from '@arc-director/kindling';
import { prefs } from '../prefs';
import { preloadArt } from '../render/preload-art';
import MENU_TRACK from './herosPath.mp3';

const MENU_VOL = 0.4;
const FADE_SEC = 5;
/** How far into a swell layer Kindling's envelope lets it peak, at most: its attack is capped at this share of its length. */
const PEAK_SHARE = 0.45;

export type MenuAudioHandle = {
	stop:()=>void;
	setMuted:(muted:boolean)=>void;
	kick:()=>void;
	/** Plays `timbre` ({@link revealSound}) for a still covering the screen `covers` seconds from now and coming to rest at `ends`; cuts off one still playing. */
	reveal:(timbre:RevealTimbre, covers:number, ends:number)=>void;
	/** Fades out a reveal still playing: the card was left before it finished. */
	cancelReveal:()=>void;
	audio:Audio;
};

/** One layer of a {@link RevealTimbre}: what it sounds like; the menu times it to the still. */
export type RevealLayer = Omit<SfxLayer, 'when' | 'dur' | 'attack' | 'release'>;

/** What a scene's still sounds like as it spreads from its card on the main menu: high, airy textures, no notes, so it sits under any music. */
export interface RevealTimbre {
	/** Layers swelling faster and faster with the spreading still, peaking as it covers the screen. */
	swell:readonly RevealLayer[];
	/** Layers blooming out as it covers the screen and fading as it comes to rest. */
	bloom:readonly RevealLayer[];
}

/** A shimmer of air rising, then a spray of bright sparkles: a scene's when it names none. */
export const MENU_REVEAL:RevealTimbre = {
	swell: [
		{ kind: 'noise', cutoff: 3000, cutoffTo: 8000, filter: 'bandpass', q: 1.4, gain: 0.45 },
	],
	bloom: [
		{ kind: 'noise', cutoff: 8000, cutoffTo: 5000, filter: 'highpass', gain: 0.35 },
		{ kind: 'crackle', rate: 120, cutoff: 8000, q: 2, gain: 0.25 },
	],
};

/**
 * `timbre` timed to a still spreading from its card: its swell peaking as the still covers the screen (`covers` seconds in), its
 * bloom from then until the still comes to rest (`ends`), ringing on in a bright hall.
 */
export function revealSound(timbre:RevealTimbre, covers:number, ends:number):SfxPatch {
	const tail = Math.max(0.4, ends - covers + 0.4);
	return {
		gain: 0.5,
		vary: 0.08,
		filters: [{ kind: 'reverb', mix: 0.45, decay: 0.5, size: 0.9, tone: 7000 }],
		layers: [
			// Kindling's envelope peaks at most `PEAK_SHARE` into a layer, and dies away fast after.
			...timbre.swell.map((layer) => ({ ...layer, dur: covers / PEAK_SHARE, attack: covers })),
			...timbre.bloom.map((layer) => ({ ...layer, when: covers, dur: tail, attack: 0.02 })),
		],
	};
}

function waitFrame():Promise<void> {
	return new Promise((resolve) => {
		requestAnimationFrame(() => resolve());
	});
}

/** Scene-picker title theme. Own mixer; ignores the in-game music slider. */
export function startMenuAudio(target:HTMLElement):MenuAudioHandle {
	const audio = new Audio();
	audio.musicVolume = 0;
	audio.muted = prefs().musicMuted;
	let begun = false;
	let dead = false;
	let arming:Promise<void> | null = null;
	let fadeStart = 0;
	const fadeTick = ():void => {
		if (!begun || audio.muted || fadeStart <= 0) {
			return;
		}
		const u = Math.min(1, (performance.now() - fadeStart) / 1000 / FADE_SEC);
		const eased = 1 - (1 - u) * (1 - u);
		audio.musicVolume = MENU_VOL * eased;
		if (u >= 1) {
			fadeStart = 0;
		}
	};
	const kick = ():void => {
		if (dead) {
			return;
		}
		// Every gesture resumes: a context made before the first gesture stays suspended, and the arming below
		// waits on its resume until one of these does.
		void audio.resume();
		if (begun || arming) {
			return;
		}
		arming = (async () => {
			try {
				await preloadArt().catch(() => undefined);
				if (dead) {
					return;
				}
				await audio.resume();
				if (dead) {
					return;
				}
				await waitFrame();
				await waitFrame();
				if (dead || begun || audio.muted) {
					return;
				}
				audio.musicVolume = 0;
				await audio.playMusic({ recording: MENU_TRACK, id: 'heros_path', title: "Hero's Path", start: 7.25, end: 178 });
				if (dead) {
					return;
				}
				if (audio.muted) {
					audio.stopMusic();
					return;
				}
				begun = true;
				fadeStart = performance.now();
			}
			finally {
				if (!begun) {
					arming = null;
				}
			}
		})();
	};
	const opts = { passive: true } as const;
	target.addEventListener('pointerdown', kick, opts);
	target.addEventListener('keydown', kick, opts);
	target.addEventListener('touchstart', kick, opts);
	let raf = 0;
	const tick = ():void => {
		fadeTick();
		raf = requestAnimationFrame(tick);
	};
	raf = requestAnimationFrame(tick);
	if (!audio.muted) {
		kick();
	}
	let revealing:SfxHandle | undefined;
	const cancelReveal = ():void => {
		revealing?.stop(0.2);
		revealing = undefined;
	};
	return {
		reveal: (timbre:RevealTimbre, covers:number, ends:number):void => {
			cancelReveal();
			// Before the page's first gesture it would only be held, to play late on some click.
			const { muted, sfx } = prefs();
			if (audio.isRunning && !muted) {
				audio.sfxVolume = sfx;
				revealing = audio.playSfx(revealSound(timbre, covers, ends));
			}
		},
		cancelReveal,
		stop: ():void => {
			dead = true;
			cancelAnimationFrame(raf);
			target.removeEventListener('pointerdown', kick);
			target.removeEventListener('keydown', kick);
			target.removeEventListener('touchstart', kick);
			audio.dispose();
		},
		setMuted: (muted:boolean):void => {
			audio.muted = muted;
			if (!muted) {
				if (begun) {
					audio.musicVolume = MENU_VOL;
					fadeStart = 0;
				}
				void kick();
			}
		},
		kick,
		audio,
	};
}

