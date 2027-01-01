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
	// The whole figure, moved: a part of a drawing of lines cannot be asked for by its pixels everywhere.
	canvas
		.getContext("2d")
		?.drawImage(
			image,
			-area.x * by,
			-area.y * by,
			image.naturalWidth * by,
			image.naturalHeight * by,
		);
	const blob = await new Promise<Blob | null>((done) =>
		canvas.toBlob(done, "image/png"),
	);
	if (!blob) throw new Error("The figure is too large to be copied.");
	return blob;
}

/** WebKit lets a page write only in the press itself, so the clipboard is given what is still to come. */
export const copies = (src: string, area: Area, isDrawn: boolean) =>
	navigator.clipboard.write([
		new ClipboardItem({ "image/png": cut(src, area, isDrawn) }),
	]);
