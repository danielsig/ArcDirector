import type { AudioClip } from './audio-types.js';

/**
 * The player's microphone, held to record: `start` while a key is down, `stop` when it comes up, which answers what was
 * said as one mono clip. The browser asks the player first, and only on a secure page (`localhost`, `https`).
 */
export class Microphone {
	private _recorder:MediaRecorder | undefined;
	/** The recording starting, which a `stop` called meanwhile waits for. */
	private _starting:Promise<void> | undefined;
	private _chunks:Blob[] = [];

	/** Whether this browser can record at all. */
	public static get isSupported():boolean {
		return typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined';
	}

	public get isRecording():boolean {
		return this._recorder?.state === 'recording';
	}

	/** Starts recording; rejects when the player refuses the microphone or there is none. */
	public start():Promise<void> {
		this._starting ??= this.open().finally(() => {
			this._starting = undefined;
		});
		return this._starting;
	}

	private async open():Promise<void> {
		if (this.isRecording) {
			return;
		}
		const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
		this._chunks = [];
		this._recorder = new MediaRecorder(stream);
		this._recorder.ondataavailable = (e) => this._chunks.push(e.data);
		this._recorder.start();
	}

	/** Stops recording, once it started, and lets go of the microphone: what was said, or nothing when it was not recording. */
	public async stop():Promise<AudioClip | undefined> {
		await this._starting?.catch(() => undefined);
		const recorder = this._recorder;
		this._recorder = undefined;
		if (!recorder || recorder.state === 'inactive') {
			return undefined;
		}
		const stopped = new Promise<void>((resolve) => recorder.addEventListener('stop', () => resolve(), { once: true }));
		recorder.stop();
		await stopped;
		recorder.stream.getTracks().forEach((track) => track.stop());
		const bytes = await new Blob(this._chunks, { type: recorder.mimeType }).arrayBuffer();
		this._chunks = [];
		if (bytes.byteLength === 0) {
			return undefined;
		}
		const context = new AudioContext();
		try {
			const decoded = await context.decodeAudioData(bytes);
			const samples = new Float32Array(decoded.length);
			for (let channel = 0; channel < decoded.numberOfChannels; channel++) {
				const data = decoded.getChannelData(channel);
				for (let i = 0; i < data.length; i++) {
					samples[i] += data[i] / decoded.numberOfChannels;
				}
			}
			return { samples, sampleRate: decoded.sampleRate };
		}
		finally {
			void context.close();
		}
	}
}
