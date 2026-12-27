import { RefusedRequestError, toWav, type ModelSpec, type SpeechEngineConfig, type TranscribeRequest, type Transcript } from 'arc-director';
import { llamaFetch } from './inference';

/** The name of the speech engine the Llama app's hearing model runs on. */
export const HEARING = 'hearing';

/** What starts the hearing model's transcript: the language it was heard in, then the words. */
const TEXT_START = '<asr_text>';

/** `bytes` in base64, a slice at a time, so a long clip does not overflow the call stack. */
function base64Of(bytes:ArrayBuffer):string {
	const view = new Uint8Array(bytes);
	let text = '';
	for (let at = 0; at < view.length; at += 0x8000) {
		text += String.fromCharCode(...view.subarray(at, at + 0x8000));
	}
	return btoa(text);
}

/**
 * The Llama app's hearing model (`ears`), asked through its chat route with the clip as the user's turn, and its
 * answer begun with the language the clip is in (`language English<asr_text>`), so the model writes down the words in
 * that language rather than guessing another for a short clip. No language: the model makes it out.
 */
export function serverHearing(baseURL:string, ears:ModelSpec | string | undefined):SpeechEngineConfig {
	return {
		name: HEARING,
		models: ears ? { ears } : {},
		transcribe: (req) => transcribe(baseURL, req),
	};
}

async function transcribe(baseURL:string, req:TranscribeRequest):Promise<Transcript> {
	const language = req.language && new Intl.DisplayNames(['en'], { type: 'language' }).of(req.language);
	const messages = [
		{ role: 'user', content: [{ type: 'input_audio', input_audio: { data: base64Of(toWav(req.audio)), format: 'wav' } }] },
		...language ? [{ role: 'assistant', content: `language ${language}${TEXT_START}` }] : [],
	];
	const response = await llamaFetch(`${baseURL}/chat/completions`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ model: req.model, messages, temperature: 0, max_tokens: 256 }),
		signal: req.signal,
	});
	if (!response.ok) {
		const message = `hearing: ${response.status} ${await response.text()}`;
		throw RefusedRequestError.isRefusal(response.status) ? new RefusedRequestError(message, response.status) : new Error(message);
	}
	const answer = await response.json() as { choices?:{ message?:{ content?:string } }[] };
	const content = answer.choices?.[0]?.message?.content ?? '';
	const start = content.lastIndexOf(TEXT_START);
	return { text: (start < 0 ? content : content.slice(start + TEXT_START.length)).trim() };
}
