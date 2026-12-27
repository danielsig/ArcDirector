import { createFilterChain, createReverbSend, filterProblems, openScoreFilters } from './filters.js';
import { scoreProblems } from './midi.js';
import { distanceGain, forceStereo, heardAt, makePanner, placePanner, poseListener } from './spatial.js';
import { playVoiceNote } from './instruments.js';
import { disconnectSoon, makeNoise, patchSeconds, pitched, playLayer, startLoopLayers, varied, type LoopNodes } from './synth.js';
import { Recording, loopBounds, placePlayhead } from './Recording.js';
import { clamp } from '../core/math.js';
import type { AudioClip, ListenerPose, Score, SfxHandle, SfxOpts, SfxPatch, Sporadic, Track } from './audio-types.js';

function audioCtor():(new (opts?:AudioContextOptions)=>AudioContext) | undefined {
	const g = globalThis as typeof globalThis & {
		webkitAudioContext?:new (opts?:AudioContextOptions)=>AudioContext;
	};
	return g.AudioContext ?? g.webkitAudioContext;
}

const LOOKAHEAD = 0.32;
const HEAR = 22;
/** Notes must start this far in the future. Past-time ramps scream. */
const AHEAD = 0.008;
/** First beat after play/resume. Lets the context wake so beat 0 is not skipped. */
const START_LEAD = 0.18;

/** True when a note should be sent to Web Audio this frame. */
export function noteIsDue(t:number, now:number, lookahead = LOOKAHEAD):boolean {
	return t >= now + AHEAD && t <= now + lookahead;
}

/** Time constant of {@link Audio.snapVolumes}, in seconds: as good as at once, short of a click. */
const SNAP = 0.004;

/** Meters past its `hear` a patch loop's layers keep running, so one at the edge of hearing does not stop and start. */
const HEAR_MARGIN = 2;
/** Most sporadic one-shots sounding at once, across every loop. */
const MAX_SPORADIC = 10;

/** Seconds to the next of a sporadic one-shot heard on average every `every` seconds: the wait of a Poisson process. */
function sporadicWait(every:number, rand:()=>number):number {
	return -Math.log(1 - rand()) * every;
}

/**
 * Hands `play` each of `sporadic` due from `from` until `until` (the audio clock's seconds), and keeps in `next`, by
 * index, when each is due after. One due before `from` (the clock ran on without it) is drawn afresh from `from`, so a
 * stall plays no backlog.
 */
export function planSporadic(
	sporadic:readonly Sporadic[],
	next:number[],
	from:number,
	until:number,
	rand:()=>number,
	play:(patch:SfxPatch, at:number)=>void,
):void {
	for (let i = 0; i < sporadic.length; i++) {
		const { patch, every } = sporadic[i]!;
		let at = next[i] ?? from + sporadicWait(every, rand);
		if (at < from) {
			at = from + sporadicWait(every, rand);
		}
		while (at <= until) {
			play(patch, at);
			at += sporadicWait(every, rand);
		}
		next[i] = at;
	}
}

type Bounds = ReturnType<typeof loopBounds>;

/** The span `score` repeats, in seconds, worked out as a recording's is. */
function scoreBounds(score:Score):Bounds {
	return loopBounds(score, score.loop * (60 / score.bpm));
}

/** How many times a playhead `sec` seconds in has jumped back from `end` to `start`. */
function cycleAt({ start, end }:Bounds, sec:number):number {
	return Math.round((sec - placePlayhead(sec, start, end)) / (end - start));
}

/**
 * Seconds in at which what sits `at` seconds into the music comes around in `cycle`. `undefined` when that cycle never
 * gets there: it lies past `end`, or before `start` (the intro) on a repeat.
 */
function cycleSec({ start, end }:Bounds, cycle:number, at:number):number | undefined {
	return at > end || (cycle > 0 && at < start) ? undefined : at + cycle * (end - start);
}

export type LoopSrc = SfxPatch | Score;

function isScore(src:LoopSrc):src is Score {
	return 'voices' in src;
}

type LoopVoice = {
	x:number;
	y:number;
	z:number;
	hear:number;
	falloff:number;
	userGain:number;
	src:LoopSrc;
	panner:PannerNode;
	dist:GainNode;
	/** A patch's layers, running while it is within hearing. */
	voice:LoopNodes | undefined;
	/** Where a patch's layers and one-shots play into: its filters, else its panner. */
	layerDest:AudioNode | undefined;
	/** When each of a patch's `sporadic` one-shots is next due (audio clock seconds). */
	sporadicNext:number[];
	local:AudioNode | undefined;
	/** Per-voice insert, when that voice lists filters. Otherwise notes use `local`. */
	voiceDest:AudioNode[] | undefined;
	release:()=>void;
	origin:number;
	clockDirty:boolean;
	scheduled:Set<string>;
	firedCues:Set<string>;
	pruneCycle:number;
};

/**
 * Mixer. Scores are procedural. `playMusic` also plays a finished file (a `Track`)
 * on the music output, dry, so a mastered track is not sent through the synth room.
 * Headless (no AudioContext) is a silent no-op.
 *
 * ```ts
 * world.audio.connectUnlock(canvas);
 * await world.audio.resume(); // after a click
 * world.audio.playMusic(score);
 * world.audio.playLoop('radio', score, { x, z, hear: 12 });
 * world.audio.playSfx(patch, { x, z });
 * ```
 *
 * While a score or loop is live, `update` runs on its own animation frame.
 * Hosts may still call `update()`; it is safe extra times.
 */
