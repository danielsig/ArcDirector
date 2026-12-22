function isTypingTarget(target:EventTarget | undefined):boolean {
	if (!(target instanceof HTMLElement)) {
		return false;
	}
	if (
		target instanceof HTMLInputElement
		|| target instanceof HTMLTextAreaElement
		|| target instanceof HTMLSelectElement
	) {
		return true;
	}
	if (target.isContentEditable) {
		return true;
	}
	return target.closest('input, textarea, select, [contenteditable="true"]') !== null;
}

/** The key name of the left mouse button, for {@link Input.key} and {@link Input.pressed}. */
export const MOUSE_LEFT = 'MouseLeft';
/** The key name of a quick tap of a finger on the canvas, for {@link Input.pressed}. It moves the mouse to where it landed. */
export const TOUCH_TAP = 'TouchTap';

/** A pad's buttons by key name, in the standard layout's order (`Gamepad.buttons`): `PadA` is the bottom face button, `PadLT` the left trigger. */
export const PAD_BUTTONS = ['PadA', 'PadB', 'PadX', 'PadY', 'PadLB', 'PadRB', 'PadLT', 'PadRT', 'PadBack', 'PadStart', 'PadLS', 'PadRS', 'PadUp', 'PadDown', 'PadLeft', 'PadRight', 'PadHome'] as const;
/** A pad's sticks, in the standard layout's order (`Gamepad.axes`), for {@link Input.axis}. */
export const PAD_AXES = ['PadLeftX', 'PadLeftY', 'PadRightX', 'PadRightY'] as const;
export type PadAxis = (typeof PAD_AXES)[number];

/** How far a stick goes over before it counts: a resting stick drifts. */
const DEAD_ZONE = 0.15;

/** A finger that travels further than this (px) or stays down longer (ms) is no tap. */
const TAP_SLOP = 10;
const TAP_MS = 350;
/** How long the page holds a detached canvas's pointer lock for the next canvas to take (ms). */
const LOCK_HANDOVER_MS = 1000;

type Finger = { x:number; y:number; travel:number; downAt:number };

/**
 * Keyboard, mouse, fingers and pointer lock for the game's canvas, on `world.input`. `Game` attaches it to its
 * canvas, clears the per-frame fields after every frame, and detaches it on `dispose`. Keys typed into a text
 * field never reach it. Keys are `KeyboardEvent.code` (`KeyW`, `Space`, `Digit1`), plus {@link MOUSE_LEFT} for
 * the left button on the locked canvas, {@link TOUCH_TAP} for a finger's tap and {@link PAD_BUTTONS} for a pad's
 * buttons; a pad's sticks are read with {@link axis}. Every pad plugged in counts as one.
 */
export class Input {
	/** Keys held now. */
	public readonly keys = new Set<string>();
	/** Mouse over the canvas in normalized device coordinates (-1..1, +Y up). Frozen while the pointer is locked. */
	public mouseNdcX = 0;
	public mouseNdcY = 0;
	public pointerLocked = false;
	/** Fingers are the way to play: no mouse or trackpad is attached. With one attached, fingers do nothing of their own, touch screen or not. */
	public touch = false;
	/** Mouse movement while the pointer is locked, or fingers dragging on the canvas (two: their middle), this frame. */
	public lookDeltaX = 0;
	public lookDeltaY = 0;
	/** Wheel over the canvas, this frame. */
	public wheelDelta = 0;
	/** How much further apart two fingers on the canvas went this frame, as a ratio. */
	public pinch = 1;
	/** How far two fingers on the canvas turned this frame, in radians, clockwise on screen. */
	public twist = 0;
	/** An on-screen stick the host draws: -1..1, +Y up. It stays where it is put. */
	public stickX = 0;
	public stickY = 0;
	/** Keys whose browser default (page scroll, focus moves, Quick Find) is suppressed. */
	public captures:(code:string)=>boolean = () => false;
	private readonly _justDown = new Set<string>();
	private readonly _justUp = new Set<string>();
	/** The pads' buttons held, as of their last reading ({@link readPads}). */
	private readonly _padKeys = new Set<string>();
	/** Each pad stick's tilt, past its dead zone, +Y up. */
	private readonly _axes = new Map<PadAxis, number>();
	private readonly _fingers = new Map<number, Finger>();
	/** Whether a mouse or trackpad is attached; it follows them coming and going. */
	private _mouse:MediaQueryList | undefined;
	private _canvas:HTMLCanvasElement | undefined;

	/** Held now. */
	public key(code:string):boolean {
		return this.keys.has(code);
	}

	/** Went down this frame. */
	public pressed(code:string):boolean {
		return this._justDown.has(code);
	}

	/** Went up this frame. */
	public released(code:string):boolean {
		return this._justUp.has(code);
	}

	/** How far pad stick `name` is tilted, -1..1, +Y up: 0 within its dead zone, the rest of the way scaled to the rim. */
	public axis(name:PadAxis):number {
		return this._axes.get(name) ?? 0;
	}

