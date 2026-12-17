import { distanceXZ, type GameObject } from '@arc-director/kindling';
import { Feature, isByCharacter, type Character, type RunnerCall } from 'arc-director';
import { defined } from 'arc-director/utils';
import { CharacterPose } from '../characters/CharacterPose';
import { approachSpot, Seated } from '../characters/Seated';
import { MarketplaceNPC } from '../engine/components';
import type { GameHost } from './adapter';
import { fightRole } from './fight';
import { nearestFree, restOn } from './game-verbs';
import type { CharacterCtx } from './game-types';

type Call = RunnerCall<CharacterCtx, Character<CharacterCtx>>;

export interface SitDownOptions {
	/** The verbs whose steps are sat through: `wait`. */
	on?:readonly string[];
	/** How far off a free seat may be, walked (m). */
	within?:number;
	/** The shortest step worth sitting through, game seconds: its `seconds` arg. */
	minSeconds?:number;
	/** Whether the character running `call` sits on `seat`. Default {@link isAtLeisure}. */
	when?:(call:Call, seat:GameObject)=>boolean;
}

/**
 * Whether the character running `call` is free to sit down: on its feet, keeping no stall or gate, not someone who
 * fights, and not busy with a pose of its own (kneeling at work, sitting on the ground).
 */
export function isAtLeisure(host:GameHost, call:Call):boolean {
	const body = call.ctx.character;
	const seated = body.getComponent(Seated);
	const post = body.getComponent(MarketplaceNPC)?.kind;
	return !!seated && !seated.held && post !== 'vendor' && post !== 'guard' && !fightRole(host, body) && !body.getComponent(CharacterPose)?.emote.busy;
}

/**
 * Characters sit rather than stand: one that starts a step of a verb in `on` (a wait) long enough to be worth it, with
 * a free seat (a chair, a stool, a bench) a short walk off, goes and sits on it while the step runs, if `when` agrees,
 * and gets up when it walks on.
 */
export class SitDownFeature extends Feature<CharacterCtx> {
	private _options:Required<SitDownOptions>;
	private readonly _host:GameHost;

	constructor(host:GameHost, options:SitDownOptions = {}) {
		super();
		this._host = host;
		this._options = { on: ['wait'], within: 4, minSeconds: 20, when: (call) => isAtLeisure(host, call), ...defined(options) };
	}

	public configure(options:SitDownOptions):this {
		this._options = { ...this._options, ...defined(options) };
		return this;
	}

	public override hostVerbStarted(call:RunnerCall<CharacterCtx>):void {
		const { on, within, minSeconds, when } = this._options;
		const seconds = call.args.seconds;
		if (!on.includes(call.verb) || typeof seconds !== 'number' || seconds < minSeconds || !isByCharacter(call)) {
			return;
		}
		const body = call.ctx.character;
		const seat = nearestFree(body, 'chair', (go) => distanceXZ(body, go) <= within && when(call, go));
		if (seat && approachSpot(seat, body, within)) {
			void restOn(this._host, call, seat);
		}
	}
}
