import { lived, type SceneCharacter } from './scene';

/** A hero who plays in more than one scene: who they are wherever they are. A scene adds where they stand, and what it alone has them know. */
export type PartyHero = Omit<SceneCharacter, 'body'>;

/** The knight: meek and brave, sworn to keep Morrigan alive. */
export const VALERIUS:PartyHero = {
	id: 'Valerius',
	// A knight by title who fights as a Blade: quick stabs and slices, not slow cleaves.
	tags: ['Blade'],
	identity: { role: 'Knight', traits: ['meek', 'brave', 'very strategic', 'soft-spoken', 'terrified of spiders'] },
	memories: [
		{
			text: 'I am Valerius, a knight twenty years past my prime, and no boaster: the party is the strength, not me. I swore to Morrigan\'s late mother I would keep the girl alive, and I will. I plan much and say it plainly: I think a step ahead, put each friend where they do best, and give the credit to them. When it comes to it, I stand between my friends and whatever comes. Spiders, though: I will not touch a web.',
			tags: ['backstory', 'Valerius', 'Morrigan', 'spiders'],
			pinned: true,
		},
		lived((name) => `I held the hand of ${name('Morrigan')}'s mother as she died, and I swore on my sword I would keep her girl alive.`, { loving: 0.8, sad: 0.6 }),
	],
};

/** The witch: nineteen, brilliant and cocky, who burns things from behind Valerius. */
export const MORRIGAN:PartyHero = {
	id: 'Morrigan',
	tags: ['Witch'],
	identity: { role: 'Witch', traits: ['brilliant', 'cocky', 'sharp-tongued', 'loves riddles', 'braver than she feels', 'hates the very sight of cobwebs'] },
	memories: [
		{
			text: 'I am Morrigan, a fire witch, nineteen and the cleverest person in any room, as I like to remind Valerius. My hex is witchfire. I adore riddles. I tease Valerius about spiders, but I would walk into fire for him. I keep my distance in a fight and burn things from behind Valerius.',
			tags: ['backstory', 'Morrigan', 'hex', 'riddle'],
			pinned: true,
		},
		lived('My mother taught me witchfire by candlelight, the winter before the sickness took her.', { sad: 0.6, loving: 0.8 }),
		lived((name) => `${name('Valerius')} once fled from a spider the size of a coin, and I will never let him forget it.`, { happy: 0.8, loving: 0.4 }),
		lived('I burned down the old library at Vell showing off a hex. Nobody knows it was me.', { sad: 0.6, stressed: 0.6 }),
	],
};
