import { Animator, MeshRenderer, toonClip, Rigidbody, type GameObject } from '@arc-director/kindling';
import * as THREE from 'three';
import { Appearance, Celebrating, SpeechBubble, Vitals, isWalking } from '../engine/components';
import { Order } from '../engine/order';
import { characterModel } from '../render/character-models';
import { BodyAnimation } from './BodyAnimation';
import { CharacterPose } from './CharacterPose';
import { HeldProps } from './HeldProps';
import { Seated } from './Seated';

/**
 * Speed (m/s) at which `walk` plays at rate 1. Playback rate is `speed / WALK_PACE`, so a smaller
 * pace plays the walk faster. Footsteps use the same number: see {@link WALK_STRIDE}.
 */
export const WALK_PACE = 1.2;
/**
 * Meters between foot plants. `walk` is 7/3 s and plants four times, so one plant every 7/12 s at
 * rate 1; the gap is that time times {@link WALK_PACE}. The first plant of a fresh clip is halfway.
 */
export const WALK_STRIDE = (7 / 12) * WALK_PACE;
/** Standing clips: each plays through once, then another, picked at random, fades in. Hands stay free of the body, so held gear does not clip. */
const IDLES = ['standing_relax', 'look_around'];
/** Leaning on a table: the stillest of them, so the forearms and the cup stay where they lie. */
const AT_TABLE = 'standing_relax';
/** Feminine models also stand legs together (`idle`) and, with nothing in hand, hands on hips. */
const HANDS_ON_HIPS = 'wait';
const FEMININE_IDLES = [...IDLES, 'idle', HANDS_ON_HIPS];
/** A sleeper: the stillest standing clip, slowed to a breath. */
const ASLEEP = { clip: 'standing_relax', rate: 0.25 };

/** Ways to drop dead, one picked at random per death; each ends lying down and holds there. */
const DEATHS = ['fall', 'defeat_03'];

/**
 * Attack verbs with a move: the clip, where in it to start and stop (seconds), and the moment the
 * blow lands, which is timed to the end of the attack's wind-up.
 */
const STRIKES:{ [id:string]:{ clip:string; from:number; hit:number; to:number } } = {
	// Heavy knights: the two-handed chop (Tripo's `slash` is the same clip).
	cleave: { clip: 'chop', from: 0.7, hit: 2.05, to: 3.4 },
};

/**
 * A hand gesture over the clip when a line starts: a wave for greetings, from the waist up with the talking gesture's
 * legs under it, else a hand held out.
 */
const GREETING = /^\W*(hello|hi|hey|greetings|well met|good (morning|day|evening)|welcome)\b/i;
const GESTURES = {
	greet: { clip: 'greet_01', from: 0, to: 2, only: 'Spine', rest: 'agree' },
	talk: { clip: 'agree', from: 0, to: 2.4 },
};

/**
 * Picks the 3D character's clip from what it is doing: down (one of {@link DEATHS}), hurt, moving, or standing (one of
 * {@link IDLES} after another). Moving plays `walk` at a rate that follows speed (about 2.8× at
 * full speed); a new line of speech adds a
 * gesture, an attack its move. Giving, taking and looking are {@link CharacterPose}'s.
 */
export class CharacterAnimation extends BodyAnimation {
	public static override order = Order.hurt + 1;

	/** When the line last gestured at began (`SpeechBubble.timestamp`), and when (`world.time`) its gesture is over. */
	private _gestured = 0;
	private _gestureUntil = 0;
	/** The standing clip, and when (`world.time`) it has played through; 0 while not standing. */
	private _idle = '';
	private _idleUntil = 0;
	/** How this character fell, while dead; '' while alive. */
	private _death = '';

