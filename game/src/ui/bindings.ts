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

/** Keys that work in every scene. The console key's glyph depends on the layout. */
export function universalKeys(consoleKey:string):SceneKey[] {
	return [
		{ key: 'WASD / Arrow Keys', action: 'Move' },
		{ key: 'Shift (Camera Mode)', action: 'Move Faster' },
		{ key: 'Enter', action: 'Toggle Prompt' },
		{ key: 'C', action: 'Toggle Chat' },
		{ key: 'M (hold)', action: 'Speak Aloud' },
		{ key: consoleKey, action: 'Toggle AI Log' },
		{ key: 'P', action: 'Toggle Music Player' },
		{ key: 'O', action: 'Restart Scene' },
		{ key: '1-8', action: 'Select Item' },
		{ key: 'G', action: 'Drop Item' },
		{ key: 'Esc', action: 'Close' },
	];
}
