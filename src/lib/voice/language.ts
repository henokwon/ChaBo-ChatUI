import { browser } from "$app/environment";
import { writable } from "svelte/store";

const STORAGE_KEY = "chabo-voice-language";

function initial(): string {
	if (!browser) return "en";
	try {
		const saved = localStorage.getItem(STORAGE_KEY);
		if (saved) return saved;
	} catch {
		// Storage can be unavailable (privacy modes, blocked third-party storage).
	}
	return navigator.language.toLowerCase().startsWith("rw") ? "rw" : "en";
}

/**
 * Spoken language for voice input. Kept outside the mic button, which ChatWindow unmounts while
 * an answer is generating, and remembered per browser.
 */
export const voiceLanguage = writable(initial());

if (browser) {
	voiceLanguage.subscribe((code) => {
		try {
			localStorage.setItem(STORAGE_KEY, code);
		} catch {
			// Not persisting is acceptable; the choice still lasts for this page.
		}
	});
}
