import { base } from "$app/paths";
import { redirect } from "@sveltejs/kit";
import {
	getManagementSession,
	managementAuthRequired,
	managementSessionCookieName,
	safeNextPath,
} from "$lib/server/managementAuth";

export async function load({ url, cookies }) {
	const next = safeNextPath(url.searchParams.get("next"), base);
	if (!managementAuthRequired()) redirect(303, next);

	let signedIn = false;
	try {
		signedIn = !!(await getManagementSession(cookies.get(managementSessionCookieName())));
	} catch {
		// The page reports the outage itself; sign-in attempts surface the same error.
	}
	if (signedIn) redirect(303, next);

	return { next, unavailable: url.searchParams.get("reason") === "unavailable" };
}
