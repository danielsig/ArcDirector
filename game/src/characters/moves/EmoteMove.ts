import { Animator, lerpAngle, toonClip, yawToForward, yawToward, type LayerClip } from '@arc-director/kindling';
import { EmotePart } from 'arc-director';
import { Guard, HurtFlash } from '../../engine/components';
import { PART_BONES, type EmoteClip, type EmoteRow } from '../emote-rows';
import { Reading } from '../Reading';
import { Seated } from '../Seated';
import { WALL_CLEARANCE, wayOf } from '../wall-spots';
import { THREE, MeshRenderer, Celebrating, isWalking, pointOn, PoseMove, type GameObject, type XZ } from './pose-body';

/** An emote to show: its row, whom or what it is aimed at, and the way it must face (its back to a wall). */
export interface EmoteCue {
	row:EmoteRow;
	target?:GameObject;
	facing?:XZ;
	/** How long it lasts; without it, as its clip does. */
	seconds?:number;
	isWaiting?:boolean;
	isResumed?:boolean;
}

/** Seconds a move lasts where there is no model to play it. */
const MOVE_SECONDS = 2;

/** How fast a body turns to whom it emotes at (per second). */
const TURN_EASE = 10;
/** How fast a leaning body shifts up to its wall and back (per second). */
const LEAN_EASE = 4;

/**
 * The emotes a body shows, one on each part (`EmotesFeature` says which and for how long): each a layer of clips over
 * whatever the body is doing, the body turned to whom it is for, and the model shifted up to a wall it leans on (its
 * collider stays clear of it).
 */
export class EmoteMove extends PoseMove {
	/** What each part shows, and when its layer goes on from its enter clip. */
	private readonly _cues = new Map<EmotePart, EmoteCue & { next?:{ at:number; play:LayerClip }; fade:number }>();
	/** The layers still getting out of a pose, and until when. */
	private readonly _leaving = new Map<EmotePart, number>();
	/** How far the model is shifted from where it stands (m, world). */
	private readonly _shift = new THREE.Vector3();

	/** Whether the arms are taken. A nod leaves them free. */
	public override get busy():boolean {
		return [...this._cues.keys()].some((part) => part !== EmotePart.Head);
	}

	/** Whether this body has a clip of `row`'s. */
	public canShow(row:EmoteRow):boolean {
		return this.clipsOf(row).length > 0;
	}

	/** Shows `cue`, in place of what its part shows, and for how many seconds; 0 when the body cannot. */
	public play(cue:EmoteCue):number {
		const { row } = cue;
		const part = row.part ?? EmotePart.Arms;
		const clips = this.clipsOf(row);
		const main = (cue.isWaiting && row.waiting) || clips[Math.floor(Math.random() * clips.length)];
		if (!main) {
			return 0;
		}
		const length = this.lengthOf(main) || MOVE_SECONDS;
		const seconds = cue.seconds ?? length;
		if (part !== EmotePart.Head) {
			this.go.getComponent(Reading)?.stop();
		}
		if (part === EmotePart.Body) {
			this.go.getComponent(Seated)?.stand();
		}
		const only = row.only ?? PART_BONES[part];
		const play:LayerClip = { ...main, only, loop: seconds > length || !!cue.isWaiting };
		const enter = cue.isResumed ? 0 : this.lengthOf(row.enter);
		this._leaving.delete(part);
		this._cues.set(part, { ...cue, fade: main.fade ?? 0, ...enter > 0 ? { next: { at: this.go.world!.time + enter, play } } : {} });
		this.layer(part, enter > 0 ? { ...row.enter!, only } : play);
		return seconds;
	}

	/** Shows nothing on `part` any more, getting out of a held pose by its exit. */
	public stop(part:EmotePart):void {
		const cue = this._cues.get(part);
		if (!cue) {
			return;
		}
		this._cues.delete(part);
		const exit = this.lengthOf(cue.row.exit);
		if (exit > 0 || cue.fade > 0) {
			this._leaving.set(part, this.go.world!.time + (exit || cue.fade));
		}
		this.layer(part, exit > 0 ? { ...cue.row.exit!, only: cue.row.only ?? PART_BONES[part] } : undefined);
	}