export class Audio {
	/** `console.warn` once per drop reason (`sfx before resume`, `late music note`). */
	public warnDropped = true;
	/** Told of each sound effect asked of it, muted or not: what a host watching its sounds reads. */
	public onPlay:((patch:SfxPatch)=>void) | undefined;

	private _musicVolume = 0.52;
	private _sfxVolume = 0.78;
	private _voiceVolume = 0.78;
	private _muted = false;
	private _ctx:AudioContext | undefined;
	private _master:GainNode | undefined;
	private _musicGain:GainNode | undefined;
	private _sfxGain:GainNode | undefined;
	private _voiceGain:GainNode | undefined;
	private _musicBus:GainNode | undefined;
	/** Where score notes connect. Filter input when the score lists filters, else the bus. */
	private _noteDest:AudioNode | undefined;
	private _voiceDest:AudioNode[] | undefined;
	private _filterNodes:AudioNode[] = [];
	private _musicDry:GainNode | undefined;
	private _musicWetIn:AudioNode | undefined;
	private _noise:AudioBuffer | undefined;
	private _playing:Score | undefined;
	/** Finished file on the music output. Loops. Not sent through the synth room. */
	private _recording:Recording | undefined;
	private _origin = 0;
	private _musicHold = 0;
	private _musicPaused = false;
	private _listener:ListenerPose = { x: 0, y: 0, z: 0, yaw: 0 };
	/** Where distance falloff is measured from; the listener unless `setListener` says otherwise. */
	private _falloffFrom = { x: 0, y: 0, z: 0 };
	private _unlocks:Array<()=>void> = [];
	private _lastMix = '';
	private _scheduled = new Set<string>();
	private _firedCues = new Set<string>();
	private _pruneCycle = -1;
	/** True until the score has an origin on a running context. */
	private _clockDirty = true;
	private _loopNoise:AudioBuffer | undefined;
	private _pendingSfx:{ patch:SfxPatch; opts:SfxOpts } | undefined;
	private _pump = 0;
	/** When each sporadic one-shot sounding ends (audio clock seconds). */
	private _sporadicEnds:number[] = [];

	private readonly _loops = new Map<string, LoopVoice>();
	private readonly _pendingLoops = new Map<string, { src:LoopSrc; opts:SfxOpts }>();
	private readonly _dropped = new Set<string>();

	/** Loudness of the music output. A change glides in over about a tenth of a second, so it does not click. */
	public get musicVolume():number {
		return this._musicVolume;
	}

	public set musicVolume(volume:number) {
		this._musicVolume = volume;
		this.applyMix(false);
	}

	/** Loudness of sound effects and loops. A change glides in over about a tenth of a second. */
	public get sfxVolume():number {
		return this._sfxVolume;
	}

	public set sfxVolume(volume:number) {
		this._sfxVolume = volume;
		this.applyMix(false);
	}

	/** Loudness of the voice output, where clips play (`playClip`). A change glides in over about a tenth of a second. */
	public get voiceVolume():number {
		return this._voiceVolume;
	}

	public set voiceVolume(volume:number) {
		this._voiceVolume = volume;
		this.applyMix(false);
	}

	/** Silences every output. */
	public get muted():boolean {
		return this._muted;
	}

	public set muted(muted:boolean) {
		this._muted = muted;
		this.applyMix(false);
	}

	public get ready():boolean {
		return !!this._ctx;
	}

	/** Whether sound plays now: the context runs (a page's first gesture starts it). Before, `playSfx` holds one sound for then. */
	public get isRunning():boolean {
		return this._ctx?.state === 'running';
	}

	/** Active looping ids (`playLoop`). */
	public loopIDs():string[] {
		return [...new Set([...this._loops.keys(), ...this._pendingLoops.keys()])];
	}

	public get playing():Score | undefined {
		return this._playing;
	}

	/**
	 * What the transport is driving. A recording uses 60 BPM so one beat is one
	 * second and `loop` is where playback jumps back (`end`, or the file length).
	 */
	public get music():{ id:string; title:string; bpm:number; loop:number } | undefined {
		if (this._playing) {
			const id = this._playing.id ?? '';
			return { id, title: this._playing.title ?? id, bpm: this._playing.bpm, loop: this._playing.loop };
		}
		const rec = this._recording;
		return rec && { id: rec.id, title: rec.title, bpm: 60, loop: rec.bounds.end };
	}

	public get musicPaused():boolean {
		return this._recording?.paused ?? this._musicPaused;
	}

	/** Beats into the music, in `[0, loop)`. */
	public musicBeat():number {
		if (this._recording) {
			return this._recording.sec();
		}
		const score = this._playing;
		if (!score) {
			return 0;
		}
		const { start, end } = scoreBounds(score);
		return placePlayhead(this.elapsedSec(), start, end) / (60 / score.bpm);
	}

	public pauseMusic():void {
		if (this._recording) {
			this._recording.pause();
			this.applyMix(true);
			return;
		}
		if (!this._playing || this._musicPaused) {
			return;
		}
		this._musicHold = this.elapsedSec();
		this._musicPaused = true;
		this.cutMusicVoices();
	}

	public unpauseMusic():void {
		if (this._recording) {
			this._recording.unpause();
			this.applyMix(true);
			this.armPump();
			return;
		}
		if (!this._playing || !this._musicPaused) {
			return;
		}
		this._musicPaused = false;
		this._clockDirty = true;
		if (this._ctx?.state === 'running') {
			this.armClock();
		}
		this.armPump();
	}

