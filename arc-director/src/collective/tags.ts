import { uniq } from '../utils/collections.js';
/** A tag a collective's `tag` verb puts on its characters: `DawnParty:Point`. It goes when they leave. */
export function squadTag(collectiveID:string, short:string):string {
	return `${collectiveID}:${short.trim()}`;
}

export function shortTag(collectiveID:string, stored:string):string {
	const prefix = `${collectiveID}:`;
	return stored.startsWith(prefix) ? stored.slice(prefix.length) : stored;
}

export function isSquadTag(collectiveID:string, stored:string):boolean {
	return stored.startsWith(`${collectiveID}:`);
}

/** `stored` tags as the collective names them: its own shortened, each once (`Loaf` and `MarketplaceHive:Loaf` are one). */
export function shortTags(collectiveID:string, stored:readonly string[]):string[] {
	return uniq(stored.map((t) => shortTag(collectiveID, t)).filter((t) => t.length > 0));
}
