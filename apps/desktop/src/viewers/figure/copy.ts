// A figure, or an area of it, as a picture for the clipboard: what a slide or a message takes.
import type { Area } from "./view";

/** A drawing of lines has no pixels of its own: it is copied this large, along its longer side. */
const DRAWN = 3000;

async function cut(src: string, area: Area, isDrawn: boolean): Promise<Blob> {
	const image = new Image();
	image.src = src;
	await image.decode();
	const by = isDrawn
		? Math.max(1, DRAWN / Math.max(area.width, area.height))
		: 1;
	const canvas = document.createElement("canvas");
	canvas.width = Math.round(area.width * by);
	canvas.height = Math.round(area.height * by);
	const on = canvas.getContext("2d");
	if (on) {
		// On paper, as it is seen here: without it black axes are lost on a dark slide.
		on.fillStyle = "#fff";
		on.fillRect(0, 0, canvas.width, canvas.height);
	}
	// The whole figure, moved: a part of a drawing of lines cannot be asked for by its pixels everywhere.
	on?.drawImage(
		image,
		-area.x * by,
		-area.y * by,
		image.naturalWidth * by,
		image.naturalHeight * by,
	);
	const blob = await new Promise<Blob | null>((done) =>
		canvas.toBlob(done, "image/png"),
	);
	if (!blob) throw new Error("no picture came of it");
	return blob;
}

/** Rejects with an error whose message is a sentence for a person. */
export async function copies(src: string, area: Area, isDrawn: boolean) {
	let isCut = true;
	const picture = cut(src, area, isDrawn).catch((error: unknown) => {
		isCut = false;
		throw error;
	});
	try {
		// WebKit lets a page write only in the press itself, so the clipboard is given what is still to come.
		await navigator.clipboard.write([
			new ClipboardItem({ "image/png": picture }),
		]);
	} catch {
		throw new Error(
			isCut
				? "Not copied: the system did not take it."
				: "Not copied: it is too large. An area of it can be copied.",
		);
	}
}
