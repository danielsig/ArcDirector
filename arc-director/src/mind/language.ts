/**
 * The language a mind's lines are said in (`withMind({ language })`), by its English name. A game adds any other by
 * its name (`'Spanish'`). `English`, the default, adds nothing to the prompt; `Multilingual` answers each speaker in
 * theirs. Speech to text hears it and text to speech says it, unless either is set to a language of its own.
 */
export const Language = {
	English: 'English',
	Multilingual: 'Multilingual',
} as const;
export type Language = (typeof Language)[keyof typeof Language] | (string & {});

/** Each language's ISO 639-1 code, as speech engines take it, by its English name in lowercase. */
const CODES:{ readonly [name:string]:string } = {
	arabic: 'ar', bengali: 'bn', cantonese: 'yue', chinese: 'zh', czech: 'cs', danish: 'da', dutch: 'nl', english: 'en',
	filipino: 'fil', finnish: 'fi', french: 'fr', german: 'de', greek: 'el', hebrew: 'he', hindi: 'hi', hungarian: 'hu',
	icelandic: 'is', indonesian: 'id', italian: 'it', japanese: 'ja', korean: 'ko', malay: 'ms', mandarin: 'zh',
	norwegian: 'no', persian: 'fa', polish: 'pl', portuguese: 'pt', romanian: 'ro', russian: 'ru', spanish: 'es',
	swedish: 'sv', thai: 'th', turkish: 'tr', ukrainian: 'uk', vietnamese: 'vi',
};

/** `language` as a speech engine takes it: its ISO 639-1 code where it has one, else its name; nothing for `Multilingual`. */
export function languageCode(language:Language):string | undefined {
	return language === Language.Multilingual ? undefined : CODES[language.toLowerCase()] ?? language;
}

/** The line a mind's prompt gains for `language`, beside who it can talk to: none for English. */
export function languageLine(language:Language):string | undefined {
	if (language === Language.English) {
		return undefined;
	}
	return language === Language.Multilingual ? '`say` in the same language as spoken to.' : `Only \`say\` things in ${language}.`;
}