	public seekMusic(beat:number):void {
		if (this._recording) {
			this._recording.seek(beat);
			return;
		}
		const score = this._playing;
		if (!score) {
			return;
		}
		const loop = score.loop;
		const times = score.loops ?? -1;
		const span = times < 0 ? loop : times * loop;
		const b = times < 0
			? ((beat % loop) + loop) % loop
			: clamp(beat, 0, span);
		this._musicHold = b * (60 / score.bpm);
		this.cutMusicVoices();
		this._scheduled.clear();
		this._firedCues.clear();
		this._pruneCycle = -1;
		const ctx = this._ctx;
		if (!this._musicPaused && ctx && ctx.state === 'running') {
			this._origin = ctx.currentTime - this._musicHold;
			this._clockDirty = false;
			this.update();
			return;
		}
		this._clockDirty = true;
	}

	/** Create / resume the context. Call from a click or key. */
	public async resume():Promise<void> {
		const ctx = this.ensure();
		if (!ctx) {
			return;
		}
		if (ctx.state === 'suspended') {
			try {
				await ctx.resume();
			}
			catch {
				return;
			}
		}
		this.applyMix(true);
		this.armPendingLoops();
		this.flushPendingSfx();
		if (this._playing && this._clockDirty) {
			this.armClock();
		}
		this.armPump();
		this.update();
	}

	/** One-shot click/keydown/touch listeners that call `resume`. */
	public connectUnlock(target:EventTarget):()=>void {
		const go = ():void => {
			void this.resume();
		};
		const opts = { passive: true } as const;
		target.addEventListener('pointerdown', go, opts);
		target.addEventListener('keydown', go, opts);
		target.addEventListener('touchstart', go, opts);
		const off = ():void => {
			target.removeEventListener('pointerdown', go);
			target.removeEventListener('keydown', go);
			target.removeEventListener('touchstart', go);
		};
		this._unlocks.push(off);
		return off;
	}

	/**
	 * Plays `music` on the music output (volume, mute) in place of what played: a `Score`, or a `Track`, which
	 * plays dry (not through the synth room). Resolves once it plays: a `Track` is fetched and decoded first.
	 * Throws on an invalid `Score`. Headless, nothing sounds.
	 */
	public playMusic(music:Score | Track):Promise<void> {
		if ('recording' in music) {
			return this.playTrack(music);
		}
		const bad = scoreProblems(music);
		if (bad.length) {
			throw new Error(`${music.id ?? 'score'}: ${bad.join(', ')}`);
		}
		const ctx = this.ensure();
		this.cue(music);
		this.armPump();
		if (ctx) {
			this.applyMix(true);
			this.update();
		}
		return Promise.resolve();
	}

	private async playTrack(track:Track):Promise<void> {
		this.cue(undefined);
		const rec = new Recording(track.id ?? 'recording', track.gain ?? 1, track, track.title);
		this._recording = rec;
		const ctx = this.ensure();
		if (!ctx) {
			return;
		}
		const res = typeof track.recording === 'string' ? await fetch(track.recording) : null;
		if (res && !res.ok) {
			throw new Error(`recording: HTTP ${res.status}`);
		}
		const bytes = res ? await res.arrayBuffer() : track.recording as ArrayBuffer;
		if (this._recording !== rec) {
			return;
		}
		const buffer = await ctx.decodeAudioData(bytes.slice(0));
		if (this._recording !== rec || this._ctx !== ctx || !this._musicGain) {
			return;
		}
		rec.attach(ctx, this._musicGain, buffer);
		this.applyMix(true);
		this.armPump();
	}

	/** Drops what plays (the recording, the score's notes) and sets the score clock to `score`'s start. */
	private cue(score:Score | undefined):void {
		this._recording?.stop();
		this._recording = undefined;
		this._playing = score;
		this._musicPaused = false;
		this._musicHold = 0;
		this._scheduled.clear();
		this._firedCues.clear();
		this._pruneCycle = -1;
		this._clockDirty = true;
		this.cutMusicVoices();
	}

	private elapsedSec():number {
		if (this._musicPaused || this._clockDirty) {
			return this._musicHold;
		}
		const ctx = this._ctx;
		if (!ctx) {
			return this._musicHold;
		}
		return Math.max(0, ctx.currentTime - this._origin);
	}

	private cutMusicVoices():void {
		const ctx = this._ctx;
		const old = this._musicBus;
		if (ctx && old) {
			old.gain.cancelScheduledValues(ctx.currentTime);
			old.gain.setValueAtTime(0, ctx.currentTime);
			try {
				old.disconnect();
			}
			catch {
				// already gone
			}
		}
		this._scheduled.clear();
		this._pruneCycle = -1;
		this.releaseMusicFilters();
		if (!ctx || !this._musicDry || !this._musicWetIn) {
			this._musicBus = undefined;
			return;
		}
		const bus = ctx.createGain();
		bus.gain.value = 1;
		bus.connect(this._musicDry);
		bus.connect(this._musicWetIn);
		this._musicBus = bus;
		this._noteDest = bus;
		const score = this._playing;
		if (score) {
			const opened = openScoreFilters(ctx, score, bus);
			if (opened) {
				this._noteDest = opened.input;
				this._voiceDest = opened.voiceDest;
				this._filterNodes = opened.nodes;
			}
		}
	}

