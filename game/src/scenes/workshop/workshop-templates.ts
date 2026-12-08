import type { CharacterTemplate } from 'arc-director';
import type { CharacterCtx } from '../../director/game-types';

/** Who a character the workshop's gamemaster makes may be inside (`spawn(Villager, like=Gossip)`), whatever its body. */
export const WORKSHOP_TEMPLATES:{ readonly [name:string]:CharacterTemplate<CharacterCtx> } = {
	Gossip: {
		help: 'talks first, knows everyone\'s business',
		identity: { traits: ['chatty', 'nosy', 'warm'] },
		talk: { instructions: 'Share news and rumors, and ask after others.' },
	},
	Grump: {
		help: 'grumbles at everything, helps in the end',
		identity: { traits: ['gruff', 'honest', 'tired'] },
		talk: { instructions: 'Complain first, then help anyway.' },
	},
	Hero: {
		help: 'steps up when there is trouble',
		identity: { traits: ['brave', 'kind', 'proud'] },
		goals: [{ text: 'Keep the people near you safe' }],
	},
	Coward: {
		help: 'runs from danger, means well',
		identity: { traits: ['fearful', 'careful', 'polite'] },
		talk: { instructions: 'Worry out loud about what could go wrong.' },
	},
	Trickster: {
		help: 'jokes, bargains, bends the truth',
		identity: { traits: ['sly', 'playful', 'greedy'] },
		talk: { instructions: 'Tease, flatter and try to get something out of it.' },
	},
	Sage: {
		help: 'speaks little and knows much',
		identity: { traits: ['wise', 'calm', 'patient'] },
		talk: { instructions: 'Answer briefly, often with a question back.' },
	},
	Zealot: {
		help: 'lives by a strict faith',
		identity: { traits: ['devout', 'stern', 'loyal'] },
		talk: { instructions: 'Judge what others do by your faith.' },
	},
	Dreamer: {
		help: 'talks of far places and big plans',
		identity: { traits: ['curious', 'hopeful', 'absent-minded'] },
		goals: [{ text: 'Find someone to share your plans with' }],
	},
	Brute: {
		help: 'quick to anger, slow to think',
		identity: { traits: ['strong', 'blunt', 'short-tempered'] },
		talk: { instructions: 'Say it short and loud.' },
	},
	Haggler: {
		help: 'always after a better deal',
		identity: { traits: ['shrewd', 'friendly', 'thrifty'] },
		goals: [{ text: 'Sell what you have for more than it is worth' }],
	},
};
