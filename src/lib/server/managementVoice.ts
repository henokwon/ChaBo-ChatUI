import { createHash } from "node:crypto";
import { env } from "$env/dynamic/private";
import {
	ManagementAuthError,
	callManagement,
	managementAuthRequired,
	type ManagementSession,
	type ManagementUser,
} from "$lib/server/managementAuth";

/**
 * Voice input through the management service's speech-recognition endpoint. The browser records
 * mono 16 kHz PCM16 WAV; ChatUI forwards it with the signed-in user's management session and
 * returns only the transcript, which the browser then sends as a normal chat message.
 */

export type VoiceLanguage = "en" | "rw";

export const VOICE_LANGUAGES: readonly VoiceLanguage[] = ["en", "rw"];
/** The recognition service's request limit, metadata chunks included. */
export const MAX_WAV_BYTES = 1_048_576;
/** Longest recording the recognition service accepts per language. */
export const MAX_SECONDS: Record<VoiceLanguage, number> = { en: 30, rw: 15 };
/** Above the service's own 25 s API, 27 s facade and 30 s ingress deadlines. */
const TRANSCRIBE_TIMEOUT_MS = 35_000;
const BOT_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const RECOGNITION_ROLES = ["editor", "administrator", "super_admin"];

export interface VoiceInputConfig {
	botId: string;
	languages: VoiceLanguage[];
}

export function isVoiceLanguage(value: unknown): value is VoiceLanguage {
	return typeof value === "string" && (VOICE_LANGUAGES as readonly string[]).includes(value);
}

/** Voice input is on only with management sign-in and a valid bot to bill recognition against. */
export function voiceInputConfig(): VoiceInputConfig | null {
	const botId = env.MANAGEMENT_VOICE_BOT_ID?.trim();
	if (!managementAuthRequired() || !botId || !BOT_ID.test(botId)) return null;
	const languages = (env.MANAGEMENT_VOICE_LANGUAGES || "en,rw")
		.split(",")
		.map((language) => language.trim())
		.filter(isVoiceLanguage);
	if (!languages.length) return null;
	return { botId, languages: [...new Set(languages)] };
}

/** Mirrors the management service's rule so the microphone is only offered when it can work. */
export function canUseVoiceInput(user: ManagementUser | undefined, config: VoiceInputConfig) {
	if (!user || !RECOGNITION_ROLES.includes(user.role)) return false;
	return user.role === "super_admin" || user.bot_ids.includes(config.botId);
}

/** Header-level check of the format the recognition service accepts, before any upload. */
export function isPcm16MonoWav(bytes: Uint8Array): boolean {
	if (bytes.byteLength < 44 || bytes.byteLength > MAX_WAV_BYTES) return false;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const tag = (offset: number) => String.fromCharCode(...bytes.subarray(offset, offset + 4));
	return (
		tag(0) === "RIFF" &&
		tag(8) === "WAVE" &&
		tag(12) === "fmt " &&
		view.getUint16(20, true) === 1 &&
		view.getUint16(22, true) === 1 &&
		view.getUint32(24, true) === 16_000 &&
		view.getUint16(34, true) === 16
	);
}

export async function transcribeAudio(
	token: string,
	session: ManagementSession,
	config: VoiceInputConfig,
	language: VoiceLanguage,
	wav: Uint8Array
): Promise<{ text: string; language: VoiceLanguage }> {
	if (!config.languages.includes(language)) throw new ManagementAuthError(400, "invalid_language");
	if (!isPcm16MonoWav(wav)) throw new ManagementAuthError(400, "unsupported_audio");

	const path =
		`/v1/bots/${config.botId}/audio/transcriptions` + (language === "rw" ? "/kinyarwanda" : "");
	const { data } = await callManagement(path, {
		method: "POST",
		binary: { bytes: wav, type: "audio/wav" },
		token,
		csrf: session.csrf_token,
		timeoutMs: TRANSCRIBE_TIMEOUT_MS,
	});

	const value = data as {
		text?: unknown;
		language?: unknown;
		segments?: unknown;
		audio_sha256?: unknown;
	} | null;
	const digest = createHash("sha256").update(wav).digest("hex");
	if (
		typeof value?.text !== "string" ||
		value.language !== language ||
		!Array.isArray(value.segments) ||
		value.audio_sha256 !== digest
	) {
		throw new ManagementAuthError(503, "invalid_transcription");
	}
	return { text: value.text.trim(), language };
}
