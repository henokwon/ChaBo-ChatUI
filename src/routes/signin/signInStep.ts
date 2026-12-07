import { env as envPublic } from "$env/dynamic/public";
import { json, type RequestEvent } from "@sveltejs/kit";
import { logger } from "$lib/server/logger";
import { ManagementAuthError, managementAuthRequired } from "$lib/server/managementAuth";

function failure(status: number, code: string) {
	return json({ error: { code } }, { status, headers: { "cache-control": "no-store" } });
}

function sameOrigin(event: RequestEvent) {
	const origin = event.request.headers.get("origin");
	if (!origin) return false;
	const allowed = [event.url.origin];
	if (envPublic.PUBLIC_ORIGIN && URL.canParse(envPublic.PUBLIC_ORIGIN)) {
		allowed.push(new URL(envPublic.PUBLIC_ORIGIN).origin);
	}
	return allowed.includes(origin);
}

/** Validates a sign-in step request and maps management errors to `{ error: { code } }`. */
export async function signInStep(
	event: RequestEvent,
	step: (body: Record<string, unknown>) => Promise<Response>
): Promise<Response> {
	if (!managementAuthRequired()) return failure(404, "not_found");
	if (!sameOrigin(event)) return failure(403, "origin_denied");
	if (event.request.headers.get("content-type")?.split(";")[0] !== "application/json") {
		return failure(415, "unsupported_media_type");
	}

	let body: unknown;
	try {
		body = await event.request.json();
	} catch {
		return failure(400, "invalid_request");
	}
	if (!body || typeof body !== "object" || Array.isArray(body)) {
		return failure(400, "invalid_request");
	}

	try {
		return await step(body as Record<string, unknown>);
	} catch (err) {
		if (err instanceof ManagementAuthError) {
			if (err.status >= 500) logger.error({ code: err.code }, "Management sign-in step failed");
			return failure(err.status, err.code);
		}
		logger.error(err, "Unexpected sign-in failure");
		return failure(503, "management_unavailable");
	}
}
