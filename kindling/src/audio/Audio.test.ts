import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Audio, noteIsDue, planSporadic } from './Audio.js';
import { AudioSource } from './AudioSource.js';
import { overdriveSample, reverbTapTimes } from './filters.js';
import { Speaker } from './Speaker.js';
import { scoreProblems } from './midi.js';
import { midiHz, pitched, varied } from './synth.js';
import { distanceGain, heardAt } from './spatial.js';
import { yawToForward } from '../core/math.js';
import type { Score } from './audio-types.js';
import { Game } from '../core/Game.js';
import { GameObject } from '../core/GameObject.js';
import { World } from '../core/World.js';

/** Numbers in [0, 1) from `seed`, the same each run. */
function seeded(seed:number):()=>number {
	return () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
}

const sample:Score = {
	bpm: 80,
	loop: 4,
	voices: [
		{
			instrument: 'pad',
			notes: [
				{ pitch: 60, beat: 0, dur: 2 },
				{ pitch: 64, beat: 2, dur: 2, vel: 0.4 },
			],
		},
	],
};

describe('Audio', () => {
	it('varies a patch by at most its vary, keeping a still one as is', () => {
		const still = { layers: [{ kind: 'thump' as const, dur: 0.1, freq: 100 }] };
		assert.equal(varied(still), still);
		for (let i = 0; i < 50; i++) {
			const take = varied({ ...still, vary: 0.5, gain: 1 });
			const f = take.layers[0]!.freq!;
			assert.ok(f >= 100 * 2 ** (-2 / 12) - 1e-9 && f <= 100 * 2 ** (2 / 12) + 1e-9, `pitch ${f}`);
			assert.ok(take.gain! >= 0.85 - 1e-9 && take.gain! <= 1.15 + 1e-9);
		}
	});

	it('pitches a patch’s tones and leaves its filters', () => {
		const voice = { layers: [{ kind: 'formant' as const, dur: 0.3, freq: 360, freqTo: 240 }, { kind: 'noise' as const, dur: 0.3, cutoff: 1100 }] };
		assert.deepEqual(pitched(voice, 0.5).layers.map((l) => [l.freq, l.freqTo, l.cutoff]), [[180, 120, undefined], [undefined, undefined, 1100]]);
		assert.deepEqual(pitched(voice, 0.5, 0.8).layers.map((l) => l.cutoff), [undefined, 880]);
	});

	it('midiHz(A4) is 440', () => {
		assert.equal(Math.round(midiHz(69)), 440);
	});

	it('yaw 0 faces -Z', () => {
		const f = yawToForward(0);
		assert.ok(Math.abs(f.x) < 1e-9);
		assert.ok(Math.abs(f.z + 1) < 1e-9);
	});

	it('yaw π/2 faces -X', () => {
		const f = yawToForward(Math.PI / 2);
		assert.ok(Math.abs(f.x + 1) < 1e-9);
		assert.ok(Math.abs(f.z) < 1e-9);
	});

	it('hears a sound at the listener\'s feet straight ahead at ear height', () => {
		const ears = { x: 5, y: 1.35, z: 5, yaw: 0 };
		for (const [x, z] of [[5.3, 5], [4.8, 5.2], [5, 5.4]] as const) {
			const at = heardAt(ears, x, z);
			assert.ok(Math.abs(at.x - 5) < 1e-9, `${x},${z} pans to x ${at.x}`);
			assert.ok(at.z < 5);
			assert.equal(at.y, 1.35);
		}
	});

	it('gives a sound its true direction from three meters out, at ear height', () => {
		const ears = { x: 0, y: 1.35, z: 0, yaw: 0 };
		assert.deepEqual(heardAt(ears, 4, 1), { x: 4, y: 1.35, z: 1 });
		const halfway = heardAt(ears, 2, 0);
		assert.ok(halfway.x > 0 && halfway.z < 0);
	});

	it('noteIsDue rejects the past and the far future', () => {
		assert.equal(noteIsDue(1, 1.02), false);
		assert.equal(noteIsDue(1.05, 1.02), true);
		assert.equal(noteIsDue(2, 1.02, 0.32), false);
	});

	it('plays a sporadic one-shot about once every `every` seconds, at uneven times', () => {
		const pop = { layers: [{ kind: 'click' as const, dur: 0.01 }] };
		const rand = seeded(7);
		const next:number[] = [];
		const times:number[] = [];
		for (let now = 0; now < 1000; now += 1 / 60) {
			planSporadic([{ patch: pop, every: 2.5 }], next, now + 0.008, now + 0.32, rand, (patch, at) => times.push(at));
		}
		assert.ok(times.length > 340 && times.length < 460, `${times.length} pops in 1000 s`);
		const gaps = times.slice(1).map((t, i) => t - times[i]!);
		assert.ok(gaps.every((gap) => gap > 0), 'each one later than the last');
		assert.ok(gaps.some((gap) => gap < 0.5) && gaps.some((gap) => gap > 7), 'some close together, some far apart');
	});

	it('plays no backlog of sporadic one-shots after the clock jumps on', () => {
		const pop = { layers: [{ kind: 'click' as const, dur: 0.01 }] };
		const next = [1];
		const times:number[] = [];
		planSporadic([{ patch: pop, every: 0.5 }], next, 100, 100.3, seeded(3), (patch, at) => times.push(at));
		assert.ok(times.every((at) => at >= 100 && at <= 100.3));
		assert.ok(next[0]! > 100.3);
	});

	it('distanceGain stays loud at 1m, falls sharp, then keeps a tail', () => {
		const k = 0.16;
		assert.ok(distanceGain(0, k) > 0.99);
		assert.ok(distanceGain(1, k) > 0.9);
		assert.ok(distanceGain(2, k) < 0.5);
		assert.ok(distanceGain(2, k) > 0.25);
		const mid = distanceGain(6, k);
		const far = distanceGain(18, k);
		assert.ok(mid < 0.2);
		assert.ok(far > 0.04);
		assert.ok(far > mid * 0.45);
		assert.ok(distanceGain(1, 0.32) > 0.88);
		assert.ok(distanceGain(8, 0.32) < 0.15);
	});

	it('queues a recording when there is no AudioContext', async () => {
		const audio = new Audio();
		await audio.playMusic({ recording: new Uint8Array(8).buffer, id: 'clip' });
		assert.equal(audio.playing, undefined);
		assert.equal(audio.music?.id, 'clip');
		assert.equal(audio.music?.bpm, 60);
		assert.equal(audio.musicPaused, false);
		audio.pauseMusic();
		assert.equal(audio.musicPaused, true);
		audio.seekMusic(4);
		assert.equal(audio.musicBeat(), 0);
		audio.unpauseMusic();
		assert.equal(audio.musicPaused, false);
		audio.stopMusic();
		assert.equal(audio.music, undefined);
		audio.dispose();
	});

	it('accepts a well-formed score', () => {
		assert.deepEqual(scoreProblems(sample), []);
	});

	it('overdrive is odd, linear at drive 0, and saturates', () => {
		assert.equal(overdriveSample(0, 0.8), 0);
		assert.equal(overdriveSample(0.25, 0), 0.25);
		assert.ok(Math.abs(overdriveSample(-0.4, 0.7) + overdriveSample(0.4, 0.7)) < 1e-12);
		assert.ok(overdriveSample(0.2, 1) > overdriveSample(0.2, 0.15));
		assert.ok(overdriveSample(1, 0.9) <= 1);
		assert.ok(overdriveSample(-1, 0.9) >= -1);
	});

	it('adds reflections as the room grows', () => {
		const tight = reverbTapTimes(0);
		const stock = reverbTapTimes();
		const hall = reverbTapTimes(1);
		assert.equal(tight.length, 2);
		assert.equal(stock.length, 4);
		assert.equal(hall.length, 8);
		assert.deepEqual(stock.map((t) => Math.round(t * 1000)), [29, 43, 71, 103]);
		assert.ok(tight[tight.length - 1]! < stock[0]!);
		assert.ok(hall[hall.length - 1]! > stock[3]!);
	});

	it('rejects a filter outside 0–1', () => {
		const bad:Score = {
			bpm: 80,
			loop: 4,
			filters: [{ kind: 'overdrive', drive: 2 }],
			voices: [{ instrument: 'pad', notes: [{ pitch: 60, beat: 0, dur: 1 }] }],
		};
		assert.ok(scoreProblems(bad).some((p) => p.includes('drive')));
		const audio = new Audio();
		assert.throws(() => audio.playMusic(bad));
		assert.throws(() => audio.playSfx({
			layers: [{ kind: 'thump', dur: 0.1, freq: 80 }],
			filters: [{ kind: 'reverb', mix: 1.4 }],
		}));
		assert.ok(scoreProblems({
			...bad,
			filters: [{ kind: 'reverb', size: 1.2 }],
		}).some((p) => p.includes('size')));
		audio.dispose();
	});

	it('rejects a note past the loop', () => {
		const bad:Score = {
			bpm: 80,
			loop: 4,
			voices: [{ instrument: 'lead', notes: [{ pitch: 60, beat: 4, dur: 1 }] }],
		};
		assert.ok(scoreProblems(bad).length > 0);
		const audio = new Audio();
		assert.throws(() => audio.playMusic(bad));
		assert.throws(() => audio.playLoop('radio', bad));
		audio.dispose();
	});

	it('is silent and safe without AudioContext', () => {
		const audio = new Audio();
		audio.warnDropped = false;
		assert.equal(audio.ready, false);
		audio.playMusic(sample);
		audio.playSfx({ layers: [{ kind: 'thump', dur: 0.1, freq: 80 }] });
		audio.update();
		audio.setListener(1, 0, 2, 0);
		audio.stopMusic();
		audio.playLoop('bed', { layers: [{ kind: 'noise', dur: 1, cutoff: 200 }] });
		assert.ok(audio.loopIDs().includes('bed'));
		audio.stopLoop('bed');
		assert.equal(audio.loopIDs().includes('bed'), false);
		audio.playLoop('radio', sample, { x: 4, z: 2, hear: 12 });
		assert.ok(audio.loopIDs().includes('radio'));
		audio.playMusic(sample);
		assert.equal(audio.playing, sample);
		audio.stopLoop('radio');
		assert.equal(audio.loopIDs().includes('radio'), false);
		assert.equal(audio.playing, sample);
		audio.dispose();
	});

	it('lives on World', () => {
		const world = new World();
		assert.equal(world.audio.playing, undefined);
		world.audio.playMusic(sample);
		assert.equal(world.audio.playing, sample);
		world.audio.dispose();
	});

	it('pauses and seeks without a context', () => {
		const audio = new Audio();
		audio.playMusic(sample);
		assert.equal(audio.musicPaused, false);
		assert.equal(audio.musicBeat(), 0);
		audio.pauseMusic();
		assert.equal(audio.musicPaused, true);
		audio.seekMusic(2);
		assert.equal(audio.musicBeat(), 2);
		audio.unpauseMusic();
		assert.equal(audio.musicPaused, false);
		assert.equal(audio.musicBeat(), 2);
		audio.seekMusic(6);
		assert.ok(Math.abs(audio.musicBeat() - 2) < 1e-9);
		audio.dispose();
	});

	it('runs callback at the end then stops when loops is 1', () => {
		let hits = 0;
		const score:Score = {
			bpm: 60,
			loop: 4,
			loops: 1,
			voices: [{ instrument: 'pad', notes: [{ pitch: 60, beat: 0, dur: 4 }] }],
			cues: [{ beat: 4, fn: () => {
				hits += 1;
			} }],
		};
		const audio = new Audio();
		audio.playMusic(score);
		audio.update();
		assert.equal(hits, 0);
		audio.seekMusic(4);
		audio.update();
		assert.equal(hits, 1);
		assert.equal(audio.playing, undefined);
		audio.dispose();
	});
});

