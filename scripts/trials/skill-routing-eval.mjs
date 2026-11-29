// Evaluation (13d skills): which of the workshop's skills a player's request should bring up, by words or by embeddings.
// Not a think trial: no mind writes an Arc. Each request is labeled with the skills that fit it (or none), and each way of
// picking is scored on it:
//   words      the skill's name or a `when` word in the request, whole words, plurals too (SkillsFeature as built);
//   title      an embedding of "name: help. when words";
//   tagged     an embedding of that plus tags a chat model wrote once from the skill's whole text;
//   full       an embedding of the skill's whole text (the long entry memory would hold);
//   words+X    words first, else X.
// An embedding pick is the nearest skill above a cutoff, else none; the cutoff is the one that scores best on these
// requests, reported with it (so it is fitted here, an upper bound). Counted: right (a fitting skill first, or none
// when none fits), and on requests that name no skill's word, how many embeddings get right.
//
//   node scripts/trials/skill-routing-eval.mjs [--embed nomic-embed-text-v1.5,text-embedding-embeddinggemma-300m] [--chat google/gemma-4-12b-qat]
// Tags are written once into scripts/trials/skill-routing-tags.json; delete it to write them again.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { WORKSHOP_SKILLS } from '../../game/src/scenes/workshop/workshop-skills.ts';

const { values: opt } = parseArgs({ options: {
	embed: { type: 'string', default: 'text-embedding-nomic-embed-text-v1.5,text-embedding-embeddinggemma-300m' },
	chat: { type: 'string', default: 'google/gemma-4-12b-qat' },
	url: { type: 'string', default: 'http://localhost:1234' },
} });
const TAGS_FILE = new URL('./skill-routing-tags.json', import.meta.url);

/** Requests and the skills that fit each (none: a request no skill should answer). */
const REQUESTS = [
	['build me a castle', ['castle']], ['I want a fortress on the hill', ['castle']], ['make a stronghold with high walls', ['castle', 'walls']],
	['somewhere safe to hide from monsters', ['castle', 'tower', 'walls']], ['a place for a king to live', ['castle']],
	['build a house', ['house']], ['I need somewhere to sleep', ['house', 'camp']], ['a little cottage by the water', ['house']], ['make a home for a family', ['family', 'house']],
	['put up a watchtower', ['tower']], ['something tall to look out from', ['tower']],
	['fence in an area for sheep', ['walls']], ['wall off the north side', ['walls']],
	['make a village', ['village']], ['a small town with a well', ['village']], ['I want neighbors', ['village', 'person']],
	['a market where I can buy things', ['market']], ['set up some shops', ['market']], ['traders selling goods', ['market']],
	['a tavern', ['tavern']], ['somewhere to get a drink', ['tavern']], ['an inn for travelers', ['tavern']],
	['a blacksmith', ['forge']], ['where can I get a sword made', ['forge']],
	['a farm', ['farm']], ['grow some food', ['farm', 'garden']], ['an orchard with apple trees', ['farm', 'forest']],
	['let us camp here tonight', ['camp']], ['a campfire with sleeping bags', ['camp']],
	['a bandit hideout', ['bandits']], ['some thieves in the woods', ['bandits']],
	['raise an army', ['army']], ['twenty soldiers ready for battle', ['army']], ['I need protection', ['guards', 'army', 'castle']],
	['put guards at the gate', ['guards']], ['someone to keep watch at night', ['guards', 'tower']],
	['make a person', ['person']], ['add an old woman who tells stories', ['person', 'personality']], ['a shopkeeper who is always grumpy', ['person', 'personality']],
	['give him a personality', ['personality']], ['make her nicer', ['personality']],
	['a pretty garden', ['garden']], ['a park with benches', ['garden']],
	['a pond', ['lake']], ['some water to swim in', ['lake']], ['a lake with fish', ['lake', 'dock']],
	['plant a forest', ['forest']], ['more trees', ['forest']],
	['a stone road to the village', ['road']], ['pave a square', ['road']],
	['old ruins', ['ruins']], ['an ancient temple in ruins', ['ruins', 'shrine']],
	['a temple', ['shrine']], ['somewhere to pray', ['shrine']],
	['a graveyard', ['graveyard']], ['spawn a zombie', ['graveyard', 'haunted']], ['undead rising from their graves', ['graveyard']],
	['make it spooky', ['haunted']], ['a haunted house', ['haunted', 'house']],
	['throw a party', ['feast']], ['a big dinner for everyone', ['feast']],
	['a place to fish', ['dock']], ['a harbor for boats', ['dock']],
	['expand the map', ['expand']], ['I need more room to build', ['expand']],
	['make it an island', ['horizon']], ['put the sea to the east', ['horizon']], ['what is past the trees, make it mountains', ['horizon']],
	['remove the house', ['undo']], ['get rid of all that', ['undo']],
	['a library', ['library']], ['a school for the children', ['library']],
	['hello', []], ['what can you do?', []], ['thanks, that looks great', []], ['make it night', []], ['play some music', []], ['how are you', []],
];

const phrase = (text) => text.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).join(' ');
const plural = (word) => (/[^aeiou]y$/.test(word) ? `${word.slice(0, -1)}ies` : /(s|x|z|ch|sh)$/.test(word) ? `${word}es` : `${word}s`);
const SKILLS = Object.entries(WORKSHOP_SKILLS);

