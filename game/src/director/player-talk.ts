import { distanceXZ, yawToForward, type GameObject } from '@arc-director/kindling';
import { showNamingText, type ArcResult, type SpeechAudio, type SpeechUtterance, type RunnerCall, sameWords, type Character } from 'arc-director';
import { sortBy, upperFirst } from 'arc-director/utils';
import { HumanBody, Named, Vitals, idOf } from '../engine/components';
import type { DemoWorld } from '../engine/demo-world';
import { coinsOf } from '../items/wallet';
import { needsBody, parseSlash, type ParsedSlash, type SayCatalog } from '../ui/say-commands';
import type { HudChatLine } from '../ui/hud-model';
import { PlayerInput } from '../characters/PlayerInput';
import type { GameHost } from './adapter';
import { findObject, isLiving } from './names';
import { carriedLabels } from './perception';
import { talkNotices, CLEAR_RANGE, HEAR_RANGE } from './talk-attend';

const TALK_RANGE = CLEAR_RANGE;
const CHAT_CAP = 80;

function chatTo(to?:string | string[]):string | undefined {
	if (to == null) {
		return undefined;
	}
	if (Array.isArray(to)) {
		return to.length === 1 ? to[0] : undefined;
	}
	return to;
}

export function inTalkRange(world:DemoWorld, speakerID:string, listenerID:string):boolean {
	const speaker = findObject(world, speakerID);
	const listener = findObject(world, listenerID);
	if (!speaker || !listener || speaker === listener) {
		return false;
	}
	return distanceXZ(speaker, listener) <= HEAR_RANGE;
}

export function nearbyTalkPeers(world:DemoWorld, speakerID:string):string[] {
	const speaker = findObject(world, speakerID);
	if (!speaker) {
		return [];
	}
	const hits:{ name:string; d:number }[] = [];
	for (const go of world.objects) {
		if (go === speaker || !go.getComponent(HumanBody)) {
			continue;
		}
		const d = distanceXZ(speaker, go);
		if (d <= TALK_RANGE) {
			hits.push({ name: idOf(go), d });
		}
	}
	return sortBy(hits, (h) => h.d).map((h) => h.name);
}

/** Of `ids`, the one `speakerID` faces: nearest a point a meter in front of it, along its facing. */
export function facedPeer(world:DemoWorld, speakerID:string, ids:readonly string[]):string | undefined {
	const speaker = findObject(world, speakerID);
	if (!speaker) {
		return undefined;
	}
	const ahead = yawToForward(speaker.transform.yaw);
	const front = { x: speaker.transform.position.x + ahead.x, z: speaker.transform.position.z + ahead.z };
	let best:{ id:string; d:number } | undefined;
	for (const id of ids) {
		const go = findObject(world, id);
		const d = go ? distanceXZ(go, front) : Infinity;
		if (d < (best?.d ?? Infinity)) {
			best = { id, d };
		}
	}
	return best?.id;
}

export function playerSayCatalog(host:GameHost):SayCatalog {
	const player = host.world.player;
	// A gamemaster hears what is said to it from anywhere.
	const peers = [...player ? nearbyTalkPeers(host.world, idOf(player)) : [], ...host.arc?.gamemasters().map((g) => g.id) ?? []];
	const items = player ? carriedLabels(player) : [];
	const gold = player ? coinsOf(player) : 0;
	const offers:SayCatalog['offers'] = {};
	for (const offer of host.arc?.offers.all ?? []) {
		if (offer.to === undefined || offer.to === player?.id) {
			// The first offer of each good wins.
			const theirs = offers[offer.from.toLowerCase()] ??= { give: {}, get: {} };
			theirs.give = { ...offer.give, ...theirs.give };
			theirs.get = { ...offer.get, ...theirs.get };
		}
	}
	// A quest sold is named by its text.
	const notes = Object.fromEntries(host.arc?.getQuests()?.quests.map((quest) => [quest.name, quest.text]) ?? []);
	return { peers, items, gold, offers, notes };
}

