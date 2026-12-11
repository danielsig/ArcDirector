import type { ChatContentPart } from '../inference/provider.js';
import type { JsonValue } from '../json.js';

/**
 * A tool's answer with what it shows beside its words, a picture above all (`see_map`'s map): a handler returns one in
 * place of its plain answer, and the turn that carries the answer carries the picture too.
 */
export class ShownAnswer {
	constructor(public readonly answer:JsonValue, public readonly content:readonly ChatContentPart[]) {}
}