/** The skill words pick: the one the request names most, as SkillsFeature does. */
function byWords(text) {
	const said = ` ${phrase(text)} `;
	const rows = SKILLS.map(([name, skill]) => ({ name, hits: [name, ...skill.when ?? []].map(phrase).filter((key) => key && [key, plural(key)].some((form) => said.includes(` ${form} `))).length }))
		.filter((row) => row.hits > 0).sort((a, b) => b.hits - a.hits);
	return rows[0]?.name;
}

async function post(path, body) {
	const res = await fetch(`${opt.url}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
	if (!res.ok) {
		throw new Error(`${path} ${res.status}: ${await res.text()}`);
	}
	return res.json();
}

/** Tags a chat model writes for each skill from its whole text, once. */
async function writeTags() {
	if (existsSync(TAGS_FILE)) {
		return JSON.parse(readFileSync(TAGS_FILE, 'utf8'));
	}
	const out = {};
	for (const [name, skill] of SKILLS) {
		const res = await post('/v1/chat/completions', {
			model: opt.chat, reasoning_effort: 'none', temperature: 0, max_tokens: 200,
			messages: [{ role: 'user', content: `A game's builder has this how-to, called "${name}" (${skill.help}):\n${skill.text}\n\nWrite 15 short tags, comma-separated, for what a player might ask for that this how-to answers: things, places, people, moods, words they would use. Only the tags.` }],
		});
		out[name] = res.choices[0].message.content.trim().replace(/\s+/g, ' ');
		console.log(`tags ${name}: ${out[name]}`);
	}
	writeFileSync(TAGS_FILE, `${JSON.stringify(out, null, '\t')}\n`);
	return out;
}

const cosine = (a, b) => {
	let [dot, na, nb] = [0, 0, 0];
	for (let i = 0; i < a.length; i++) {
		dot += a[i] * b[i];
		na += a[i] * a[i];
		nb += b[i] * b[i];
	}
	return dot / Math.sqrt(na * nb);
};

async function embed(model, texts) {
	const res = await post('/v1/embeddings', { model, input: texts });
	return res.data.map((row) => row.embedding);
}

const isRight = (pick, want) => (want.length === 0 ? pick === undefined : want.includes(pick));

/** Each request's nearest skill and its score, by `docs` (one text a skill). */
async function nearest(model, docs) {
	const [skillVecs, requestVecs] = [await embed(model, docs), await embed(model, REQUESTS.map(([text]) => text))];
	return requestVecs.map((vec) => {
		const scores = skillVecs.map((s) => cosine(vec, s));
		const best = scores.indexOf(Math.max(...scores));
		return { name: SKILLS[best][0], score: scores[best] };
	});
}

/** The best share right over cutoffs, for picks that fall back to `fallback` (words first when `isHybrid`). */
function scored(near, isHybrid) {
	const cutoffs = [...new Set(near.map((n) => n.score))].sort((a, b) => a - b);
	let best = { right: -1, cutoff: 0, unworded: 0 };
	for (const cutoff of [0, ...cutoffs.map((c) => c + 1e-9)]) {
		let [right, unworded] = [0, 0];
		REQUESTS.forEach(([text, want], i) => {
			const worded = isHybrid ? byWords(text) : undefined;
			const pick = worded ?? (near[i].score >= cutoff ? near[i].name : undefined);
			right += isRight(pick, want) ? 1 : 0;
			unworded += !byWords(text) && isRight(pick, want) ? 1 : 0;
		});
		if (right > best.right) {
			best = { right, cutoff, unworded };
		}
	}
	return best;
}

const tags = await writeTags();
const docs = {
	title: SKILLS.map(([name, skill]) => `${name}: ${skill.help}. ${(skill.when ?? []).join(', ')}`),
	tagged: SKILLS.map(([name, skill]) => `${name}: ${skill.help}. ${(skill.when ?? []).join(', ')}, ${tags[name]}`),
	full: SKILLS.map(([name, skill]) => `${name}: ${skill.help}. ${skill.text}`),
};
const unwordedTotal = REQUESTS.filter(([text]) => !byWords(text)).length;
const wordsRight = REQUESTS.filter(([text, want]) => isRight(byWords(text), want)).length;
const wordsUnworded = REQUESTS.filter(([text, want]) => !byWords(text) && isRight(undefined, want)).length;
console.log(`\n${REQUESTS.length} requests, ${unwordedTotal} naming no skill's word.\n`);
console.log('| embedding model | picking | right | right where no word | cutoff |');
console.log('| --- | --- | --- | --- | --- |');
console.log(`| none | words | ${wordsRight} | ${wordsUnworded} of ${unwordedTotal} | |`);
for (const model of opt.embed.split(',')) {
	for (const [way, texts] of Object.entries(docs)) {
		const near = await nearest(model, texts);
		for (const isHybrid of [false, true]) {
			const s = scored(near, isHybrid);
			console.log(`| ${model} | ${isHybrid ? 'words+' : ''}${way} | ${s.right} | ${s.unworded} of ${unwordedTotal} | ${s.cutoff.toFixed(3)} |`);
		}
	}
}
