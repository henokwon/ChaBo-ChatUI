import { json } from "@sveltejs/kit";
import { sessionCookieOptions } from "$lib/server/auth";
import {
	SESSION_MAX_AGE_SECONDS,
	managementSessionCookieName,
	verifySignInCode,
} from "$lib/server/managementAuth";
import { signInStep } from "../signInStep";

export async function POST(event) {
	return signInStep(event, async ({ challenge_id, code }) => {
		const { token, session } = await verifySignInCode(challenge_id, code);
		event.cookies.set(managementSessionCookieName(), token, {
			...sessionCookieOptions,
			maxAge: SESSION_MAX_AGE_SECONDS,
		});
		const { email, name, role } = session.user;
		return json({ user: { email, name, role } }, { headers: { "cache-control": "no-store" } });
	});
}
