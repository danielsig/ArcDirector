import { lsDel, lsGet, lsSet } from '../prefs';

const KEY = 'arc-director.sayHistory';
/** Lines the history keeps. */
const KEPT = 20;

/** The lines sent from the say box, oldest first. */
export function readSayHistory():string[] {
	try {
		const raw = JSON.parse(lsGet(KEY) ?? '[]');
		return Array.isArray(raw) ? raw.filter((s):s is string => typeof s === 'string' && s.length > 0).slice(-KEPT) : [];
	}
	catch {
		return [];
	}
}

/** Adds `text` to the history unless it is already the last line, and returns the history. */
export function rememberSaid(text:string):string[] {
	const rows = readSayHistory();
	if (rows.at(-1) === text) {
		return rows;
	}
	const next = [...rows, text].slice(-KEPT);
	lsSet(KEY, JSON.stringify(next));
	return next;
}

export function clearSayHistory():void {
	lsDel(KEY);
}
