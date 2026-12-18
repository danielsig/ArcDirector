import { Component } from '@arc-director/kindling';
import type { DemoWorld } from './demo-world';
import { Order } from './order';
import { bubbleShows, type Overheads } from './patch-hud';
import type { HudChatLine, HudModel } from '../ui/hud-model';
import { findObject } from '../director/names';
import { focusRing, type FocusRingLook } from '../render/focus-ring';
import { shootPortrait } from '../render/portrait';

/** The ring under the focused line's speaker, and under whom it was said to; the chat window marks them alike. */
const SPEAKER_RING:FocusRingLook = { color: '#f2c14e', radius: 0.6, dashed: false };
const PARTNER_RING:FocusRingLook = { color: '#8fd0ff', radius: 0.55, dashed: true };

/**
 * What the chat window lists, kept while it is open: as it opens, every line of whoever is in view (whose bubble a line
 * would show in now), and then each new line said in view. Shutting it clears the list. The arrow keys step through
 * it, a ring on the ground marking the speaker of the focused line and another whom it was said to, and it takes a head
 * shot of each character it names.
 */
export class ChatWindow extends Component {
	public static override order = Order.hud;
	public model!:HudModel;
	/** The scene's overheads, which decide where a bubble shows. */
	public overheads!:Overheads;
	/** The newest line of the chat log this window has looked at. */
	private _seen:HudChatLine | undefined;
	private _focused:HudChatLine | undefined;
	private _isOpen = false;

	public override awake():void {
		this.model.portraits = {};
	}

	public override lateUpdate():void {
		const world = this.gameObject.world;
		const view = world?.renderer;
		if (!world || !view) {
			return;
		}
		const hud = this.model;
		const isOpen = hud.chatOpen && !hud.agent;
		world.chatTakesArrows = isOpen && !hud.sayOpen;
		if (!isOpen) {
			this.close();
			return;
		}
		if (!this._isOpen || hud.chat.at(-1) !== this._seen) {
			const shows = bubbleShows(world, view, this.overheads);
			const inView = (id:string | undefined):boolean => {
				const go = id ? findObject(world, id) : undefined;
				return !!go && shows(go);
			};
			const shown = this._isOpen ? this.unseen().filter((line) => inView(line.speaker)) : this.ofThoseInView(inView);
			hud.chatShown.push(...shown);
			this._seen = hud.chat.at(-1);
		}
		this._isOpen = true;
		if (world.chatTakesArrows) {
			this.stepFocus(world);
		}
		this.markFocus(world);
		this.shootOnePortrait(world);
	}

	/** Every line of the log said by or to anyone in view. */
	private ofThoseInView(inView:(id:string | undefined)=>boolean):HudChatLine[] {
		const chat = this.model.chat;
		const present = new Set(chat.flatMap((line) => [line.speaker, line.to]).filter(inView));
		return chat.filter((line) => present.has(line.speaker) || present.has(line.to));
	}

	/** The lines of the log said since it last looked. */
	private unseen():HudChatLine[] {
		const chat = this.model.chat;
		return chat.slice(this._seen ? chat.lastIndexOf(this._seen) + 1 : 0);
	}

	private close():void {
		const hud = this.model;
		this._isOpen = false;
		this._seen = undefined;
		this._focused = undefined;
		if (hud.chatShown.length) {
			hud.chatShown.length = 0;
		}
		if (hud.chatFocus !== -1) {
			hud.chatFocus = -1;
		}
	}

	/** Up steps to the line before (from none, to the newest), down to the line after (past the newest, to none). */
	private stepFocus(world:DemoWorld):void {
		const hud = this.model;
		const last = hud.chatShown.length - 1;
		if (world.input.pressed('ArrowUp')) {
			hud.chatFocus = hud.chatFocus < 0 ? last : Math.max(0, hud.chatFocus - 1);
		}
		if (world.input.pressed('ArrowDown') && hud.chatFocus >= 0) {
			hud.chatFocus = hud.chatFocus >= last ? -1 : hud.chatFocus + 1;
		}
	}

	/** Rings the focused line's speaker and whom it was said to, each for as long as that line keeps the focus. */
	private markFocus(world:DemoWorld):void {
		const line = this.model.chatShown[this.model.chatFocus];
		if (line === this._focused) {
			return;
		}
		this._focused = line;
		if (!line) {
			return;
		}
		const ring = (id:string | undefined, look:FocusRingLook):void => {
			const go = id ? findObject(world, id) : undefined;
			if (go) {
				focusRing(world.native, look, () => (this._focused === line && go.world === this.gameObject.world ? go.transform.position : undefined));
			}
		};
		ring(line.speaker, SPEAKER_RING);
		ring(line.to, PARTNER_RING);
	}

	/** A head shot of the first character the list names that has none yet, one a frame, as each is a picture drawn. */
	private shootOnePortrait(world:DemoWorld):void {
		const portraits = this.model.portraits;
		for (const line of this.model.chatShown) {
			for (const id of [line.speaker, line.to]) {
				if (!id || id in portraits) {
					continue;
				}
				const go = findObject(world, id);
				const picture = go && world.renderer && shootPortrait(world.renderer, go);
				if (picture) {
					portraits[id] = picture;
					return;
				}
			}
		}
	}
}
