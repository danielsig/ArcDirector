import type { KnowledgeEntry } from 'arc-director';
import { groupBy } from 'arc-director/utils';
import { RIVER, TRADE, TREE } from '../../director/game-knowledge';
import { nameList } from '../../director/names';
import { getDef } from '../../items/defs';
import { itemID } from '../../items/instance';
import { TOWNSFOLK } from './town-hive';

/** Where the wilds' three sites are, and what each gives to which tool. */
const WILDS:KnowledgeEntry[] = [
	{ name: 'Quarry', aliases: ['ore', 'mine'], text: 'In the wilds past the town\'s east edge, under the mountain: each IronRock there gives IronOre to whoever uses a Pickaxe on it.' },
	{ name: 'EastWoods', aliases: ['woods', 'wood', 'timber'], text: 'Open woods past the town\'s east edge: any tree there gives Wood to whoever uses an Axe on it. The trees of the town are not for felling.' },
	{ name: 'ClayPit', aliases: ['clay', 'pit'], text: 'In the wilds past the town\'s east edge, at the end of the path past WoodcutterHouse: each ClayBank there gives Clay to whoever uses a Shovel on it.' },
];

/** What every mind in Brackenford may look up: who lives in which house, what is sold where and for how much, and where the wilds give what. */
export const TOWN_KNOWLEDGE:KnowledgeEntry[] = [
	RIVER,
	TREE,
	TRADE,
	...[...groupBy(TOWNSFOLK, (townsman) => townsman.home)].map(([home, people]):KnowledgeEntry => ({
		name: home,
		text: `${nameList(people.map(({ id, role }) => `${id} (${role.toLowerCase()})`))} live${people.length > 1 ? '' : 's'} here. go_to(${home}) is still outside; inside is through ${home}Door.`,
	})),
	...TOWNSFOLK.flatMap(({ id, post, wares = [] }) => wares.map(({ defID, ask }):KnowledgeEntry => ({
		name: itemID(getDef(defID)),
		text: `Item. ${id} sells it at ${post} for ${ask} gold.`,
		item: true,
	}))),
	...WILDS,
];