	/**
	 * The pads' buttons and sticks as `pads` read now (`navigator.getGamepads()`, which `Game` reads each frame): a button
	 * that went down or up since the last reading is pressed or released this frame, the stick of the pad tilted furthest wins.
	 */
	public readPads(pads:readonly (Gamepad | null)[]):void {
		const down = new Set<string>();
		this._axes.clear();
		for (const pad of pads) {
			pad?.buttons.forEach((button, i) => {
				if (button.pressed && PAD_BUTTONS[i]) {
					down.add(PAD_BUTTONS[i]);
				}
			});
			pad?.axes.forEach((raw, i) => {
				const name = PAD_AXES[i];
				const tilt = Math.sign(raw) * Math.max(0, (Math.abs(raw) - DEAD_ZONE) / (1 - DEAD_ZONE)) * (i % 2 === 1 ? -1 : 1);
				if (name && Math.abs(tilt) > Math.abs(this.axis(name))) {
					this._axes.set(name, tilt);
				}
			});
		}
		for (const code of down) {
			if (!this._padKeys.has(code)) {
				this._justDown.add(code);
				this.keys.add(code);
			}
		}
		for (const code of this._padKeys) {
			if (!down.has(code)) {
				this._justUp.add(code);
				this.keys.delete(code);
			}
		}
		this._padKeys.clear();
		down.forEach((code) => this._padKeys.add(code));
	}

	/** Presses `code` for this frame, as an on-screen button does. */
	public press(code:string):void {
		this._justDown.add(code);
	}

	/** Locks the pointer. Fingers have nothing to lock. */
	public requestLock():void {
		if (!this.touch) {
			void this._canvas?.requestPointerLock();
		}
	}

	/** Lets the pointer go, if this canvas holds it. */
	public releaseLock():void {
		if (this._canvas && document.pointerLockElement === this._canvas) {
			document.exitPointerLock();
		}
	}

	/** Takes over the pointer lock a detached canvas left with the page ({@link handOverLock}), if the page still holds it. */
	public takeLock():void {
		if (this._canvas && document.body && document.pointerLockElement === document.body) {
			this._canvas.focus();
			this.requestLock();
		}
	}

	/** Leaves the canvas's pointer lock with the page for {@link takeLock}: a canvas that leaves the page loses it. */
	private handOverLock():void {
		if (this._canvas && document.pointerLockElement === this._canvas) {
			void document.body.requestPointerLock();
			setTimeout(() => {
				if (document.pointerLockElement === document.body) {
					document.exitPointerLock();
				}
			}, LOCK_HANDOVER_MS);
		}
	}

	/** Clears this frame's deltas, presses and releases. */
	public endFrame():void {
		this.lookDeltaX = 0;
		this.lookDeltaY = 0;
		this.wheelDelta = 0;
		this.pinch = 1;
		this.twist = 0;
		this._justDown.clear();
		this._justUp.clear();
	}

	public attach(canvas:HTMLCanvasElement):void {
		this.unbind();
		this._canvas = canvas;
		this._mouse = window.matchMedia?.('(any-pointer: fine)') ?? undefined;
		this._mouse?.addEventListener('change', this._syncTouch);
		this._syncTouch();
		canvas.style.touchAction = 'none';
		canvas.addEventListener('pointerdown', this._onPointerDown);
		canvas.addEventListener('pointermove', this._onPointerMove);
		canvas.addEventListener('pointerup', this._onPointerUp);
		canvas.addEventListener('pointercancel', this._onPointerCancel);
		window.addEventListener('keydown', this._onKeyDown);
		window.addEventListener('keyup', this._onKeyUp);
		window.addEventListener('mousemove', this._onMouseMove);
		window.addEventListener('mousedown', this._onMouseDown);
		window.addEventListener('mouseup', this._onMouseUp);
		window.addEventListener('blur', this._onBlur);
		document.addEventListener('pointerlockchange', this._onPointerLockChange);
		canvas.addEventListener('wheel', this._onWheel, { passive: false });
	}

	/** Lets go of the canvas, leaving its pointer lock with the page for the next canvas ({@link takeLock}). */
	public detach():void {
		this.handOverLock();
		this.unbind();
	}

	private unbind():void {
		const canvas = this._canvas;
		if (!canvas) {
			return;
		}
		this._mouse?.removeEventListener('change', this._syncTouch);
		this._mouse = undefined;
		canvas.removeEventListener('pointerdown', this._onPointerDown);
		canvas.removeEventListener('pointermove', this._onPointerMove);
		canvas.removeEventListener('pointerup', this._onPointerUp);
		canvas.removeEventListener('pointercancel', this._onPointerCancel);
		window.removeEventListener('keydown', this._onKeyDown);
		window.removeEventListener('keyup', this._onKeyUp);
		window.removeEventListener('mousemove', this._onMouseMove);
		window.removeEventListener('mousedown', this._onMouseDown);
		window.removeEventListener('mouseup', this._onMouseUp);
		window.removeEventListener('blur', this._onBlur);
		document.removeEventListener('pointerlockchange', this._onPointerLockChange);
		canvas.removeEventListener('wheel', this._onWheel);
		this._canvas = undefined;
		this.pointerLocked = false;
		this.keys.clear();
		this._fingers.clear();
		this._padKeys.clear();
		this._axes.clear();
		this.stickX = 0;
		this.stickY = 0;
		this.endFrame();
	}