	private releaseMusicFilters():void {
		for (const node of this._filterNodes) {
			try {
				node.disconnect();
			}
			catch {
				// already gone
			}
		}
		this._filterNodes = [];
		this._noteDest = undefined;
		this._voiceDest = undefined;
	}

	private insertPatchFilters(ctx:AudioContext, dest:AudioNode, patch:SfxPatch, when:number, seconds:number):AudioNode {
		if (!patch.filters || patch.filters.length === 0) {
			return dest;
		}
		const chain = createFilterChain(ctx, patch.filters);
		chain.output.connect(dest);
		const due = when + Math.max(0.2, seconds) + 1.6;
		const fire = ():void => {
			if (ctx.state === 'closed') {
				return;
			}
			const wait = due - ctx.currentTime;
			if (wait > 0.05) {
				setTimeout(fire, wait * 1000);
				return;
			}
			chain.disconnect();
		};
		setTimeout(fire, Math.max(0, due - ctx.currentTime) * 1000);
		return chain.input;
	}

	private armClock():void {
		const ctx = this._ctx;
		if (!ctx || ctx.state !== 'running' || !this._playing || this._musicPaused) {
			return;
		}
		this._origin = ctx.currentTime + START_LEAD - this._musicHold;
		this._scheduled.clear();
		this._pruneCycle = -1;
		this._clockDirty = false;
	}

	public stopMusic():void {
		this.cue(undefined);
		const ctx = this._ctx;
		const g = this._musicGain;
		if (ctx && g) {
			g.gain.cancelScheduledValues(ctx.currentTime);
			g.gain.setTargetAtTime(0.0001, ctx.currentTime, 0.12);
		}
	}

	/** Plays `patch` once; returns a handle to stop it early, or undefined when it is not playing (out of earshot, or queued before the context runs). */
	public playSfx(patch:SfxPatch, opts:SfxOpts = {}):SfxHandle | undefined {
		const bad = filterProblems(patch.filters, 'sfx filter');
		if (bad.length) {
			throw new Error(`sfx: ${bad.join(', ')}`);
		}
		this.onPlay?.(patch);
		const ctx = this.ensure();
		const bus = this._sfxGain;
		const noise = this._noise;
		if (!ctx || !bus || !noise || ctx.state !== 'running') {
			if (!this._pendingSfx) {
				this._pendingSfx = { patch, opts: { ...opts } };
				return undefined;
			}
			this.drop('sfx before resume');
			return undefined;
		}
		return this.emitSfx(ctx, bus, noise, patch, opts);
	}

	/**
	 * `clip` once on the voice output (`voiceVolume`), as it was recorded, posed as `playSfx` poses a sound (`x`, `z`,
	 * `hear`, `gain`, `falloff`); nothing out of earshot or before the player has made a sound. Returns a handle to stop it early.
	 */
	public playClip(clip:AudioClip, opts:SfxOpts = {}):SfxHandle | undefined {
		const ctx = this.ensure();
		const bus = this._voiceGain;
		if (!ctx || !bus || ctx.state !== 'running' || clip.samples.length === 0) {
			return undefined;
		}
		const when = ctx.currentTime + 0.01;
		const seconds = clip.samples.length / clip.sampleRate;
		const placed = this.spatialize(ctx, bus, opts, when, seconds);
		if (!placed) {
			return undefined;
		}
		const buffer = ctx.createBuffer(1, clip.samples.length, clip.sampleRate);
		buffer.copyToChannel(Float32Array.from(clip.samples), 0);
		const source = ctx.createBufferSource();
		source.buffer = buffer;
		const fade = ctx.createGain();
		fade.gain.value = opts.gain ?? 1;
		source.connect(fade);
		fade.connect(placed);
		source.start(when);
		disconnectSoon([source, fade], when, ctx, seconds + 1);
		return { stop: (fadeOut = 0.1) => fade.gain.setTargetAtTime(0, ctx.currentTime, Math.max(0.005, fadeOut / 3)) };
	}

	private flushPendingSfx():void {
		const pending = this._pendingSfx;
		if (!pending) {
			return;
		}
		this._pendingSfx = undefined;
		this.playSfx(pending.patch, pending.opts);
	}

	private emitSfx(
		ctx:AudioContext,
		bus:GainNode,
		noise:AudioBuffer,
		sound:SfxPatch,
		opts:SfxOpts,
	):SfxHandle | undefined {
		const patch = pitched(varied(sound), opts.pitch ?? 1, opts.tract ?? 1);
		const when = ctx.currentTime + 0.01;
		const seconds = patchSeconds(patch, opts.dur);
		const placed = this.spatialize(ctx, bus, opts, when, seconds);
		if (!placed) {
			return undefined;
		}
		// One gain over the whole sound, for stopping it early.
		const fade = ctx.createGain();
		fade.connect(placed);
		disconnectSoon([fade], when, ctx, seconds + 1);
		const dest = this.insertPatchFilters(ctx, fade, patch, when, seconds);
		const g = (patch.gain ?? 1) * (opts.gain ?? 1);
		for (const layer of patch.layers) {
			playLayer(ctx, dest, noise, layer, when, { ...opts, gain: g });
		}
		return { stop: (seconds = 0.1) => fade.gain.setTargetAtTime(0, ctx.currentTime, Math.max(0.005, seconds / 3)) };
	}

