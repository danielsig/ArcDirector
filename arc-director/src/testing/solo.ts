import { Character, type CharacterJSON, type CharacterOptions } from '../character/Character.js';
import { Persona, type PersonaSpec } from '../character/Persona.js';
import { internalsOf } from '../internals.js';
import { MemoryPool } from '../memory/store.js';
import type { InferenceProvider } from '../inference/provider.js';
import { ModelSlots } from '../director/ModelSlots.js';
import { isVisionModel } from '../inference/models.js';
import { Mind, mindTools, type MindDeps, type MindModel, type MindSettings } from '../mind/mind.js';
import type { TalkFeature } from '../mind/TalkFeature.js';

/** What a solo character takes: its own options, its persona, its mind's settings and services, and the one model it thinks with. */
export type SoloOptions<TEntity> = Omit<CharacterOptions<TEntity>, 'talk'> & Omit<MindDeps<TEntity>, 'thinksWith'> & PersonaSpec & MindSettings
	& Partial<Omit<MindModel, 'run'>> & {
		provider:InferenceProvider;
		modelID?:string;
		talk?:TalkFeature<TEntity>;
		/** The pool its memories are kept in, for a caller that saves it (`MemoryPool.toJSON`). Default: one of its own. */
		pool?:MemoryPool;
	};

/**
 * A character with a mind of its own, wired without a director: for tests and scripts. It has every mind's own tools
 * (`mindTools`) besides `tools`, and with `talk` its sense, tool and checks. `opts` stand in for a director's
 * layer of its mind's settings, and its model reasons unless `reasoning` says not. Its mind paces itself (`minThoughtInterval` 30
 * unless set), since no mind queue does. `json` restores a saved character.
 */
export function soloCharacter<TEntity>(opts:SoloOptions<TEntity>, json?:CharacterJSON):Character<TEntity> {
	const memory = (opts.pool ?? new MemoryPool()).view(opts.id);
	const persona = opts.persona ?? (json ? Persona.fromJSON(json.persona, opts, memory) : new Persona(opts, memory));
	const fail = ():never => {
		throw new Error('ArcDirector: a solo character has no director to move it');
	};
	const talk = opts.talk;
	const character = new Character<TEntity>({ ...opts, persona, talk: () => talk, wiring: { setMind: fail, setCollective: fail } });
	const fields = internalsOf(character);
	if (json) {
		fields.load(json);
	}
	const mind = json?.mind ? Mind.fromJSON<TEntity>(json.mind) : new Mind<TEntity>();
	fields.setMind(mind);
	const { provider, modelID = '', vision = isVisionModel(modelID), contextTokens, reasoning = true, promptStyle = 'full', jsonOnly = false, takesGrammar = false } = opts;
	const slots = new ModelSlots(Infinity, 0);
	const { run, idleWhile } = slots.on(provider, modelID);
	const model:MindModel = { run, idleWhile, vision, contextTokens, tokens: slots.tokens, reasoning, promptStyle, jsonOnly, takesGrammar };
	const tools = { ...mindTools<TEntity>(), ...talk && { earshot: talk.tool }, ...opts.tools };
	internalsOf(mind).attach(character, { ...opts, tools, senses: { ...opts.senses, ...talk && { earshot: talk.earshot } }, features: [...opts.features ?? [], ...talk ? [talk] : []], thinksWith: () => model, defaults: { minThoughtInterval: 30, ...opts } });
	if (talk) {
		internalsOf(talk).listen(character);
	}
	return character;
}
