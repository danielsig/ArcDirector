import assert from 'node:assert/strict';
import { describe, it, beforeEach } from 'node:test';
import { ArcFormat } from 'arc-director';
import {
	coercePrefsPatch,
	MUSIC_SLIDER,
	nudgeLoad,
	prefs,
	prefsDetached,
	reloadPrefs,
	setMusicMuted,
	setMusicVolume,
	setPrefs,
	SFX_SLIDER,
	sliderAt,
	sliderVolume,
	watchPrefs,
} from './prefs';

const store = new Map<string, string>();

const memory = {
	getItem(key:string):string | null {
		return store.get(key) ?? null;
	},
	setItem(key:string, value:string):void {
		store.set(key, value);
	},
	removeItem(key:string):void {
		store.delete(key);
	},
	clear():void {
		store.clear();
	},
	key():string | null {
		return null;
	},
	get length():number {
		return store.size;
	},
};

const KEY = 'arc-director.prefs.v1';

function stored():{ [key:string]:unknown } {
	return JSON.parse(store.get(KEY) ?? '{}') as { [key:string]:unknown };
}

beforeEach(() => {
	store.clear();
	Object.defineProperty(globalThis, 'localStorage', { value: memory, configurable: true });
	reloadPrefs();
});

describe('setPrefs', () => {
	it('persist true writes storage', () => {
		setPrefs({ player: 'participant' });
		assert.equal(stored().player, 'participant');
	});

	it('persist false detaches the page: later changes stay in memory too', () => {
		setPrefs({ model: 'probe' }, false);
		setPrefs({ player: 'participant' });
		assert.equal(prefsDetached(), true);
		assert.equal(prefs().model, 'probe');
		assert.equal(prefs().player, 'participant');
		assert.equal(store.has(KEY), false);
	});

	it('reload clears the detached mode and the memory-only values', () => {
		setPrefs({ player: 'participant' });
		setPrefs({ model: 'probe' }, false);
		reloadPrefs();
		assert.equal(prefsDetached(), false);
		assert.equal(prefs().model, '');
		assert.equal(prefs().player, 'participant');
	});

	it('keeps the current value for an unusable field and drops unknown keys', () => {
		setPrefs({ music: 0.2, maxParallel: 3 });
		const next = setPrefs(coercePrefsPatch({ music: 'loud', maxParallel: 9999, bogus: 1 }));
		assert.equal(next.music, 0.2);
		assert.equal(next.maxParallel, 1023);
		assert.equal('bogus' in stored(), false);
	});

	it('defaults System One to local and the Arc format to Arc text, and keeps only known kinds and formats', () => {
		assert.equal(prefs().systemOne, 'local');
		assert.equal(prefs().arcFormat, ArcFormat.ArcText);
		setPrefs({ systemOne: 'jev', arcFormat: ArcFormat.ArcJSON });
		assert.equal(stored().systemOne, 'jev');
		assert.equal(stored().arcFormat, ArcFormat.ArcJSON);
		const next = setPrefs(coercePrefsPatch({ systemOne: 'gpt', arcFormat: 'schema' }));
		assert.equal(next.systemOne, 'jev');
		assert.equal(next.arcFormat, ArcFormat.ArcJSON);
		assert.equal(setPrefs(coercePrefsPatch({ systemOne: 'local', arcFormat: ArcFormat.Unconstrained })).systemOne, 'local');
		assert.equal(prefs().arcFormat, ArcFormat.Unconstrained);
	});

	it('steps each load setting from its first step to its last, or the most it may be', () => {
		assert.equal(nudgeLoad('contextLength', 8192, true), 16384);
		assert.equal(nudgeLoad('contextLength', 2048, false), 2048);
		assert.equal(nudgeLoad('contextLength', 131072, true), 131072);
		assert.equal(nudgeLoad('numExperts', 7, true), 8, 'from between two steps');
		assert.equal(nudgeLoad('maxParallel', 256, true, 256), 256);
	});

	it('stores load settings and the reasoning level, and keeps only what they take', () => {
		assert.deepEqual([prefs().numExperts, prefs().reasoningEffort], [0, '']);
		const next = setPrefs(coercePrefsPatch({ numExperts: 4, evalBatchSize: 1e9, contextCheckpoints: -3, reasoningEffort: 'xhigh' }));
		assert.deepEqual([next.numExperts, next.evalBatchSize, next.contextCheckpoints, next.reasoningEffort], [4, 8192, 0, 'xhigh']);
		assert.equal(setPrefs(coercePrefsPatch({ reasoningEffort: 'on' })).reasoningEffort, 'xhigh');
	});

	it('stores the temperature, kept between 0 and 2', () => {
		assert.equal(prefs().temperature, 1);
		setPrefs({ temperature: 0.7 });
		assert.equal(stored().temperature, 0.7);
		assert.equal(setPrefs(coercePrefsPatch({ temperature: 3 })).temperature, 2);
		assert.equal(setPrefs(coercePrefsPatch({ temperature: 'hot' })).temperature, 2);
	});

	it('defaults shadows to auto and keeps only known qualities', () => {
		assert.equal(prefs().shadows, 'auto');
		setPrefs({ shadows: 'high' });
		assert.equal(stored().shadows, 'high');
		assert.equal(setPrefs(coercePrefsPatch({ shadows: true })).shadows, 'high');
		assert.equal(setPrefs(coercePrefsPatch({ shadows: 'off' })).shadows, 'off');
	});

	it('defaults the player to observer and keeps only known modes', () => {
		assert.equal(prefs().player, 'observer');
		setPrefs({ player: 'camera' });
		assert.equal(setPrefs(coercePrefsPatch({ player: 'ghost' })).player, 'camera');
	});

	it('ignores stored fields that are no prefs', () => {
		store.set(KEY, JSON.stringify({ bogus: true, music: 0.15 }));
		reloadPrefs();
		assert.equal(prefs().music, 0.15);
		assert.equal('bogus' in prefs(), false);
	});

	it('turns music off at zero volume and back on at the volume before', () => {
		setMusicVolume(0.2, 0);
		const off = setMusicVolume(0, 0.2);
		assert.equal(off.musicMuted, true);
		assert.equal(off.music, 0.2);
		assert.equal(setMusicMuted(false).music, 0.2);
		assert.equal(setMusicVolume(0.05, 0.2).musicMuted, false);
	});

	it('starts music on at its default volume', () => {
		assert.equal(prefs().music, MUSIC_SLIDER.middle);
		assert.equal(prefs().musicMuted, false);
	});

	it('keeps volumes within what their sliders reach', () => {
		assert.equal(coercePrefsPatch({ music: 9, sfx: -1 }).music, MUSIC_SLIDER.max);
		assert.equal(coercePrefsPatch({ music: 9, sfx: -1 }).sfx, 0);
	});

	it('sets each slider\'s volume at the top, halfway and the bottom, and finds the slider again from it', () => {
		for (const slider of [MUSIC_SLIDER, SFX_SLIDER]) {
			assert.equal(sliderVolume(slider, 1), slider.max);
			assert.ok(Math.abs(sliderVolume(slider, 0.5) - slider.middle) < 1e-9);
			assert.equal(sliderVolume(slider, 0), 0);
			assert.ok(Math.abs(sliderAt(slider, sliderVolume(slider, 0.3)) - 0.3) < 1e-9);
		}
	});

	it('turns music on at its default volume when it was at zero', () => {
		setPrefs({ music: 0, musicMuted: true });
		const on = setMusicMuted(false, { muted: false });
		assert.equal(on.music, MUSIC_SLIDER.middle);
		assert.equal(on.musicMuted, false);
	});

	it('tells watchers what changed', () => {
		const seen:[string, string][] = [];
		const stop = watchPrefs((next, prev) => {
			seen.push([prev.player, next.player]);
		});
		setPrefs({ player: 'participant' });
		stop();
		setPrefs({ player: 'observer' });
		assert.deepEqual(seen, [['observer', 'participant']]);
	});
});
