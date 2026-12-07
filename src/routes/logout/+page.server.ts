import { base } from "$app/paths";
import { env } from "$env/dynamic/private";
import { collections } from "$lib/server/database";
import { sessionCookieOptions } from "$lib/server/auth";
import { logger } from "$lib/server/logger";
import {
	managementAuthRequired,
	managementSessionCookieName,
	signOutManagementSession,
} from "$lib/server/managementAuth";
import { redirect } from "@sveltejs/kit";

export const actions = {
	async default({ cookies, locals }) {
		await collections.sessions.deleteOne({ sessionId: locals.sessionId });

		// The attributes have to match the ones the cookie was set with, otherwise the browser
		// keeps it — hence reusing `sessionCookieOptions` instead of duplicating them here.
		cookies.delete(env.COOKIE_NAME, sessionCookieOptions);

		if (managementAuthRequired()) {
			try {
				await signOutManagementSession(cookies.get(managementSessionCookieName()));
			} catch (err) {
				// The local cookie is still removed; the upstream session expires on its own.
				logger.error(err, "Management sign-out failed");
			}
			cookies.delete(managementSessionCookieName(), sessionCookieOptions);
			redirect(303, `${base}/signin`);
		}
		redirect(303, `${base}/`);
	},
};
