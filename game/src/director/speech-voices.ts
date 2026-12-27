import { Language } from 'arc-director';

/** The voice the player's typed lines are said in, where characters are spoken. */
export const PLAYER_VOICE = 'am_michael';

/**
 * The speech model's voices of each language the demo offers, by the letter that starts their names: a voice is the
 * language's letter, `f` or `m` for a woman's or a man's voice, `_` and a name (`ef_dora`).
 */
const VOICES:{ readonly [language:string]:{ letters:string; voices:readonly string[] } } = {
	[Language.English]: { letters: 'ab', voices: ['af_heart', 'af_bella', 'af_nicole', 'af_sarah', 'af_sky', 'am_adam', 'am_michael', 'am_eric', 'bf_emma', 'bm_george'] },
	Spanish: { letters: 'e', voices: ['ef_dora', 'em_alex', 'em_santa'] },
	French: { letters: 'f', voices: ['ff_siwis'] },
	Hindi: { letters: 'h', voices: ['hf_alpha', 'hf_beta', 'hm_omega', 'hm_psi'] },
	Italian: { letters: 'i', voices: ['if_sara', 'im_nicola'] },
	Japanese: { letters: 'j', voices: ['jf_alpha', 'jf_gongitsune', 'jf_nezumi', 'jf_tebukuro', 'jm_kumo'] },
	Portuguese: { letters: 'p', voices: ['pf_dora', 'pm_alex', 'pm_santa'] },
	Chinese: { letters: 'z', voices: ['zf_xiaobei', 'zf_xiaoni', 'zf_xiaoxiao', 'zf_xiaoyi', 'zm_yunjian', 'zm_yunxi', 'zm_yunxia', 'zm_yunyang'] },
};

/** The languages the player can pick: English, every language at once, and each the speech models both hear and say. */
export const DEMO_LANGUAGES:readonly string[] = [Language.English, Language.Multilingual, ...Object.keys(VOICES).filter((name) => name !== Language.English)];

/** A small hash of `text`, so each voice keeps the same stand-in. */
function hashOf(text:string):number {
	return [...text].reduce((hash, char) => (hash * 31 + char.charCodeAt(0)) >>> 0, 7);
}

/**
 * `voice` as it speaks `language`: itself where it is one of that language's, or not one of the speech model's, else
 * one of the language's voices of the same kind (a woman's for a woman's), the same one every time.
 */
export function voiceIn(voice:string, language:string):string {
	const own = VOICES[language];
	if (!own || own.letters.includes(voice[0]) || voice[2] !== '_') {
		return voice;
	}
	const alike = own.voices.filter((name) => name[1] === voice[1]);
	const choices = alike.length > 0 ? alike : own.voices;
	return choices[hashOf(voice) % choices.length];
}

/** The voice a character with none of its own speaks in: one of the English voices, a woman's where `feminine`, the same one for the same `id` every time. */
export function stockVoice(id:string, feminine:boolean):string {
	const kind = feminine ? 'f' : 'm';
	const voices = VOICES[Language.English].voices.filter((name) => name[1] === kind && name !== PLAYER_VOICE);
	return voices[hashOf(id) % voices.length];
}
