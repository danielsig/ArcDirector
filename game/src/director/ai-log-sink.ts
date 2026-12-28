import type { AiLogPost, AiLogRow, AiLogRun } from '@arc-director/control';
import type { DirectorLog } from 'arc-director';
import { readURLSession } from '../engine/url-view';
import type { HudAiLogEntry } from '../ui/hud-model';
import type { GameHost } from './adapter';

const AI_LOG_CAP = 250;

/** The last post to the dev server, so rows land in order. */
let posting = Promise.resolve();

/** A new run of the AI log, starting now: the dev server stores each run's rows in a file of its own (`vite-ai-log.ts`). */
export function aiLogRun(scene:string):AiLogRun {
	return { session: readURLSession(), scene, started: new Date().toISOString() };
}

/** A row as the control hub and the stored log give it: the map image as a flag. */
export function aiLogRow(entry:HudAiLogEntry):AiLogRow {
	const row:AiLogRow = { seq: entry.seq, name: entry.name, message: entry.message };
	if (entry.image) row.image = true;
	if (entry.error) row.error = true;
	return row;
}

function store(post:AiLogPost):void {
	const body = JSON.stringify(post);
	posting = posting.then(() => fetch('/__ai-log', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body,
	})).then(() => undefined, () => undefined);
}

/**
 * A run of the AI log named `scene` that only the dev server keeps, with nothing on show: a bench's. Hand it each entry
 * of a director's `onLog`; it stores them as {@link pushLog} does.
 */
export function storedLog(scene:string):(entry:DirectorLog)=>void {
	const run = aiLogRun(scene);
	let seq = 0;
	return (entry) => {
		if (entry.isQuestion) {
			return;
		}
		seq += 1;
		store({ run, row: aiLogRow({ ...entry, seq }), schema: entry.schema });
	};
}

export function pushLog(
	host:GameHost,
	name:string,
	message:string,
	extra:{ image?:string; error?:boolean; isQuestion?:boolean; schema?:{ [key:string]:unknown } } = {},
):void {
	// A System One's questions in full would crowd out every prompt in a fight; its decisions are rows of their own.
	if (extra.isQuestion) {
		return;
	}
	host.logSeq += 1;
	const entry:HudAiLogEntry = { seq: host.logSeq, name, message };
	if (extra.image) entry.image = extra.image;
	if (extra.error) entry.error = true;
	host.log.push(entry);
	if (host.log.length > AI_LOG_CAP) {
		host.log.splice(0, host.log.length - AI_LOG_CAP);
	}
	store({ run: host.logRun, row: aiLogRow(entry), schema: extra.schema });
}

export async function dumpLookMaps(host:GameHost):Promise<number> {
	let n = 0;
	for (const mind of host.arc?.minds() ?? []) {
		for (const zoom of [1, 0]) {
			const look = await host.arc?.getMap()?.look(mind, zoom);
			if (look) {
				pushLog(host, mind.id, `see_map({zoom:${zoom}})\n${look.legend}`, { image: look.picture });
				n += 1;
			}
		}
	}
	return n;
}
