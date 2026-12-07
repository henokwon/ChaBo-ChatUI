import { env as envPublic } from "$env/dynamic/public";
import { json, type RequestHandler } from "@sveltejs/kit";
import { logger } from "$lib/server/logger";
import {
	ManagementAuthError,
	getManagementSession,
	managementSessionCookieName,
} from "$lib/server/managementAuth";
import {
	MAX_WAV_BYTES,
	canUseVoiceInput,
	isVoiceLanguage,
	transcribeAudio,
	voiceInputConfig,
} from "$lib/server/managementVoice";

function failure(status: number, code: string) {
	return json({ error: { code } }, { status, headers: { "cache-control": "no-store" } });
}

function sameOrigin(request: Request, url: URL) {
	const origin = request.headers.get("origin");
	if (!origin) return false;
	const allowed = [url.origin];
	if (envPublic.PUBLIC_ORIGIN && URL.canParse(envPublic.PUBLIC_ORIGIN)) {
		allowed.push(new URL(envPublic.PUBLIC_ORIGIN).origin);
	}
	return allowed.includes(origin);
}

async function readBounded(request: Request, limit: number): Promise<Uint8Array | null> {
	if (Number(request.headers.get("content-length")) > limit) return null;
	const reader = request.body?.getReader();
	if (!reader) return new Uint8Array();
	const chunks: Uint8Array[] = [];
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.byteLength;
		if (size > limit) {
			await reader.cancel();
			return null;
		}
		chunks.push(value);
	}
	const bytes = new Uint8Array(size);
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return bytes;
}

export const POST: RequestHandler = async ({ request, url, cookies, locals }) => {
	const config = voiceInputConfig();
	if (!config) return failure(404, "not_found");
	if (!sameOrigin(request, url)) return failure(403, "origin_denied");
	if (!canUseVoiceInput(locals.managementUser, config)) return failure(403, "forbidden");

	const language = url.searchParams.get("language");
	if (!isVoiceLanguage(language)) return failure(400, "invalid_language");
	if (request.headers.get("content-type")?.split(";")[0] !== "audio/wav") {
		return failure(415, "unsupported_media_type");
	}

	const wav = await readBounded(request, MAX_WAV_BYTES);
	if (!wav) return failure(413, "audio_too_large");

	try {
		const token = cookies.get(managementSessionCookieName());
		const session = await getManagementSession(token);
		if (!token || !session) return failure(401, "unauthorized");
		const transcript = await transcribeAudio(token, session, config, language, wav);
		return json(transcript, { headers: { "cache-control": "no-store" } });
	} catch (err) {
		if (err instanceof ManagementAuthError) {
			if (err.status >= 500) logger.error({ code: err.code }, "Voice transcription failed");
			return failure(err.status, err.code);
		}
		logger.error(err, "Unexpected voice transcription failure");
		return failure(503, "transcription_unavailable");
	}
};