	/** The body sets off: a pose of the whole of it ends. Whether it may walk yet, once it has got up. */
	public rise():boolean {
		this.end(EmotePart.Body);
		return this.go.world!.time >= (this._leaving.get(EmotePart.Body) ?? 0);
	}

	/** Every part's ends: it fights, is hit, or falls. */
	public drop():void {
		[...this._cues.keys()].forEach((part) => this.end(part));
	}

	/** Where the head turns: to whom it emotes at. */
	public look():THREE.Vector3 | null {
		const target = [...this._cues.values()].find((cue) => cue.target?.world)?.target;
		return target ? pointOn(target, 0.9) : null;
	}

	public override update(root:THREE.Object3D, alive:boolean, dt:number):void {
		if (!alive || this.go.getComponent(HurtFlash)?.active || this.go.getComponent(Guard)?.up || this.go.getComponent(Celebrating)?.enabled) {
			this.drop();
		}
		for (const [part, at] of this._leaving) {
			if (this.go.world!.time >= at) {
				this._leaving.delete(part);
				this.layer(part);
			}
		}
		for (const [part, cue] of this._cues) {
			if (cue.next && this.go.world!.time >= cue.next.at) {
				this.layer(part, cue.next.play);
				cue.next = undefined;
			}
		}
		this.turn(dt);
		this.lean(root, dt);
	}

	/** Turned the way its pose faces, else to whom it emotes at, while it stands. */
	private turn(dt:number):void {
		const t = this.go.transform;
		const at = [...this._cues].find(([part, cue]) => part !== EmotePart.Head && cue.target?.world)?.[1].target?.transform.position;
		const way = this._cues.get(EmotePart.Body)?.facing ?? (at && { x: at.x - t.position.x, z: at.z - t.position.z });
		if (way && Math.hypot(way.x, way.z) > 0.05 && !isWalking(this.go) && !this.go.getComponent(Seated)?.held) {
			t.yaw = lerpAngle(t.yaw, yawToward(way.x, way.z), Math.min(1, dt * TURN_EASE));
		}
	}

	/** The model up against its wall, as near as its row says, and back. */
	private lean(root:THREE.Object3D, dt:number):void {
		const cue = this._cues.get(EmotePart.Body);
		const way = cue?.row.side && wayOf(cue.row.side, cue.facing ?? yawToForward(this.go.transform.yaw));
		const far = WALL_CLEARANCE - (cue?.row.gap ?? WALL_CLEARANCE);
		this._shift.lerp(new THREE.Vector3((way?.x ?? 0) * far, 0, (way?.z ?? 0) * far), Math.min(1, dt * LEAN_EASE));
		if (this._shift.lengthSq() > 1e-6) {
			this.body.step(root, this._shift);
		}
	}

	/** Ends `part`, the director told too. */
	private end(part:EmotePart):void {
		if (this._cues.has(part)) {
			this.go.world?.emoteOver(this.go, part);
			this.stop(part);
		}
	}

	private layer(part:EmotePart, play?:LayerClip):void {
		this.go.getComponent(Animator)?.setLayer(part, play);
	}

	private clipsOf(row:EmoteRow):readonly EmoteClip[] {
		const root = this.go.getComponent(MeshRenderer)?.mesh;
		return root ? row.clips.filter(({ clip }) => toonClip(root, clip)) : row.clips;
	}

	/** Seconds `clip` plays; 0 with none, or no model to play it. */
	private lengthOf(clip:EmoteClip | undefined):number {
		const root = this.go.getComponent(MeshRenderer)?.mesh;
		const whole = clip && root ? toonClip(root, clip.clip)?.duration : undefined;
		return clip && whole !== undefined ? Math.max(0, Math.min(clip.to ?? whole, whole) - (clip.from ?? 0)) / (clip.rate ?? 1) : 0;
	}
}
