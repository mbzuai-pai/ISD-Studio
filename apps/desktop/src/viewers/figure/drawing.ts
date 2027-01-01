// How large a drawing of lines is. One that does not say it is given the size of its view box: the browsers would each take another one,
// and an area of it would be another place in each.

/** A length that is one: not a share of what the drawing stands in, and not nothing. */
const isLength = (value: string | null) =>
	/^\s*\+?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?(?:px|pt|pc|mm|cm|in|q|em|ex|ch|rem)?\s*$/i.test(
		value ?? "",
	) && Number.parseFloat(value ?? "") > 0;

/** What a browser takes where nothing says it. */
const NONE = { width: "300", height: "150" };

function textOf(bytes: Uint8Array) {
	const head = String.fromCharCode(...bytes.slice(0, 200));
	const named = /^\s*<\?xml[^>]*encoding=["']([\w.-]+)["']/.exec(head)?.[1];
	const marked = head.startsWith("\xfe\xff")
		? "utf-16be"
		: head.startsWith("\xff\xfe")
			? "utf-16le"
			: undefined;
	return new TextDecoder(marked ?? named ?? "utf-8", { fatal: true }).decode(
		bytes,
	);
}

/** The file as it is where it says how large it is, or where it cannot be read as a drawing. */
export function sized(bytes: Uint8Array<ArrayBuffer>): BlobPart {
	try {
		const all = new DOMParser().parseFromString(textOf(bytes), "image/svg+xml");
		const root = all.documentElement;
		// A damaged one would come out mended, with the parser's own words in it.
		if (root.localName !== "svg" || all.querySelector("parsererror"))
			return bytes;
		const sides = ["width", "height"] as const;
		if (sides.every((side) => isLength(root.getAttribute(side)))) return bytes;
		const [, , width, height] = (root.getAttribute("viewBox") ?? "")
			.trim()
			.split(/[\s,]+/)
			.map(Number);
		const view = width > 0 && height > 0 && { width, height };
		for (const side of sides) {
			const own = root.getAttribute(side);
			root.setAttribute(
				side,
				view ? String(view[side]) : isLength(own) ? (own ?? "") : NONE[side],
			);
		}
		// Without what stood before it, which may name another encoding than these letters have by now.
		return new XMLSerializer().serializeToString(root);
	} catch {
		return bytes;
	}
}
