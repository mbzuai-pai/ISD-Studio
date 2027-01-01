// A figure, or an area of it, as a picture for the clipboard: what a slide or a message takes.
import type { Size } from "../structure/view";
import type { Area } from "./view";

/** A drawing of lines has no pixels of its own: it is copied this large, along its longer side. */
const DRAWN = 3000;

/** Rejects with the end of the sentence "Not copied: …". */
export async function cut(
	{ src, width, height, isDrawn }: { src: string; isDrawn: boolean } & Size,
	area: Area,
): Promise<Blob> {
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
		// The whole figure, moved: a part of a drawing of lines cannot be asked for by its pixels everywhere.
		on.drawImage(image, -area.x * by, -area.y * by, width * by, height * by);
	}
	const blob = await new Promise<Blob | null>((done) => {
		try {
			canvas.toBlob(done, "image/png");
		} catch {
			// A drawing with a piece of a web page in it may be shown, and its pixels are kept from the window.
			throw new Error(
				"the browser does not let parts of this drawing be read.",
			);
		}
	});
	if (!blob)
		throw new Error(
			area.width < width || area.height < height
				? "it is too large. A smaller area can be copied."
				: "it is too large. An area of it can be copied.",
		);
	return blob;
}