	/**
	 * Start or move a posed loop. Patch (river) or Score (radio). Safe every frame with a new pose.
	 * Same object keeps the graph / clock; a different object restarts.
	 */
	public playLoop(id:string, src:LoopSrc, opts:SfxOpts = {}):void {
		if (isScore(src)) {
			const bad = scoreProblems(src);
			if (bad.length) {
				throw new Error(`${id}: ${bad.join(', ')}`);
			}
		}
		else {
			const bad = filterProblems(src.filters, 'sfx filter');
			if (bad.length) {
				throw new Error(`${id}: ${bad.join(', ')}`);
			}
		}
		this._pendingLoops.set(id, { src, opts: { ...opts } });
		this.armLoop(id);
		this.armPump();
	}

	public stopLoop(id:string):void {
		this._pendingLoops.delete(id);
		const loop = this._loops.get(id);
		if (!loop) {
			return;
		}
		this._loops.delete(id);
		loop.release();
		const ctx = this._ctx;
		const when = ctx ? ctx.currentTime + 0.04 : 0;
		if (ctx) {
			loop.dist.gain.setTargetAtTime(0.0001, ctx.currentTime, 0.05);
		}
		loop.voice?.stop(when);
		if (ctx) {
			// Once faded out.
			disconnectSoon(loop.local ? [loop.local, loop.panner, loop.dist] : [loop.panner, loop.dist], when, ctx, 0.3);
		}
	}

	/**
	 * Where sounds are heard from: `x`, `y`, `z` facing `yaw` sets their direction (a camera, say).
	 * Loudness falls off with distance from `falloffFrom` when given (the player the camera
	 * follows), otherwise from the listener itself.
	 */
	public setListener(x:number, y:number, z:number, yaw = 0, falloffFrom?:{ x:number; y:number; z:number }):void {
		this._listener = { x, y, z, yaw };
		this._falloffFrom = falloffFrom ? { x: falloffFrom.x, y: falloffFrom.y, z: falloffFrom.z } : { x, y, z };
	}

	/** Schedule upcoming notes and spatialize loops. The mixer calls this itself in the browser; call it from tests / headless. */
	public update():void {
		this.applyMix(false);
		this.syncLoops();
		this.fireCues();
		this.fireLoopCues();
		this.scheduleMusic();
		this.scheduleLoopScores();
	}

	private scheduleMusic():void {
		const ctx = this._ctx;
		const bus = this._musicBus;
		const score = this._playing;
		if (!ctx || !bus || !this._noise || !score || ctx.state !== 'running' || this._musicPaused) {
			return;
		}
		if (this._clockDirty) {
			this.armClock();
		}
		if (this._clockDirty || this._musicPaused) {
			return;
		}
		const dest = this._noteDest ?? bus;
		this._pruneCycle = this.pumpScoreNotes(
			score,
			this._origin,
			this._scheduled,
			this._pruneCycle,
			dest,
			'late music note',
			this._voiceDest,
		);
	}

	private scheduleLoopScores():void {
		const ctx = this._ctx;
		if (!ctx || !this._noise || ctx.state !== 'running') {
			return;
		}
		const ears = this._falloffFrom;
		for (const loop of this._loops.values()) {
			if (!isScore(loop.src) || !loop.local) {
				continue;
			}
			if (loop.clockDirty) {
				loop.origin = ctx.currentTime + START_LEAD;
				loop.scheduled.clear();
				loop.pruneCycle = -1;
				loop.clockDirty = false;
			}
			const dist = Math.hypot(loop.x - ears.x, loop.y - ears.y, loop.z - ears.z);
			const dest = dist > loop.hear ? undefined : loop.local;
			loop.pruneCycle = this.pumpScoreNotes(
				loop.src,
				loop.origin,
				loop.scheduled,
				loop.pruneCycle,
				dest,
				'late posed note',
				loop.voiceDest,
			);
		}
	}

	private pumpScoreNotes(
		score:Score,
		origin:number,
		scheduled:Set<string>,
		pruneCycle:number,
		dest:AudioNode | undefined,
		lateReason:string,
		voiceDest?:AudioNode[],
	):number {
		const ctx = this._ctx;
		const noise = this._noise;
		if (!ctx || !noise) {
			return pruneCycle;
		}
		const spb = 60 / score.bpm;
		const now = ctx.currentTime;
		const from = Math.max(0, now - origin);
		const until = from + LOOKAHEAD;
		const bounds = scoreBounds(score);
		const times = score.loops ?? -1;
		const first = Math.max(0, cycleAt(bounds, from) - 1);
		const last = cycleAt(bounds, until) + 1;
		if (first !== pruneCycle) {
			pruneCycle = first;
			for (const key of scheduled) {
				const cycle = Number(key.split(':')[0]);
				if (cycle < first) {
					scheduled.delete(key);
				}
			}
		}
		if (!dest) {
			return pruneCycle;
		}
		for (let cycle = first; cycle <= last; cycle++) {
			if (times >= 0 && cycle >= times) {
				continue;
			}
			for (let vi = 0; vi < score.voices.length; vi++) {
				const voice = score.voices[vi];
				if (!voice) {
					continue;
				}
				for (let ni = 0; ni < voice.notes.length; ni++) {
					const note = voice.notes[ni];
					if (!note) {
						continue;
					}
					const id = `${cycle}:${vi}:${ni}`;
					if (scheduled.has(id)) {
						continue;
					}
					// A note on `end` itself belongs to what the jump back leaves out.
					const at = note.beat * spb;
					const sec = at < bounds.end ? cycleSec(bounds, cycle, at) : undefined;
					if (sec === undefined) {
						continue;
					}
					const t = origin + sec;
					if (t > now + LOOKAHEAD || t < origin - 0.001) {
						continue;
					}
					if (!noteIsDue(t, now)) {
						if (t < now) {
							scheduled.add(id);
							this.drop(lateReason);
						}
						continue;
					}
					scheduled.add(id);
					playVoiceNote(
						ctx,
						voiceDest?.[vi] ?? dest,
						noise,
						voice,
						t,
						note.pitch,
						note.dur * spb,
						note.vel ?? 0.7,
						note.velTo,
						note.velRampAt !== undefined ? note.velRampAt * spb : undefined,
					);
				}
			}
		}
		return pruneCycle;
	}

