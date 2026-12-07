import { json } from "@sveltejs/kit";
import { ManagementAuthError, requestSignInCode } from "$lib/server/managementAuth";
import { signInStep } from "../signInStep";

export async function POST(event) {
	return signInStep(event, async ({ email, password }) => {
		if (typeof email !== "string" || (password !== undefined && typeof password !== "string")) {
			throw new ManagementAuthError(400, "invalid_request");
		}
		const challenge = await requestSignInCode(email.trim(), password || undefined);
		return json(challenge, { status: 202, headers: { "cache-control": "no-store" } });
	});
}
