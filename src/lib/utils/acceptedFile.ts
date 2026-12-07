/** The server rejects larger attachments (`conversation/[id]/+server.ts`). */
export const MAX_FILE_BYTES = 10 * 1024 * 1024;

/** Extensions for MIME types that browsers often report as empty or generic. */
const EXTENSIONS: Record<string, string[]> = {
	"application/pdf": [".pdf"],
	"application/vnd.openxmlformats-officedocument.wordprocessingml.document": [".docx"],
	"application/msword": [".doc"],
	"text/plain": [".txt", ".text"],
	"text/markdown": [".md", ".markdown"],
	"application/geojson": [".geojson", ".json"],
	"image/*": [".jpg", ".jpeg", ".png", ".gif", ".webp", ".svg"],
};

const TYPE_NAMES: Record<string, string> = {
	"application/geojson": "geojson",
	"text/plain": "txt",
	"text/markdown": "md",
	"application/pdf": "pdf",
	"application/msword": "doc",
	"application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
};

export function extensionsFor(mimeType: string): string[] {
	return EXTENSIONS[mimeType] ?? [];
}

/** Short names for accepted types, e.g. ["pdf", "docx", "txt", "md"]. */
export function fileTypeNames(mimeTypes: string[]): string[] {
	return [
		...new Set(
			mimeTypes.map((mimeType) => {
				if (TYPE_NAMES[mimeType]) return TYPE_NAMES[mimeType];
				if (mimeType.startsWith("image/")) return "image";
				if (mimeType.startsWith("text/")) return "text";
				const subtype = mimeType.split("/")[1];
				return subtype && subtype !== "*" ? subtype : "file";
			})
		),
	];
}

function mimeMatches(accepted: string, actual: string) {
	const [type, subtype] = accepted.split("/");
	const [fileType, fileSubtype] = actual.split("/");
	return (type === "*" || type === fileType) && (subtype === "*" || subtype === fileSubtype);
}

/** Matches by MIME type, or by extension when the browser reports no specific type. */
export function isAcceptedFile(file: File, mimeTypes: string[]): boolean {
	if (file.type && mimeTypes.some((accepted) => mimeMatches(accepted, file.type))) return true;
	const name = file.name.toLowerCase();
	return mimeTypes.some((accepted) => extensionsFor(accepted).some((ext) => name.endsWith(ext)));
}

/** Short name for one MIME type, e.g. "docx" for the Word MIME type. */
export function fileTypeName(mimeType: string): string {
	return mimeType ? fileTypeNames([mimeType])[0] : "file";
}

/** Returns the file with its MIME type filled in from the extension when the browser left it empty. */
export function withMimeType(file: File): File {
	if (file.type && file.type !== "application/octet-stream") return file;
	const name = file.name.toLowerCase();
	const match = Object.entries(EXTENSIONS).find(
		([mimeType, extensions]) =>
			!mimeType.endsWith("/*") && extensions.some((ext) => name.endsWith(ext))
	);
	return match
		? new File([file], file.name, { type: match[0], lastModified: file.lastModified })
		: file;
}

/** A user-facing reason the file cannot be attached, or null when it can. */
export function fileRejection(file: File, mimeTypes: string[]): string | null {
	if (!isAcceptedFile(file, mimeTypes)) {
		return `${file.name} can't be attached. Use ${fileTypeNames(mimeTypes).join(", ")}.`;
	}
	if (file.size > MAX_FILE_BYTES) return `${file.name} is larger than 10 MB.`;
	return null;
}