	private fireCues():void {
		const score = this._playing;
		if (!score || this._musicPaused) {
			return;
		}
		const cues = score.cues;
		const times = score.loops ?? -1;
		const spb = 60 / score.bpm;
		const bounds = scoreBounds(score);
		const elapsed = this.elapsedSec();
		const toCycle = cycleAt(bounds, elapsed);
		if (cues?.length) {
			for (let cycle = 0; cycle <= toCycle; cycle++) {
				if (times >= 0 && cycle >= times) {
					break;
				}
				for (let i = 0; i < cues.length; i++) {
					const c = cues[i];
					if (!c) {
						continue;
					}
					const abs = cycleSec(bounds, cycle, c.beat * spb);
					if (abs === undefined || abs > elapsed + 1e-9) {
						continue;
					}
					const id = `${cycle}:${i}`;
					if (this._firedCues.has(id)) {
						continue;
					}
					this._firedCues.add(id);
					const still = this._playing;
					c.fn();
					if (this._playing !== still) {
						return;
					}
				}
			}
		}
		if (times >= 0 && toCycle >= times && this._playing === score) {
			this.stopMusic();
		}
	}

	private fireLoopCues():void {
		for (const [id, loop] of [...this._loops]) {
			if (!isScore(loop.src)) {
				continue;
			}
			const score = loop.src;
			const cues = score.cues;
			const times = score.loops ?? -1;
			const spb = 60 / score.bpm;
			const elapsed = loop.clockDirty || !this._ctx
				? 0
				: Math.max(0, this._ctx.currentTime - loop.origin);
			const bounds = scoreBounds(score);
			const toCycle = cycleAt(bounds, elapsed);
			let alive = true;
			if (cues?.length) {
				for (let cycle = 0; cycle <= toCycle && alive; cycle++) {
					if (times >= 0 && cycle >= times) {
						break;
					}
					for (let i = 0; i < cues.length; i++) {
						const c = cues[i];
						if (!c) {
							continue;
						}
						const abs = cycleSec(bounds, cycle, c.beat * spb);
						if (abs === undefined || abs > elapsed + 1e-9) {
							continue;
						}
						const cueID = `${cycle}:${i}`;
						if (loop.firedCues.has(cueID)) {
							continue;
						}
						loop.firedCues.add(cueID);
						c.fn();
						if (this._loops.get(id) !== loop || loop.src !== score) {
							alive = false;
							break;
						}
					}
				}
			}
			if (
				alive
				&& times >= 0
				&& toCycle >= times
				&& loop.src === score
				&& this._loops.get(id) === loop
			) {
				this.stopLoop(id);
			}
		}
	}

	public dispose():void {
		this._recording?.stop();
		this._recording = undefined;
		this.releaseMusicFilters();
		this._playing = undefined;
		if (this._pump) {
			cancelAnimationFrame(this._pump);
			this._pump = 0;
		}
		for (const id of [...this.loopIDs()]) {
			this.stopLoop(id);
		}
		this._pendingLoops.clear();
		this._pendingSfx = undefined;
		this._loops.clear();
		for (const off of this._unlocks) {
			off();
		}
		this._unlocks = [];
		const ctx = this._ctx;
		this._ctx = undefined;
		this._master = undefined;
		this._musicGain = undefined;
		this._sfxGain = undefined;
		this._voiceGain = undefined;
		this._musicBus = undefined;
		this._musicDry = undefined;
		this._musicWetIn = undefined;
		this._noise = undefined;
		this._loopNoise = undefined;
		if (ctx && ctx.state !== 'closed') {
			void ctx.close();
		}
	}

	private ensure():AudioContext | undefined {
		if (this._ctx) {
			return this._ctx;
		}
		const Ctor = audioCtor();
		if (!Ctor) {
			return undefined;
		}
		let ctx:AudioContext;
		try {
			ctx = new Ctor({ latencyHint: 'interactive' });
		}
		catch {
			ctx = new Ctor();
		}
		this._ctx = ctx;
		forceStereo(ctx);
		this._noise = makeNoise(ctx);
		this._loopNoise = makeNoise(ctx, 4.2);
		const master = ctx.createGain();
		const musicGain = ctx.createGain();
		const sfxGain = ctx.createGain();
		const voiceGain = ctx.createGain();
		// Made at the levels the mix glides to after, so nothing sounds at full while a muted one fades its mute in.
		master.gain.value = this.muted ? 0.0001 : 1;
		musicGain.gain.value = 0.0001;
		sfxGain.gain.value = Math.max(0.0001, this.sfxVolume);
		voiceGain.gain.value = Math.max(0.0001, this.voiceVolume);
		const musicBus = ctx.createGain();
		musicBus.gain.value = 1;
		const dry = ctx.createGain();
		dry.gain.value = 0.78;
		const wet = this.reverb(ctx);
		musicBus.connect(dry);
		musicBus.connect(wet.in);
		dry.connect(musicGain);
		wet.out.connect(musicGain);
		this._musicDry = dry;
		this._musicWetIn = wet.in;
		musicGain.connect(master);
		sfxGain.connect(master);
		voiceGain.connect(master);
		master.connect(ctx.destination);
		this._master = master;
		this._musicGain = musicGain;
		this._sfxGain = sfxGain;
		this._voiceGain = voiceGain;
		this._musicBus = musicBus;
		this.applyMix(true);
		this.armPendingLoops();
		return ctx;
	}

