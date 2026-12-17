import * as THREE from 'three';
import { Component } from '../core/Component.js';
import { toonClip } from '../assets/toon-model.js';
import { MeshRenderer } from './MeshRenderer.js';

/** A clip as a layer plays it ({@link Animator.setLayer}). */
export interface LayerClip {
	clip:string;
	/** The bones it moves, each with every bone below it, by a part of their names (`LeftShoulder`, `Neck`). Default: all it has. */
	only?:readonly string[];
	/** Repeats until the layer changes; else it plays once and holds its last pose. */
	loop?:boolean;
	/** From and to seconds of it. Default: all of it. */
	from?:number;
	to?:number;
	rate?:number;
	/** Seconds it fades in, and out as its layer ends. Default: the animator's `fade`. */
	fade?:number;
}

/** A clip under way on a layer, and how far it has faded in. */
interface LayerPlay extends LayerClip {
	time:number;
	weight:number;
	/** Its tracks on the model as it is now; undefined until looked up. */
	tracks:{ bone:THREE.Bone; sample:THREE.Interpolant; isTurn:boolean }[] | undefined;
}

/**
 * Plays clips on this object's toon model (`MeshRenderer` with a {@link registerToonModel} mesh).
 * Set `clip` to cross-fade to another one; unknown names keep the current clip. {@link playOnce}
 * plays a move (a sword chop) over it once, then fades back, and {@link setLayer} clips over parts of the body. Every frame starts from the clip's
 * pose, so code that turns bones after it (in `lateUpdate`) adds to that pose instead of piling up,
 * even on a held last frame (three's mixer skips bones whose clip value did not change).
 */
export class Animator extends Component {
	public static override order = 10;
	public static override restsUnseen = true;

	/** The clip to play. */
	public clip = 'idle';
	/** Repeat the clip; off plays it once and holds the last pose (falling down). Read when `clip` changes. */
	public loop = true;
	/** Cross-fade seconds when `clip` changes. */
	public fade = 0.25;
	/** Playback rate. */
	public speed = 1;

	private _root:THREE.Object3D | undefined;
	private _mixer:THREE.AnimationMixer | undefined;
	private _action:THREE.AnimationAction | undefined;
	private _playing:string | undefined;
	/** A move playing over `clip` until its `to` time. */
	private _once:{ action:THREE.AnimationAction; to:number } | undefined;
	private _pendingOnce:{ name:string; from:number; to:number | undefined; rate:number; only?:string; rest?:string } | undefined;
	/** The model's bones, and their pose as the mixer left it last frame (rotation, then position, per bone). */
	private _bones:THREE.Bone[] = [];
	private _pose:Float32Array | undefined;
	/** What each layer plays, the newest last, in the order the layers began. */
	private readonly _layers = new Map<string, { plays:LayerPlay[]; fadeOut:number | undefined }>();

	/**
	 * Plays `play` on layer `name` over the clip and the layers begun before it, on its bones only, so arms crossed go
	 * with any stance; in place of what the layer played. `undefined` fades the layer out.
	 */
	public setLayer(name:string, play:LayerClip | undefined):void {
		const layer = this._layers.get(name);
		if (!play) {
			if (layer) {
				layer.fadeOut ??= layer.plays.at(-1)!.fade ?? this.fade;
			}
			return;
		}
		const next:LayerPlay = { ...play, time: play.from ?? 0, weight: 0, tracks: undefined };
		if (layer) {
			layer.fadeOut = undefined;
			layer.plays.push(next);
		}
		else {
			this._layers.set(name, { plays: [next], fadeOut: undefined });
		}
	}

	/**
	 * Plays `name` once over the current clip: from `from` to `to` seconds of it (default: all of
	 * it) at `rate`, then fades back. Starts on the next update; a new move replaces one playing.
	 * With `only`, it plays on that bone and the ones below it (`'Spine'`: the upper body), and every other bone plays
	 * `rest` meanwhile (default: the current `clip`), so a wave never moves the legs.
	 */
	public playOnce(name:string, options:{ from?:number; to?:number; rate?:number; only?:string; rest?:string } = {}):void {
		this._pendingOnce = { name, from: options.from ?? 0, to: options.to, rate: options.rate ?? 1, only: options.only, rest: options.rest };
	}