	private readonly _onKeyDown = (e:KeyboardEvent):void => {
		if (isTypingTarget(e.target ?? undefined)) {
			return;
		}
		if (!e.repeat) {
			this._justDown.add(e.code);
		}
		this.keys.add(e.code);
		if (this.captures(e.code)) {
			e.preventDefault();
		}
	};

	private readonly _onKeyUp = (e:KeyboardEvent):void => {
		if (this.keys.delete(e.code)) {
			this._justUp.add(e.code);
		}
	};

	private readonly _onMouseMove = (e:MouseEvent):void => {
		if (this.pointerLocked) {
			this.lookDeltaX += e.movementX;
			this.lookDeltaY += e.movementY;
			return;
		}
		this.moveMouse(e.clientX, e.clientY);
	};

	private moveMouse(clientX:number, clientY:number):void {
		const canvas = this._canvas;
		if (!canvas) {
			return;
		}
		const rect = canvas.getBoundingClientRect();
		const w = rect.width || 1;
		const h = rect.height || 1;
		this.mouseNdcX = ((clientX - rect.left) / w) * 2 - 1;
		this.mouseNdcY = -((clientY - rect.top) / h) * 2 + 1;
	}

	private readonly _syncTouch = ():void => {
		this.touch = this._mouse ? !this._mouse.matches : false;
		this._fingers.clear();
	};

	private readonly _onPointerDown = (e:PointerEvent):void => {
		if (!this.touch || e.pointerType !== 'touch') {
			return;
		}
		// A second finger makes it a gesture: neither is a tap any more.
		const alone = this._fingers.size === 0;
		for (const finger of this._fingers.values()) {
			finger.travel = Infinity;
		}
		this._fingers.set(e.pointerId, { x: e.clientX, y: e.clientY, travel: alone ? 0 : Infinity, downAt: e.timeStamp });
	};

	private readonly _onPointerMove = (e:PointerEvent):void => {
		const finger = this._fingers.get(e.pointerId);
		if (!finger) {
			return;
		}
		const dx = e.clientX - finger.x;
		const dy = e.clientY - finger.y;
		const other = [...this._fingers.values()].find((f) => f !== finger);
		if (other) {
			const fromX = finger.x - other.x;
			const fromY = finger.y - other.y;
			const toX = e.clientX - other.x;
			const toY = e.clientY - other.y;
			this.pinch *= Math.hypot(toX, toY) / Math.max(1, Math.hypot(fromX, fromY));
			this.twist += Math.atan2(fromX * toY - fromY * toX, fromX * toX + fromY * toY);
		}
		// With two fingers down, the drag is their middle's: half of what one of them moved.
		const share = other ? 0.5 : 1;
		this.lookDeltaX += dx * share;
		this.lookDeltaY += dy * share;
		finger.x = e.clientX;
		finger.y = e.clientY;
		finger.travel += Math.hypot(dx, dy);
	};

	private readonly _onPointerUp = (e:PointerEvent):void => {
		const finger = this._fingers.get(e.pointerId);
		this._fingers.delete(e.pointerId);
		if (finger && finger.travel < TAP_SLOP && e.timeStamp - finger.downAt < TAP_MS) {
			this.moveMouse(e.clientX, e.clientY);
			this.press(TOUCH_TAP);
		}
	};

	private readonly _onPointerCancel = (e:PointerEvent):void => {
		this._fingers.delete(e.pointerId);
	};

	private readonly _onWheel = (e:WheelEvent):void => {
		e.preventDefault();
		this.wheelDelta += e.deltaY;
	};

	private readonly _onMouseDown = (e:MouseEvent):void => {
		if (e.button !== 0 || !this.pointerLocked || document.activeElement !== this._canvas) {
			return;
		}
		this._justDown.add(MOUSE_LEFT);
		this.keys.add(MOUSE_LEFT);
		e.preventDefault();
	};

	private readonly _onMouseUp = (e:MouseEvent):void => {
		if (e.button === 0 && this.keys.delete(MOUSE_LEFT)) {
			this._justUp.add(MOUSE_LEFT);
		}
	};

	private readonly _onPointerLockChange = ():void => {
		this.pointerLocked = document.pointerLockElement === this._canvas;
		if (!this.pointerLocked) {
			this.lookDeltaX = 0;
			this.lookDeltaY = 0;
		}
	};

	private readonly _onBlur = ():void => {
		this.keys.clear();
		this._padKeys.clear();
		this._fingers.clear();
	};
}