	private reverb(ctx:AudioContext):{ in:AudioNode; out:AudioNode } {
		const send = createReverbSend(ctx);
		return { in: send.in, out: send.out };
	}

	/**
	 * Sets every output to the volumes and mute set, at once: where a setter glides, this cuts (a game lowering the others
	 * the moment the player speaks). Set the volumes first.
	 */
	public snapVolumes():void {
		this.applyMix(true, SNAP);
	}

	/** Glides each output to its volume, `glide` the glide's time constant in seconds (each output's own when not given). */
	private applyMix(force:boolean, glide?:number):void {
		const key = `${this.muted ? 1 : 0}:${this.musicVolume}:${this.sfxVolume}:${this.voiceVolume}:${this._playing ? 1 : 0}:${this._recording?.sounding ? 1 : 0}:${this._recording?.gain}`;
		if (!force && key === this._lastMix) {
			return;
		}
		this._lastMix = key;
		const ctx = this._ctx;
		if (!ctx || !this._master || !this._musicGain || !this._sfxGain || !this._voiceGain) {
			return;
		}
		const now = ctx.currentTime;
		this._master.gain.setTargetAtTime(this.muted ? 0.0001 : 1, now, glide ?? 0.04);
		const sounding = this._recording?.sounding ? this._recording : null;
		const musicOn = !!this._playing || !!sounding;
		const gain = this._playing?.gain ?? sounding?.gain ?? 1;
		const music = musicOn ? this.musicVolume * gain : 0.0001;
		this._musicGain.gain.setTargetAtTime(Math.max(0.0001, music), now, glide ?? 0.08);
		this._sfxGain.gain.setTargetAtTime(Math.max(0.0001, this.sfxVolume), now, glide ?? 0.04);
		this._voiceGain.gain.setTargetAtTime(Math.max(0.0001, this.voiceVolume), now, glide ?? 0.04);
	}

	private drop(reason:string):void {
		if (!this.warnDropped || this._dropped.has(reason)) {
			return;
		}
		this._dropped.add(reason);
		console.warn(`[kindling audio] dropped: ${reason}`);
	}

	private armPump():void {
		if (this._pump || typeof requestAnimationFrame !== 'function') {
			return;
		}
		const tick = ():void => {
			this._pump = 0;
			if (!this._ctx) {
				return;
			}
			const busy = !!this._playing || !!this._recording || this._loops.size > 0 || this._pendingLoops.size > 0;
			if (!busy) {
				return;
			}
			this.update();
			this._pump = requestAnimationFrame(tick);
		};
		this._pump = requestAnimationFrame(tick);
	}

	private armPendingLoops():void {
		for (const id of this._pendingLoops.keys()) {
			this.armLoop(id);
		}
	}

	private armLoop(id:string):void {
		const spec = this._pendingLoops.get(id);
		if (!spec) {
			return;
		}
		const live = this._loops.get(id);
		if (live && live.src === spec.src) {
			this.poseLoop(live, spec.opts);
			return;
		}
		if (live) {
			live.release();
			const now = this._ctx?.currentTime ?? 0;
			live.voice?.stop(now);
			try {
				live.local?.disconnect();
				live.panner.disconnect();
				live.dist.disconnect();
			}
			catch {
				// gone
			}
			this._loops.delete(id);
		}
		const ctx = this._ctx;
		const bus = this._sfxGain;
		if (!ctx || !bus) {
			return;
		}
		if (!isScore(spec.src) && !(this._loopNoise ?? this._noise)) {
			return;
		}
		const panner = makePanner(ctx, spec.opts.hear ?? HEAR);
		const dist = ctx.createGain();
		dist.gain.value = 0.0001;
		panner.connect(dist);
		dist.connect(bus);
		let layerDest:AudioNode | undefined;
		let local:AudioNode | undefined;
		let voiceDest:AudioNode[] | undefined;
		let release = ():void => {};
		if (isScore(spec.src)) {
			const gain = ctx.createGain();
			gain.gain.value = 1;
			local = gain;
			const opened = openScoreFilters(ctx, spec.src, panner);
			if (opened) {
				local = opened.input;
				voiceDest = opened.voiceDest;
				const nodes = opened.nodes;
				release = ():void => {
					for (const node of nodes) {
						try {
							node.disconnect();
						}
						catch {
							// already gone
						}
					}
				};
			}
			else {
				local.connect(panner);
			}
		}
		else {
			// Its layers start once it is within hearing (`soundPatchLoop`).
			layerDest = panner;
			if (spec.src.filters && spec.src.filters.length > 0) {
				const chain = createFilterChain(ctx, spec.src.filters);
				chain.output.connect(panner);
				layerDest = chain.input;
				release = chain.disconnect;
			}
		}
		const loop:LoopVoice = {
			x: spec.opts.x ?? 0,
			y: spec.opts.y ?? 0,
			z: spec.opts.z ?? 0,
			hear: spec.opts.hear ?? HEAR,
			falloff: spec.opts.falloff ?? 0.16,
			userGain: spec.opts.gain ?? 1,
			src: spec.src,
			panner,
			dist,
			voice: undefined,
			layerDest,
			sporadicNext: [],
			local,
			voiceDest,
			release,
			origin: 0,
			clockDirty: true,
			scheduled: new Set(),
			firedCues: new Set(),
			pruneCycle: -1,
		};
		this._loops.set(id, loop);
		this.poseLoop(loop, spec.opts);
	}