export function parseDirectedLine(spoken:string, peers:string[] = []):{ to:string; text:string } | undefined {
	const at = spoken.match(/^@([^\s,:]+)[,:]?\s+([\s\S]+)$/);
	if (at) {
		const text = at[2].trim();
		if (!text) {
			return undefined;
		}
		return { to: matchPeer(at[1], peers) ?? at[1], text };
	}
	const vocative = spoken.match(/^([A-Za-z][A-Za-z0-9]+),\s+([\s\S]+)$/);
	if (!vocative) {
		return undefined;
	}
	const text = vocative[2].trim();
	const to = matchPeer(vocative[1], peers);
	if (!to || !text) {
		return undefined;
	}
	return { to, text };
}

function matchPeer(raw:string, peers:string[]):string | undefined {
	const want = raw.replace(/^@/, '');
	return peers.find((p) => sameWords(p, want));
}

export function talkOthers(world:DemoWorld, speakerID:string):string[] {
	const speaker = findObject(world, speakerID);
	const names:string[] = [];
	for (const go of world.objects) {
		if (!go.getComponent(HumanBody) || !isLiving(go)) {
			continue;
		}
		if (speaker) {
			if (!talkNotices(speaker, go)) {
				continue;
			}
		}
		else if (!world.npcCanSee(go)) {
			continue;
		}
		const id = idOf(go);
		if (id && id !== speakerID) {
			names.push(id);
		}
	}
	return names;
}

export function playerSay(host:GameHost, text:string):void {
	const spoken = text.trim();
	if (!spoken) {
		return;
	}
	const slash = parseSlash(spoken);
	if (slash) {
		playerSlash(host, slash);
		return;
	}
	const player = host.world.player;
	if (!player) {
		return;
	}
	const { text: line, to } = addressedLine(host, idOf(player), spoken);
	markRequest(host, to);
	// A step, as a slash command is: a character of a crowd it names thinks for itself to answer (`withOwnMind`).
	host.enactPlayer([{ verb: 'say', args: { text: line, ...to === undefined ? {} : { to } } }]).then(
		(result) => result.status !== 'ok' && host.world.setMessage(showNamingText(result.reason ?? 'no one heard')),
		(err:unknown) => host.world.setMessage(err instanceof Error ? err.message : String(err)),
	);
}

/**
 * The player's line `spoken`, typed or spoken aloud, and whom it is to: a gamemaster by name from anywhere (`Gamemaster, …`
 * or `@Gamemaster …`), anyone in earshot by name; said to no one by name, in a gamemaster's chat to the gamemaster,
 * whoever stands in front (a person it made took every request after); else to the one in front who can answer (the
 * rest only overhear it), else to no one. A name after an `@` amid the line is said as the name.
 */
export function addressedLine(host:GameHost, me:string, spoken:string):{ text:string; to?:string } {
	const directed = parseDirectedLine(spoken, [...talkOthers(host.world, me), ...host.arc?.gamemasters().map((g) => g.id) ?? []]);
	const text = (directed?.text ?? spoken).replace(/(?<=^|\s)@(?=\w)/g, '');
	const answers = nearbyTalkPeers(host.world, me).filter((id) => !!host.arc?.character(id)?.mind);
	const to = directed?.to ?? host.scene.agentChat ?? facedPeer(host.world, me, answers);
	return { text, ...to === undefined ? {} : { to } };
}

/** A line to a gamemaster is a request: what is made for it can be taken back as one. */
export function markRequest(host:GameHost, to:string | undefined):void {
	if (to !== undefined && host.arc?.gamemaster(to)) {
		host.arc.getWorldbuilding()?.markUndo();
	}
}

/** A line the player spoke into the microphone: said as a typed one is once written down, or why it was not; settles once it is. */
export async function playerSpoke(host:GameHost, audio:SpeechAudio):Promise<void> {
	const player = host.world.player;
	const talk = host.arc?.getTalk();
	if (!player || !talk) {
		return;
	}
	try {
		const result = await talk.spoke(idOf(player), audio);
		if (result.status === 'failed') {
			host.world.setMessage(showNamingText(result.reason ?? 'no one heard'));
		}
	}
	catch (err:unknown) {
		host.world.setMessage(err instanceof Error ? err.message : String(err));
	}
}