	/**
	 * Starts the move for fight `verb` so it lands `windUp` seconds from now: a clip, a bow drawn at
	 * `target` for `shoot`, a sword move (stab, slice), or a spell cast at `target` (hex, smite,
	 * heal). Verbs without one do nothing.
	 */
	public override strike(verb:string, windUp:number, target?:GameObject):void {
		const pose = this.gameObject.getComponent(CharacterPose);
		pose?.emote.drop();
		if (verb === 'shoot' && target) {
			pose?.bow.shoot(target, windUp);
			return;
		}
		if (pose?.sword.swing(verb, windUp, target ?? null) || (target && pose?.spell.cast(verb, windUp, target))) {
			return;
		}
		const move = STRIKES[verb];
		if (!move) {
			return;
		}
		const rate = (move.hit - move.from) / Math.max(windUp, 0.1);
		this.gameObject.getComponent(Animator)?.playOnce(move.clip, { from: move.from, to: move.to, rate });
		pose?.clipStrike.play(verb, windUp, (move.to - move.from) / rate);
	}

	public override update(dt:number):void {
		const animator = this.gameObject.getComponent(Animator);
		if (!animator) {
			return;
		}
		const speed = this.gameObject.getComponent(Rigidbody)?.speed ?? 0;
		const pose = this.gameObject.getComponent(Appearance)?.clip ?? 'auto';
		const hurt = this.showHurt();
		const root = this.gameObject.getComponent(MeshRenderer)?.mesh;
		let clip = '';
		let loop = true;
		let rate = 1;
		const dead = (this.gameObject.getComponent(Vitals)?.hp ?? 1) <= 0;
		this._death = dead ? this._death || DEATHS[Math.floor(Math.random() * DEATHS.length)]! : '';
		if (dead) {
			clip = this._death;
			loop = false;
		}
		else if (hurt) {
			clip = 'hit_to_body_01';
			loop = false;
		}
		else if (this.gameObject.getComponent(Celebrating)?.enabled) {
			clip = this.gameObject.getComponent(Celebrating)!.style;
		}
		else if (this.gameObject.getComponent(Seated)?.asleep) {
			clip = ASLEEP.clip;
			rate = ASLEEP.rate;
		}
		else if (isWalking(this.gameObject) || pose === 'walk') {
			clip = 'walk';
			rate = Math.max(speed, 1) / WALK_PACE;
		}
		const standing = !clip;
		animator.loop = loop;
		animator.clip = standing ? this.idle(root) : clip;
		animator.speed = rate;
		if (!standing) {
			this._idleUntil = 0;
		}
		this.gesture(animator, standing);
	}

	/**
	 * The standing clip: a fresh pick from {@link IDLES} on standing still, and each time the last one
	 * has played through (or at once when hands on hips would put them through something held); {@link AT_TABLE} at a table.
	 */
	private idle(root:THREE.Object3D | null | undefined):string {
		if (this.gameObject.getComponent(Seated)?.table) {
			this._idleUntil = 0;
			this._idle = AT_TABLE;
			return AT_TABLE;
		}
		const held = this.gameObject.getComponent(HeldProps);
		const holding = !!(held?.prop('left') ?? held?.prop('right'));
		if (this.gameObject.world!.time >= this._idleUntil || (holding && this._idle === HANDS_ON_HIPS)) {
			const feminine = characterModel(root?.userData.meshID as string)?.feminine;
			const others = (feminine ? FEMININE_IDLES : IDLES).filter((c) => c !== this._idle && !(holding && c === HANDS_ON_HIPS));
			this._idle = others[Math.floor(Math.random() * others.length)]!;
			this._idleUntil = this.gameObject.world!.time + ((root && toonClip(root, this._idle)?.duration) || 10);
		}
		return this._idle;
	}

	/** Once per new line, while standing: a wave or a hand held out. */
	private gesture(animator:Animator, standing:boolean):void {
		const bubble = this.gameObject.getComponent(SpeechBubble);
		if (!bubble || bubble.timestamp === this._gestured) {
			return;
		}
		this._gestured = bubble.timestamp;
		if (standing && bubble.text) {
			const { clip, ...move } = GREETING.test(bubble.text) ? GESTURES.greet : GESTURES.talk;
			animator.playOnce(clip, move);
			this._gestureUntil = this.gameObject.world!.time + move.to - move.from;
		}
	}

	/** Whether a line's gesture has the arms now. */
	public get isGesturing():boolean {
		return (this.gameObject.world?.time ?? 0) < this._gestureUntil;
	}
}
