import { Component } from '@arc-director/kindling';
import { idOf } from '../../engine/components';
import type { Sense } from '../thing';

/** A board on a wall that quests are pinned to, for anyone to read and take. */
export class QuestBoard extends Component {
	public sense():Sense {
		const quests = this.gameObject.world?.questsOn(idOf(this.gameObject)) ?? [];
		const note = `${quests.length || 'no'} ${quests.length === 1 ? 'quest' : 'quests'} up`;
		return {
			tags: ['board', 'landmark'],
			interactable: true,
			movable: false,
			note,
			state: { quests: note },
			examine: (name) => [`${name} is a quest board, ${note}.`, ...quests.map((quest) => `${quest.name}: ${quest.text}.`)].join(' '),
		};
	}
}