export function playerSlash(host:GameHost, slash:ParsedSlash):void {
	if (!slash.ok) {
		host.world.setMessage(slash.reason);
		return;
	}
	if (needsBody(slash.verb) && host.world.player?.getComponent(PlayerInput)?.embodied === false) {
		host.world.setMessage('You have no body to do that with (V)');
		return;
	}
	// The player's character runs it like any other arc: it walks over first, as an NPC would; a camera reaches anyone.
	host.enactPlayer(slash.arc).then(
		// An emote that went well shows for itself.
		(result) => host.world.setMessage(slash.verb === 'emote' && result.status === 'ok' ? '' : showNamingText(result.reason ?? '')),
		(err:unknown) => host.world.setMessage(err instanceof Error ? err.message : String(err)),
	);
}

export function talkNames(host:GameHost, id:string):string[] {
	const out:string[] = [];
	const add = (raw:string | undefined):void => {
		const name = raw?.trim();
		if (!name) {
			return;
		}
		if (out.some((row) => sameWords(row, name))) {
			return;
		}
		out.push(name);
	};
	add(id);
	const go = findObject(host.world, id);
	const named = go?.getComponent(Named);
	add(named?.id);
	for (const alias of named?.aliases ?? []) {
		add(alias);
	}
	return out;
}

export function pushChat(host:GameHost, speaker:string, text:string, to?:string, act?:HudChatLine['act']):void {
	host.chat.push({ speaker, text, to, timestamp: host.world.time, act });
	if (host.chat.length > CHAT_CAP) {
		host.chat.splice(0, host.chat.length - CHAT_CAP);
	}
}

/** A successful verb aimed at another living character. `say` is already logged by talk. A walk is not chat. */
export function noteAct(host:GameHost, call:RunnerCall<GameObject, Character<GameObject>>, result:ArcResult):void {
	if (result.status !== 'ok' || result.verb === 'say' || (result.verb ?? call.verb) === 'go_to') {
		return;
	}
	const self = call.body;
	let to:string | undefined;
	for (const value of Object.values(call.args)) {
		if (typeof value !== 'string') {
			continue;
		}
		const go = findObject(host.world, value);
		if (isLiving(go) && go !== self && go.getComponent(Vitals)) {
			to = idOf(go);
			break;
		}
	}
	if (!to) {
		return;
	}
	pushChat(host, idOf(self), actText(result.verb ?? call.verb, call.args, result.reason && showNamingText(result.reason)), to, 'did');
}

function actText(verb:string, args:{ [key:string]:unknown }, reason?:string):string {
	const title = (typeof args.action === 'string' ? args.action : verb).split('_').map(upperFirst).join(' ');
	if (verb === 'offer') {
		return reason ?? title;
	}
	const item = typeof args.item === 'string' ? args.item : '';
	if (!item) {
		return title;
	}
	const qty = Math.max(1, Math.floor(Number(args.quantity) || 1));
	return `${title}: ${qty}×${item}`;
}

/** The chat log gets the line now; bubble and voice take their turn in `host.speech`, a voiced line once its voice is made. */
function showSpeech(host:GameHost, character:GameObject, utterance:SpeechUtterance):void {
	const spoken = utterance.text.trim();
	if (!spoken) {
		return;
	}
	pushChat(host, idOf(character), spoken, chatTo(utterance.to));
	const isSpoken = utterance.isSpoken === true;
	if (!utterance.audio) {
		host.speech.enqueue(character, spoken, { isSpoken });
		return;
	}
	void utterance.audio.then((clip) => host.speech.enqueue(character, spoken, { clip, isSpoken }));
}

export function onSpoke(host:GameHost, utterance:SpeechUtterance):void {
	const character = findObject(host.world, utterance.speakerID);
	if (character) {
		showSpeech(host, character, utterance);
	}
	// A gamemaster has no head to speak over: its lines go to the chat and the screen's message line.
	else if (host.arc?.gamemaster(utterance.speakerID) && utterance.text.trim()) {
		pushChat(host, utterance.speakerID, utterance.text.trim(), chatTo(utterance.to));
		host.world.setMessage(`${utterance.speakerID}: ${utterance.text.trim()}`, 10);
	}
	host.hooks.onSpoke?.(host, utterance);
}
