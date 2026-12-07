import { toRecognitionWav } from "./wav";

/**
 * Records the microphone into memory as raw samples through an AudioWorklet, so the result can be
 * encoded as the uncompressed WAV the recognition service needs (MediaRecorder only produces
 * compressed audio). Nothing is written to browser storage.
 */
export class Microphone {
	private stream: MediaStream | null = null;
	private context: AudioContext | null = null;
	private node: AudioWorkletNode | null = null;
	private source: MediaStreamAudioSourceNode | null = null;
	private parts: Float32Array[] = [];
	private frames = 0;
	private levelSum = 0;
	private levelFrames = 0;
	private maxSeconds = 0;
	private generation = 0;

	static supported(): boolean {
		return (
			typeof window !== "undefined" &&
			window.isSecureContext &&
			!!navigator.mediaDevices?.getUserMedia &&
			typeof AudioWorkletNode !== "undefined"
		);
	}

	get recording(): boolean {
		return this.context !== null;
	}

	/** Starts capturing; `onLimit` fires once the maximum duration has been captured. */
	async start(workletUrl: string, maxSeconds: number, onLimit: () => void): Promise<void> {
		if (this.context || this.stream) throw new Error("already_recording");
		if (!Microphone.supported()) throw new Error("microphone_unavailable");
		this.maxSeconds = maxSeconds;
		this.parts = [];
		this.frames = 0;
		const generation = ++this.generation;
		try {
			const stream = await navigator.mediaDevices.getUserMedia({
				audio: {
					channelCount: 1,
					echoCancellation: true,
					noiseSuppression: true,
					autoGainControl: true,
				},
			});
			if (generation !== this.generation) {
				stream.getTracks().forEach((track) => track.stop());
				throw new Error("recording_cancelled");
			}
			this.stream = stream;
			const context = new AudioContext();
			this.context = context;
			await context.audioWorklet.addModule(workletUrl, { credentials: "same-origin" });
			if (generation !== this.generation) throw new Error("recording_cancelled");

			const node = new AudioWorkletNode(context, "chabo-pcm", {
				numberOfInputs: 1,
				numberOfOutputs: 1,
				outputChannelCount: [1],
				processorOptions: { maxFrames: Math.floor(context.sampleRate * maxSeconds) },
			});
			this.node = node;
			node.port.onmessage = ({ data }) => {
				if (generation !== this.generation) return;
				if (data.samples) {
					this.parts.push(data.samples);
					this.frames += data.samples.length;
					for (const sample of data.samples) this.levelSum += sample * sample;
					this.levelFrames += data.samples.length;
				}
				if (data.limit) onLimit();
			};
			this.source = context.createMediaStreamSource(stream);
			this.source.connect(node);
			node.connect(context.destination);
			await context.resume();
		} catch (error) {
			await this.cancel();
			throw error;
		}
	}

	/** Stops capturing, releases the microphone and returns 16 kHz mono PCM16 WAV bytes. */
	async stop(): Promise<Uint8Array> {
		const context = this.context;
		if (!context) throw new Error("not_recording");
		const rate = context.sampleRate;
		const parts = this.parts;
		const frames = this.frames;
		await this.release();
		const samples = new Float32Array(frames);
		let offset = 0;
		for (const part of parts) {
			samples.set(part, offset);
			offset += part.length;
		}
		return toRecognitionWav(samples, rate, this.maxSeconds);
	}

	/**
	 * Loudness of the audio captured since the previous call, from 0 (silence) to 1, on a
	 * -60 dB to -10 dB scale so normal speech fills most of the range.
	 */
	readLevel(): number {
		if (!this.levelFrames) return 0;
		const rms = Math.sqrt(this.levelSum / this.levelFrames);
		this.levelSum = 0;
		this.levelFrames = 0;
		const db = 20 * Math.log10(rms || 1e-6);
		return Math.min(1, Math.max(0, (db + 60) / 50));
	}

	/** Stops capturing and discards everything recorded. */
	async cancel(): Promise<void> {
		await this.release();
	}

	private async release() {
		this.generation++;
		this.stream?.getTracks().forEach((track) => track.stop());
		this.stream = null;
		this.node?.disconnect();
		this.node?.port.close();
		this.node = null;
		this.source?.disconnect();
		this.source = null;
		const context = this.context;
		this.context = null;
		this.parts = [];
		this.frames = 0;
		this.levelSum = 0;
		this.levelFrames = 0;
		if (context && context.state !== "closed") await context.close();
	}
}
