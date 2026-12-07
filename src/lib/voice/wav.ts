/** Sample rate the ChaBo speech-recognition service requires. */
export const RECOGNITION_RATE = 16_000;
/** Shortest recording worth sending; the recognition service rejects anything below this. */
export const MIN_SECONDS = 0.1;

/** Encodes mono float samples as a 16-bit PCM RIFF WAV file. */
export function pcmWav(samples: Float32Array, rate = RECOGNITION_RATE): Uint8Array {
	const bytes = new Uint8Array(44 + samples.length * 2);
	const view = new DataView(bytes.buffer);
	const text = (at: number, value: string) => {
		for (let i = 0; i < value.length; i++) view.setUint8(at + i, value.charCodeAt(i));
	};
	text(0, "RIFF");
	view.setUint32(4, bytes.length - 8, true);
	text(8, "WAVEfmt ");
	view.setUint32(16, 16, true);
	view.setUint16(20, 1, true);
	view.setUint16(22, 1, true);
	view.setUint32(24, rate, true);
	view.setUint32(28, rate * 2, true);
	view.setUint16(32, 2, true);
	view.setUint16(34, 16, true);
	text(36, "data");
	view.setUint32(40, samples.length * 2, true);
	for (let i = 0; i < samples.length; i++) {
		const value = Number.isFinite(samples[i]) ? Math.max(-1, Math.min(1, samples[i])) : 0;
		view.setInt16(44 + i * 2, Math.round(value * (value < 0 ? 32768 : 32767)), true);
	}
	return bytes;
}

/** Resamples to 16 kHz with Web Audio (browsers capture at the device rate) and encodes WAV. */
export async function toRecognitionWav(
	samples: Float32Array,
	rate: number,
	maxSeconds: number,
	Offline: typeof OfflineAudioContext = globalThis.OfflineAudioContext
): Promise<Uint8Array> {
	const seconds = samples.length / rate;
	if (seconds < MIN_SECONDS) throw new Error("recording_too_short");
	if (rate === RECOGNITION_RATE) return pcmWav(samples.subarray(0, RECOGNITION_RATE * maxSeconds));
	const length = Math.min(
		RECOGNITION_RATE * maxSeconds,
		Math.floor((samples.length * RECOGNITION_RATE) / rate)
	);
	const context = new Offline(1, length, RECOGNITION_RATE);
	const buffer = context.createBuffer(1, samples.length, rate);
	buffer.copyToChannel(samples, 0);
	const source = context.createBufferSource();
	source.buffer = buffer;
	source.connect(context.destination);
	source.start();
	const rendered = await context.startRendering();
	return pcmWav(rendered.getChannelData(0));
}
