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
	/** What measures how loud the voice is while recording, for {@link level}. */
	private _meter:{ context:AudioContext; analyser:AnalyserNode; samples:Float32Array<ArrayBuffer> } | undefined;

	/** Whether this browser can record at all. */
	public static get isSupported():boolean {
		return typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined';
	}

	/**
	 * Whether the player already let this page use the microphone, so `start` asks nothing: false where the browser
	 * would ask, or cannot say.
	 */
	public static async isAllowed():Promise<boolean> {
		const status = await navigator.permissions?.query({ name: 'microphone' as PermissionName }).catch(() => undefined);
		return status?.state === 'granted';
	}

	public get isRecording():boolean {
		return this._recorder?.state === 'recording';
	}

	/** How loud the microphone hears the player now (root mean square, 0 to 1), so a screen can show it listens; 0 when not recording. */
	public get level():number {
		const meter = this._meter;
		if (!meter || !this.isRecording) {
			return 0;
		}
		meter.analyser.getFloatTimeDomainData(meter.samples);
		return Math.sqrt(meter.samples.reduce((total, sample) => total + sample * sample, 0) / meter.samples.length);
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
		// The voice as it is said: noise suppression and gain control mute and bend parts of words, which a transcriber hears
		// better as they are. Echo cancellation stays, so the game's own sound is not recorded as the player's.
		const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: false, autoGainControl: false } });
		this._chunks = [];
		this._recorder = new MediaRecorder(stream);
		this._recorder.ondataavailable = (e) => this._chunks.push(e.data);
		this._recorder.start();
		const context = new AudioContext();
		const analyser = context.createAnalyser();
		analyser.fftSize = 1024;
		context.createMediaStreamSource(stream).connect(analyser);
		this._meter = { context, analyser, samples: new Float32Array(analyser.fftSize) };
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
		void this._meter?.context.close();
		this._meter = undefined;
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