	public override update(dt:number):void {
		const root = this.gameObject.getComponent(MeshRenderer)?.mesh ?? undefined;
		if (root !== this._root) {
			this._mixer?.stopAllAction();
			this._root = root;
			this._mixer = root ? new THREE.AnimationMixer(root) : undefined;
			this._action = undefined;
			this._playing = undefined;
			this._once = undefined;
			this._bones = [];
			root?.traverse((obj) => {
				if ((obj as THREE.Bone).isBone) {
					this._bones.push(obj as THREE.Bone);
				}
			});
			this._pose = undefined;
			this._layers.forEach(({ plays }) => plays.forEach((play) => {
				play.tracks = undefined;
			}));
		}
		if (!this._mixer || !this._root) {
			return;
		}
		// Undo last frame's posing by code: the mixer only rewrites bones whose value changed.
		const pose = this._pose;
		if (pose) {
			this._bones.forEach((bone, i) => {
				bone.quaternion.fromArray(pose, i * 7);
				bone.position.fromArray(pose, i * 7 + 4);
			});
		}
		if (this._playing !== this.clip) {
			this._playing = this.clip;
			const clip = toonClip(this._root, this.clip);
			if (clip) {
				const next = this._mixer.clipAction(clip).reset();
				next.setLoop(this.loop ? THREE.LoopRepeat : THREE.LoopOnce, Infinity);
				next.clampWhenFinished = !this.loop;
				next.play();
				if (this._action && this._action !== next) {
					this._action.crossFadeTo(next, this.fade, false);
				}
				this._action = next;
			}
		}
		this.updateOnce(this._root, this._mixer);
		this._mixer.timeScale = this.speed;
		this._mixer.update(dt);
		this._pose ??= new Float32Array(this._bones.length * 7);
		this._bones.forEach((bone, i) => {
			bone.quaternion.toArray(this._pose!, i * 7);
			bone.position.toArray(this._pose!, i * 7 + 4);
		});
		this.updateLayers(this._root, dt);
	}

	/** A paused game runs no `update`, yet code poses the bones over the clip again: they start from its pose then too. */
	public override lateUpdate(dt:number):void {
		if (dt === 0) {
			this.update(0);
		}
	}

	/** Each layer's clips blended over the pose, and the layers that have faded out dropped. */
	private updateLayers(root:THREE.Object3D, dt:number):void {
		for (const [name, layer] of this._layers) {
			const newest = layer.plays.at(-1)!;
			for (const play of layer.plays) {
				const step = dt / Math.max(layer.fadeOut ?? play.fade ?? this.fade, 1e-3);
				play.weight = layer.fadeOut !== undefined ? Math.max(0, play.weight - step) : play === newest ? Math.min(1, play.weight + step) : play.weight;
				this.applyLayer(root, play, dt);
			}
			// Whole again under the newest: what it took the place of goes.
			layer.plays = newest.weight === 1 ? [newest] : layer.plays.filter((play) => layer.fadeOut === undefined || play.weight > 0);
			if (layer.plays.length === 0) {
				this._layers.delete(name);
			}
		}
	}

	private applyLayer(root:THREE.Object3D, play:LayerPlay, dt:number):void {
		const clip = toonClip(root, play.clip);
		if (!clip) {
			return;
		}
		const tracks = play.tracks ??= this.layerTracks(clip, play.only);
		const from = play.from ?? 0;
		const to = Math.min(play.to ?? clip.duration, clip.duration);
		for (const { bone, sample, isTurn } of tracks) {
			const value = sample.evaluate(play.time) as ArrayLike<number>;
			if (isTurn) {
				bone.quaternion.slerp(TURN.fromArray(value), play.weight);
			}
			else {
				bone.position.lerp(PLACE.fromArray(value), play.weight);
			}
		}
		play.time += dt * (play.rate ?? 1);
		if (play.time > to) {
			play.time = play.loop && to > from ? from + (play.time - from) % (to - from) : to;
		}
	}

