// Development-only page of the document viewer: `npm run dev`, then open /?document, or /?document=short for another of `DOCUMENTS`,
// where a stand-in answers as Studio does. `&file=` takes one or several of "slow", "refused" (the first time), "changed" and "gone",
// with commas. `&theme=dark` or `light` and `&width=…&height=…` set how it is shown. Not in the production bundle.
import { useEffect, useState } from "react";
import { Toaster, toast } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useAnnouncer } from "@/design-system/components";
import { copiesClean } from "@/design-system/markedCopy";
import { setThemePreference } from "@/design-system/theme";
import { base64, FIGURES } from "../../figure/dev/made";
import { readsOf } from "../../text/dev/made";
import type { ReadText } from "../../text/text";
import { DocumentFile } from "../DocumentFile";
import type { ReadPicture } from "../pictures";
import { DOCUMENTS, type DocumentName, made } from "./made";

const query = new URLSearchParams(location.search);
const theme = query.get("theme");
if (theme === "dark" || theme === "light") setThemePreference(theme);
const named = query.get("document") || "report";
const shown =
	DOCUMENTS[(named in DOCUMENTS ? named : "report") as DocumentName];
const cases = (query.get("file") ?? "").split(",");
let fails = cases.includes("refused");
let version = 1;
let text = Array.from({ length: shown.count }, (_, at) => shown.line(at)).join(
	"\n",
);
const reads = (made: typeof shown) =>
	readsOf(made, {
		wait: cases.includes("slow") ? 1200 : 30,
		state: cases.includes("gone") ? "gone" : "current",
		notes: () =>
			cases.includes("changed")
				? ["The file has changed since it was added to the project."]
				: [],
		readAs: () => "utf-8 lf",
		version: () => version,
		added: () => 0,
	});
let lines = reads(shown);
const asks: { limit?: number }[] = [];
window.documentAsked = asks;
const read: ReadText = async (asked) => {
	asks.push(asked);
	const page = await lines(asked);
	if (!fails) return page;
	fails = false;
	throw new Error("The file is missing or cannot be read.");
};
declare global {
	interface Window {
		/** What the tests do to the file: other words come in the place of some, or "" for all of it. */
		documentDev?: (words: string, others: string) => void;
		/** What was asked of the file, one after the other. */
		documentAsked?: { limit?: number }[];
		/** As when its tab is closed. */
		documentCloses?: () => void;
		/** Which pictures the document has asked for, and what there is for each path. */
		picturesDev?: { asked: string[]; of: { [path: string]: string } };
	}
}
window.documentDev = (words, others) => {
	text = words ? text.replace(words, () => others) : others;
	version++;
	lines = reads(made(shown.name, text));
};
const PICTURES: { [path: string]: keyof typeof FIGURES } = {
	"figures/by-group.png": "lines",
	"figures/volcano.png": "volcano",
	"figures/clear.png": "clear",
	"figures/small.png": "small",
	"figures/found by reads.svg": "lines",
	"./figures/all of them.png": "tall",
};
const pictures = { asked: [] as string[], of: PICTURES };
window.picturesDev = pictures;
const readPicture: ReadPicture = async (path) => {
	pictures.asked.push(path);
	await new Promise((done) =>
		setTimeout(done, cases.includes("slow") ? 1200 : 30),
	);
	const name = pictures.of[path];
	if (!name) throw new Error("There is no such file.");
	const { blob, ...sides } = await FIGURES[name]();
	return { ...sides, media_type: blob.type, data: await base64(blob) };
};
const FILE = { ref: "isd://studio/document", name: shown.name };

export function DocumentPage() {
	// As the window does for all that is in it.
	useEffect(copiesClean, []);
	const [announcer, say] = useAnnouncer();
	const [size] = useState(() => {
		const sizeOf = (side: string) => Number(query.get(side)) || undefined;
		return { width: sizeOf("width"), height: sizeOf("height") };
	});
	const [isOpen, setOpen] = useState(true);
	useEffect(() => {
		window.documentCloses = () => setOpen(false);
	}, []);
	return (
		<TooltipProvider>
			<main
				className="bg-ink-2 p-4 text-base text-chalk"
				style={{ width: size.width ?? "100vw", height: size.height ?? "100vh" }}
			>
				{isOpen && (
					<DocumentFile
						file={FILE}
						read={read}
						readPicture={readPicture}
						onTell={say}
						onSay={toast}
					/>
				)}
			</main>
			{announcer}
			<Toaster />
		</TooltipProvider>
	);
}
