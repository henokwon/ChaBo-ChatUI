import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "$env/dynamic/private";
import { pcmWav } from "$lib/voice/wav";
import type { ManagementSession, ManagementUser } from "./managementAuth";
import {
	canUseVoiceInput,
	isPcm16MonoWav,
	transcribeAudio,
	voiceInputConfig,
} from "./managementVoice";

const token = "a".repeat(64);
const editor: ManagementUser = {
	id: "c".repeat(32),
	email: "ada@example.test",
	name: "Ada",
	role: "editor",
	bot_ids: ["chabo"],
};
const session: ManagementSession = { user: editor, csrf_token: "csrf-1", expires_at: 0 };
const config = { botId: "chabo", languages: ["en", "rw"] as ("en" | "rw")[] };
const wav = pcmWav(new Float32Array(16_000).fill(0.25));
const digest = createHash("sha256").update(wav).digest("hex");

function jsonResponse(status: number, body: unknown) {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
	Object.assign(env, {
		MANAGEMENT_AUTH_REQUIRED: "true",
		MANAGEMENT_API_URL: "http://management.internal/management",
		MANAGEMENT_AUTH_ORIGIN: "https://chat.example.test",
		MANAGEMENT_VOICE_BOT_ID: "chabo",
		MANAGEMENT_VOICE_LANGUAGES: "en,rw",
	});
	fetchMock = vi.fn();
	vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("voice input configuration", () => {
	it("is off without sign-in or a valid bot", () => {
		expect(voiceInputConfig()).toEqual({ botId: "chabo", languages: ["en", "rw"] });
		env.MANAGEMENT_VOICE_BOT_ID = "Not A Bot!";
		expect(voiceInputConfig()).toBeNull();
		env.MANAGEMENT_VOICE_BOT_ID = "chabo";
		env.MANAGEMENT_AUTH_REQUIRED = "false";
		expect(voiceInputConfig()).toBeNull();
	});

	it("ignores unknown languages", () => {
		env.MANAGEMENT_VOICE_LANGUAGES = "rw, fr,rw";
		expect(voiceInputConfig()?.languages).toEqual(["rw"]);
	});

	it("is offered only to editors and above assigned to the bot", () => {
		expect(canUseVoiceInput(editor, config)).toBe(true);
		expect(canUseVoiceInput({ ...editor, role: "frontend" }, config)).toBe(false);
		expect(canUseVoiceInput({ ...editor, bot_ids: [] }, config)).toBe(false);
		expect(canUseVoiceInput({ ...editor, role: "super_admin", bot_ids: [] }, config)).toBe(true);
		expect(canUseVoiceInput(undefined, config)).toBe(false);
	});
});

describe("WAV handling", () => {
	it("encodes 16 kHz mono PCM16 that the service accepts", () => {
		expect(wav.byteLength).toBe(44 + 32_000);
		expect(isPcm16MonoWav(wav)).toBe(true);
		const view = new DataView(wav.buffer);
		expect(view.getInt16(44, true)).toBe(Math.round(0.25 * 32767));
	});

	it("rejects other sample rates and non-WAV bytes", () => {
		expect(isPcm16MonoWav(pcmWav(new Float32Array(4_410), 44_100))).toBe(false);
		expect(isPcm16MonoWav(new TextEncoder().encode("not audio".padEnd(64)))).toBe(false);
	});
});

describe("transcribeAudio", () => {
	it("posts raw WAV with the session cookie, origin and CSRF token", async () => {
		fetchMock.mockResolvedValue(
			jsonResponse(200, {
				text: " What is ChaBo? ",
				language: "en",
				segments: [],
				audio_sha256: digest,
			})
		);

		await expect(transcribeAudio(token, session, config, "en", wav)).resolves.toEqual({
			text: "What is ChaBo?",
			language: "en",
		});

		const [url, init] = fetchMock.mock.calls[0];
		expect(url).toBe("http://management.internal/management/v1/bots/chabo/audio/transcriptions");
		expect(init.method).toBe("POST");
		expect(init.body).toBe(wav);
		expect(init.headers).toMatchObject({
			cookie: `__Secure-chabo_session=${token}`,
			origin: "https://chat.example.test",
			"content-type": "audio/wav",
			"x-csrf-token": "csrf-1",
		});
	});

	it("uses the Kinyarwanda route", async () => {
		fetchMock.mockResolvedValue(
			jsonResponse(200, {
				text: "ChaBo ni iki?",
				language: "rw",
				segments: [],
				audio_sha256: digest,
			})
		);
		await transcribeAudio(token, session, config, "rw", wav);
		expect(fetchMock.mock.calls[0][0]).toMatch(/\/audio\/transcriptions\/kinyarwanda$/);
	});

	it("rejects a transcript for different audio", async () => {
		fetchMock.mockResolvedValue(
			jsonResponse(200, { text: "hi", language: "en", segments: [], audio_sha256: "0".repeat(64) })
		);
		await expect(transcribeAudio(token, session, config, "en", wav)).rejects.toMatchObject({
			status: 503,
			code: "invalid_transcription",
		});
	});

	it("passes management errors through and never uploads unsupported audio", async () => {
		fetchMock.mockResolvedValue(jsonResponse(429, { error: { code: "busy" } }));
		await expect(transcribeAudio(token, session, config, "en", wav)).rejects.toMatchObject({
			status: 429,
			code: "busy",
		});

		fetchMock.mockClear();
		await expect(
			transcribeAudio(token, session, config, "en", new Uint8Array(10))
		).rejects.toMatchObject({ status: 400, code: "unsupported_audio" });
		expect(fetchMock).not.toHaveBeenCalled();
	});
});