	/** `clip`'s turns and places of the bones `only` names and those below them, or of every bone. */
	private layerTracks(clip:THREE.AnimationClip, only:readonly string[] | undefined):NonNullable<LayerPlay['tracks']> {
		const bones = new Map<string, THREE.Bone>();
		for (const top of this._bones.filter((bone) => !only || only.some((part) => bone.name.includes(part)))) {
			top.traverse((obj) => {
				if ((obj as THREE.Bone).isBone) {
					bones.set(obj.name, obj as THREE.Bone);
				}
			});
		}
		return clip.tracks.flatMap((track) => {
			const [name, property] = track.name.split('.');
			const bone = bones.get(name ?? '');
			const isTurn = property === 'quaternion';
			return bone && (isTurn || property === 'position') ? [{ bone, isTurn, sample: isTurn ? new THREE.QuaternionLinearInterpolant(track.times, track.values, 4, new Float32Array(4)) : new THREE.LinearInterpolant(track.times, track.values, 3, new Float32Array(3)) }] : [];
		});
	}

	private updateOnce(root:THREE.Object3D, mixer:THREE.AnimationMixer):void {
		const pending = this._pendingOnce;
		this._pendingOnce = undefined;
		if (pending) {
			const clip = pending.only ? splicedClip(root, pending.name, pending.only, pending.rest ?? this.clip) : toonClip(root, pending.name);
			if (clip) {
				this._once?.action.fadeOut(this.fade);
				const action = mixer.clipAction(clip).reset();
				action.setLoop(THREE.LoopOnce, 1);
				action.clampWhenFinished = true;
				action.time = pending.from;
				// Speed is per move; the mixer's `speed` still scales it.
				action.timeScale = pending.rate;
				action.play().fadeIn(this.fade);
				this._action?.fadeOut(this.fade);
				this._once = { action, to: Math.min(pending.to ?? clip.duration, clip.duration) };
			}
		}
		const once = this._once;
		if (once && once.action.time >= once.to - 1e-3) {
			once.action.fadeOut(this.fade);
			this._action?.reset().fadeIn(this.fade).play();
			this._once = undefined;
		}
	}

	public override onDestroy():void {
		this._mixer?.stopAllAction();
	}
}

const TURN = new THREE.Quaternion();
const PLACE = new THREE.Vector3();

/** Spliced clips per model instance, by move, chain and rest clip. */
const spliced = new WeakMap<THREE.Object3D, Map<string, THREE.AnimationClip>>();

/**
 * `name` on the bone `only` names (the first whose name holds it, `Spine`) and everything below it, with `rest`
 * playing every other bone: a wave from the waist up while the legs stand as `rest` does. `name` alone when `rest`
 * is missing.
 */
function splicedClip(root:THREE.Object3D, name:string, only:string, rest:string):THREE.AnimationClip | undefined {
	const move = toonClip(root, name);
	const under = toonClip(root, rest);
	if (!move || !under) {
		return move;
	}
	const key = `${name}|${only}|${rest}`;
	let cache = spliced.get(root);
	const hit = cache?.get(key);
	if (hit) {
		return hit;
	}
	let top:THREE.Object3D | undefined;
	root.traverse((obj) => {
		if (!top && (obj as THREE.Bone).isBone && obj.name.includes(only)) {
			top = obj;
		}
	});
	const chain = new Set<string>();
	top?.traverse((obj) => {
		chain.add(obj.name);
	});
	const boneOf = (track:THREE.KeyframeTrack):string => track.name.split('.')[0] ?? '';
	const clip = new THREE.AnimationClip(`${name}+${rest}`, move.duration, [
		...move.tracks.filter((track) => chain.has(boneOf(track))),
		...under.tracks.filter((track) => !chain.has(boneOf(track))),
	]);
	if (!cache) {
		cache = new Map();
		spliced.set(root, cache);
	}
	cache.set(key, clip);
	return clip;
}