	private poseLoop(
		loop:{ x:number; y:number; z:number; hear:number; falloff:number; userGain:number },
		opts:SfxOpts,
	):void {
		if (opts.x !== undefined) {
			loop.x = opts.x;
		}
		if (opts.y !== undefined) {
			loop.y = opts.y;
		}
		if (opts.z !== undefined) {
			loop.z = opts.z;
		}
		if (opts.hear !== undefined) {
			loop.hear = opts.hear;
		}
		if (opts.falloff !== undefined) {
			loop.falloff = opts.falloff;
		}
		if (opts.gain !== undefined) {
			loop.userGain = opts.gain;
		}
	}

	private syncLoops():void {
		const ctx = this._ctx;
		if (!ctx || ctx.state !== 'running') {
			return;
		}
		this.armPendingLoops();
		const now = ctx.currentTime;
		poseListener(ctx, this._listener, now);
		for (const loop of this._loops.values()) {
			const dx = loop.x - this._falloffFrom.x;
			const dy = loop.y - this._falloffFrom.y;
			const dz = loop.z - this._falloffFrom.z;
			const dist = Math.hypot(dx, dy, dz);
			const extra = isScore(loop.src) ? (loop.src.gain ?? 1) : 1;
			const gain = dist > loop.hear ? 0.0001 : loop.userGain * extra * distanceGain(dist, loop.falloff);
			const at = heardAt(this._listener, loop.x, loop.z);
			placePanner(loop.panner, at.x, at.y, at.z, now, true);
			loop.panner.maxDistance = Math.max(2, loop.hear);
			loop.dist.gain.setTargetAtTime(Math.max(0.0001, gain), now, 0.08);
			if (!isScore(loop.src)) {
				this.soundPatchLoop(ctx, loop, loop.src, dist);
			}
		}
	}

	/**
	 * Runs a patch loop's layers while it is within hearing and stops them a little past it, so loops far off cost
	 * nothing, and plays its sporadic one-shots while it is heard.
	 */
	private soundPatchLoop(ctx:AudioContext, loop:LoopVoice, patch:SfxPatch, dist:number):void {
		const dest = loop.layerDest;
		const noise = this._loopNoise ?? this._noise;
		if (!dest || !noise) {
			return;
		}
		const now = ctx.currentTime;
		const isHeard = dist <= loop.hear;
		if (!loop.voice && isHeard) {
			loop.voice = startLoopLayers(ctx, dest, noise, patch.layers, patch.gain ?? 1);
		}
		else if (loop.voice && dist > loop.hear + HEAR_MARGIN) {
			loop.voice.stop(now + 0.3);
			loop.voice = undefined;
		}
		if (patch.sporadic) {
			planSporadic(patch.sporadic, loop.sporadicNext, now + AHEAD, now + LOOKAHEAD, Math.random, (once, at) => {
				if (isHeard) {
					this.playSporadic(ctx, dest, once, at, patch.gain ?? 1);
				}
			});
		}
	}

	/** One of a loop's sporadic one-shots at `at` into `dest`, `gain` loud, unless as many as may sound already do. */
	private playSporadic(ctx:AudioContext, dest:AudioNode, patch:SfxPatch, at:number, gain:number):void {
		const noise = this._noise;
		const now = ctx.currentTime;
		this._sporadicEnds = this._sporadicEnds.filter((end) => end > now);
		if (!noise || this._sporadicEnds.length >= MAX_SPORADIC) {
			return;
		}
		const take = varied(patch);
		this._sporadicEnds.push(at + patchSeconds(take));
		const g = (take.gain ?? 1) * gain;
		for (const layer of take.layers) {
			playLayer(ctx, dest, noise, layer, at, { gain: g });
		}
	}

	private spatialize(
		ctx:AudioContext,
		bus:AudioNode,
		opts:SfxOpts,
		when:number,
		seconds:number,
	):AudioNode | undefined {
		if (opts.x === undefined || opts.z === undefined) {
			return bus;
		}
		const l = this._listener;
		const hear = opts.hear ?? HEAR;
		const ears = this._falloffFrom;
		const dx = opts.x - ears.x;
		const dy = (opts.y ?? 0) - ears.y;
		const dz = opts.z - ears.z;
		const dist = Math.hypot(dx, dy, dz);
		if (dist > hear) {
			return undefined;
		}
		poseListener(ctx, this._listener, when);
		const panner = makePanner(ctx, hear);
		const at = heardAt(l, opts.x, opts.z);
		placePanner(panner, at.x, at.y, at.z, when, false);
		const g = ctx.createGain();
		g.gain.value = distanceGain(dist, opts.falloff ?? 0.16);
		panner.connect(g);
		g.connect(bus);
		// Held as long as the sound plays (speech runs for seconds), with room for its release.
		const hold = seconds + 1;
		setTimeout(() => {
			try {
				panner.disconnect();
				g.disconnect();
			}
			catch {
				// gone
			}
		}, hold * 1000);
		return panner;
	}
}
