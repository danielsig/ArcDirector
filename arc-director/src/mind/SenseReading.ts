import type { JsonValue } from '../json.js';

/**
 * What a sense shows a mind, with the parts of it that are news when they change: a sense returns one in place of its
 * plain value. A part its mind's last thought that ended well did not have brings memories to mind unbidden, as written
 * (`Arrows: 18`); with none, nothing it shows ever does. A plain value's news is each of its sentences or lines (an
 * object's, each field), numbers aside, so `Gate 3 paces ahead` and `Gate 2 paces ahead` are the same news.
 */
export class SenseReading {
	constructor(public readonly shown:JsonValue, public readonly news:readonly string[]) {}

	/** What it shows, as a prompt reads it. */
	public toString():string {
		return typeof this.shown === 'string' ? this.shown : JSON.stringify(this.shown);
	}
}
