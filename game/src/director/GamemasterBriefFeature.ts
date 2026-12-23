import type { GameObject } from '@arc-director/kindling';
import { Feature, Gamemaster, showArc, type Mind, type PromptPart } from 'arc-director';

/** Standing rules a scene gives its gamemasters: what they read, and Arcs that follow them, each by what it makes, written as Arc text. */
export interface GamemasterBrief {
	text:string;
	examples:{ readonly [what:string]:string };
}

/** A scene's standing rules in every gamemaster's prompt, every thought, each example in the format its mind writes; no other mind's. */
export class GamemasterBriefFeature extends Feature<GameObject> {
	private readonly _brief:GamemasterBrief;

	constructor(brief:GamemasterBrief) {
		super();
		this._brief = brief;
	}

	public override promptPart(mind:Mind<GameObject>):PromptPart | undefined {
		if (!(mind.owner instanceof Gamemaster)) {
			return undefined;
		}
		const examples = Object.entries(this._brief.examples).map(([what, arc]) => `${what}:\n${showArc(arc, mind.owner.activeVerbs(), mind.arcFormat)}`);
		return { section: [this._brief.text, ...examples].join('\n') };
	}
}
