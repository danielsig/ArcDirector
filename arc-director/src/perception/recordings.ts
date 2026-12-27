import { readTextWithIDs, showTextWithIDs, type NameOf, type NamingText } from '../character/text-with-ids.js';
import { isRecord } from '../json.js';
import { wordsOf } from '../text.js';
import { sortBy } from '../utils/collections.js';

/** What a cue holds: a line said, a sound, someone in view, or an event about whom an eye saw. */
export enum CueKind {
	Said = 'said',
	Sound = 'sound',
	Seen = 'seen',
	Event = 'event',
}

/** One span of a recording, as a subtitle file's cue: when, who, and what. */
export interface Cue {
	kind:CueKind;
	/** Game seconds into its recording that it starts and ends at. */
	start:number;
	end:number;
	/** Who said it, or who was in view, by id; none for a sound or an event. */
	who?:string;
	/** Whom a line was said to, by id. */
	to?:readonly string[];
	/** What was said, the sound's name, whom it saw, or the event, kept by id: even entries text, odd entries ids. */
	text:readonly string[];
	/** Its words were not made out where it was taken in. */
	isMuffled?:boolean;
}

/** What a relay that `keeps` took in, on one timeline (`RelaysFeature.recordingOf`), or a game's own to play. */
export interface Recording {
	/** The relay it was taken in by, or the game's own name for it, by id: `a recording from Raven`. */
	id:string;
	/** The game time its cues' seconds count from. */
	startTimestamp:number;
	cues:Cue[];
}

/** `seconds` as a clock reads them: `0:05`, `12:40`, `2:03:09`. */
function clock(seconds:number):string {
	const s = Math.floor(seconds);
	const [h, m, rest] = [Math.floor(s / 3600), Math.floor(s / 60) % 60, String(s % 60).padStart(2, '0')];
	return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${rest}` : `${m}:${rest}`;
}

/** What `cue` holds, each id as `name` calls it: `Kell, to Bram: "The toll is doubled."`, `Kell in view until 0:40`, `(a scream)`. */
export function cueText(cue:Cue, name:NameOf):string {
	const text = showTextWithIDs([...cue.text], name);
	if (cue.kind === CueKind.Said) {
		const to = cue.to?.length ? `, to ${cue.to.map(name).join(' and ')}` : '';
		return `${name(cue.who ?? '')}${to}: ${cue.isMuffled ? '(too faint to make out)' : `"${text}"`}`;
	}
	return cue.kind === CueKind.Seen ? `${text} in view${cue.end > cue.start ? ` until ${clock(cue.end)}` : ''}` : cue.kind === CueKind.Sound ? `(${text})` : text;
}

/**
 * `recording` as a transcript, one cue a line with the time into it (`0:05 Kell, to Bram: "The toll is doubled."`): its
 * newest `limit` cues, and how many earlier ones it left out. Cut or search it first for another span.
 */
export function transcriptOf(recording:Recording, limit = 12):NamingText {
	const cues = recording.cues.slice(Math.max(0, recording.cues.length - limit));
	const left = recording.cues.length - cues.length;
	return (name) => [...left > 0 ? [`(${left} earlier lines left out)`] : [], ...cues.map((cue) => `${clock(cue.start)} ${cueText(cue, name)}`)].join('\n');
}

/** `recording`'s cues that run within `from` to `to`, game seconds into it. */
export function cutRecording(recording:Recording, from:number, to:number):Recording {
	return { ...recording, cues: recording.cues.filter((cue) => cue.end >= from && cue.start <= to) };
}

/**
 * `recording`'s `k` cues that hold the most words of `query` (ids count as words: who said it, to whom, whom it names),
 * kept in time order; ties go to the earlier.
 */
export function searchRecording(recording:Recording, query:string, k = 12):Recording {
	const words = wordsOf(query).split(' ').filter(Boolean);
	const score = (cue:Cue):number => {
		const text = ` ${wordsOf([showTextWithIDs([...cue.text]), cue.who ?? '', ...cue.to ?? []].join(' '))} `;
		return words.filter((word) => text.includes(` ${word} `)).length;
	};
	const found = new Set(sortBy(recording.cues.filter((cue) => score(cue) > 0), score, 'desc').slice(0, k));
	return { ...recording, cues: recording.cues.filter((cue) => found.has(cue)) };
}

/** A recording read back from a save; none where `json` is not one. */
export function readRecording(json:unknown):Recording | undefined {
	if (!isRecord(json) || typeof json.id !== 'string' || typeof json.startTimestamp !== 'number' || !Array.isArray(json.cues)) {
		return undefined;
	}
	const cues = json.cues.filter(isRecord).map((cue) => ({ ...cue, text: readTextWithIDs(cue.text) }) as unknown as Cue);
	return { id: json.id, startTimestamp: json.startTimestamp, cues };
}