describe('AudioSource', () => {
	const thump = { layers: [{ kind: 'thump' as const, dur: 0.1, freq: 80 }] };

	it('plays by ref and loops follow the transform', () => {
		const game = new Game();
		const go = new GameObject('radio');
		go.transform.setWorldPosition(4, 1, 2);
		const src = go.addComponent(AudioSource);
		game.world.add(go);
		src.play(thump);
		src.loop = sample;
		assert.equal(game.world.audio.loopIDs().length, 1);
		src.loop = undefined;
		assert.equal(game.world.audio.loopIDs().length, 0);
		src.loop = sample;
		game.tick(0.02);
		assert.equal(game.world.audio.loopIDs().length, 1);
		src.enabled = false;
		assert.equal(game.world.audio.loopIDs().length, 0);
		src.enabled = true;
		assert.equal(game.world.audio.loopIDs().length, 1);
		game.destroy(go);
		game.tick(0.02);
		assert.equal(game.world.audio.loopIDs().length, 0);
		game.dispose();
	});

	it('scales one-shot gain by its own and is silent disabled, Speaker too', () => {
		const game = new Game();
		const gains:(number | undefined)[] = [];
		game.world.audio.playSfx = (patch, opts) => {
			gains.push(opts?.gain);
			return undefined;
		};
		const go = new GameObject('bard');
		const src = go.addComponent(Speaker, { gain: 0.5 });
		game.world.add(go);
		src.play(thump, { gain: 0.5 });
		src.say('hi');
		src.enabled = false;
		src.play(thump);
		src.say('hi');
		assert.deepEqual(gains, [0.25, 0.5]);
		game.dispose();
	});
});
