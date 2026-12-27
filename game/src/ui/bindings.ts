import type { SceneKey } from '../scenes/scene';

type LayoutKeyboard = {
	getLayoutMap?:()=>Promise<{ get(code:string):string | undefined }>;
};

/**
 * Mark printed on the physical Backquote key (AI log).
 * The layout map reports the unshifted character (` on a US keyboard, ^ on a German one).
 * The other glyph on that key is the one players name: ~ and °.
 */
const BACKQUOTE_MARK:{ [key:string]:string } = {
	'`': '~',
	'^': '°',
};

export function backquoteGlyph(unshifted:string | null | undefined):string {
	if (!unshifted || unshifted === 'Dead') {
		return '~';
	}
	return BACKQUOTE_MARK[unshifted] ?? unshifted;
}

export async function readBackquoteGlyph():Promise<string> {
	const keyboard = (navigator as Navigator & { keyboard?:LayoutKeyboard }).keyboard;
	if (!keyboard?.getLayoutMap) {
		return '~';
	}
	try {
		const layout = await keyboard.getLayoutMap();
		return backquoteGlyph(layout.get('Backquote'));
	}
	catch {
		return '~';
	}
}

/**
 * The key that opens the say box and sends what is typed, and, held with nothing typed, speaks into the microphone: the
 * one key a player reaches for to talk, typed or aloud. Released within `tapMs` it was a tap.
 */
export const TALK_KEY = { codes: ['Enter', 'NumpadEnter'], name: 'Enter', tapMs: 280 } as const;

/** Whether `code` is one of {@link TALK_KEY}'s. */
export function isTalkKey(code:string):boolean {
	return (TALK_KEY.codes as readonly string[]).includes(code);
}

/** Keys that work in every scene. The console key's glyph depends on the layout. */
export function universalKeys(consoleKey:string):SceneKey[] {
	return [
		{ key: 'WASD / Arrow Keys', action: 'Move' },
		{ key: 'Shift (Camera Mode)', action: 'Move Faster' },
		{ key: TALK_KEY.name, action: 'Toggle Prompt' },
		{ key: 'C', action: 'Toggle Chat' },
		{ key: `${TALK_KEY.name} (hold, nothing typed)`, action: 'Speak Aloud' },
		{ key: consoleKey, action: 'Toggle AI Log' },
		{ key: 'P', action: 'Toggle Music Player' },
		{ key: 'O', action: 'Restart Scene' },
		{ key: '1-8', action: 'Select Item' },
		{ key: 'G', action: 'Drop Item' },
		{ key: 'Esc', action: 'Close' },
	];
}
