import { describe, expect, it } from "vitest";
import {
	MAX_FILE_BYTES,
	fileRejection,
	fileTypeName,
	fileTypeNames,
	isAcceptedFile,
	withMimeType,
} from "./acceptedFile";

const accepted = [
	"application/pdf",
	"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
	"text/plain",
	"text/markdown",
];

describe("accepted attachments", () => {
	it("matches by MIME type", () => {
		expect(isAcceptedFile(new File(["x"], "a.pdf", { type: "application/pdf" }), accepted)).toBe(
			true
		);
		expect(isAcceptedFile(new File(["x"], "a.png", { type: "image/png" }), accepted)).toBe(false);
	});

	it("falls back to the extension when the browser reports no useful type", () => {
		expect(isAcceptedFile(new File(["# x"], "notes.md", { type: "" }), accepted)).toBe(true);
		expect(
			isAcceptedFile(new File(["x"], "Report.DOCX", { type: "application/octet-stream" }), accepted)
		).toBe(true);
		expect(isAcceptedFile(new File(["x"], "data.csv", { type: "" }), accepted)).toBe(false);
	});

	it("explains rejections with short type names", () => {
		expect(fileTypeNames(accepted)).toEqual(["pdf", "docx", "txt", "md"]);
		expect(fileRejection(new File(["x"], "photo.png", { type: "image/png" }), accepted)).toBe(
			"photo.png can't be attached. Use pdf, docx, txt, md."
		);
		const big = new File([new Uint8Array(MAX_FILE_BYTES + 1)], "big.pdf", {
			type: "application/pdf",
		});
		expect(fileRejection(big, accepted)).toBe("big.pdf is larger than 10 MB.");
		expect(fileRejection(new File(["x"], "ok.txt", { type: "text/plain" }), accepted)).toBeNull();
	});

	it("fills in a missing MIME type from the extension", async () => {
		const fixed = withMimeType(new File(["# x"], "notes.md", { type: "" }));
		expect(fixed.type).toBe("text/markdown");
		expect(fixed.name).toBe("notes.md");
		expect(await fixed.text()).toBe("# x");

		const pdf = new File(["x"], "a.pdf", { type: "application/pdf" });
		expect(withMimeType(pdf)).toBe(pdf);
		expect(withMimeType(new File(["x"], "data.csv", { type: "" })).type).toBe("");
	});

	it("names single MIME types", () => {
		expect(
			fileTypeName("application/vnd.openxmlformats-officedocument.wordprocessingml.document")
		).toBe("docx");
		expect(fileTypeName("")).toBe("file");
	});
});
