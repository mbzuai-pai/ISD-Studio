// Development-only page of the text viewer: `npm run dev`, then open /?text, or /?text=script for another of `TEXTS`, where a stand-in
// answers as Studio does. `&file=` takes one or several of "slow", "refused" (the first time), "changed", "gone" and "live", with
// commas. `&theme=dark` or `light` and `&width=…&height=…` set how it is shown. Not in the production bundle.
import { useEffect, useState } from "react";
import { Toaster, toast } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useAnnouncer } from "@/design-system/components";
import { setThemePreference } from "@/design-system/theme";
import { TextFile } from "../TextFile";
import type { ReadText } from "../text";
import { readsOf, TEXTS, type TextName } from "./made";

declare global {
	interface Window {
		/** What the tests do to the file: it has another version, more lines, or its reads fail. */
		textDev?: {
			version: number;
			added: number;
			fails: boolean;
			notes: readonly string[];
			/** How its bytes are taken for lines. */
			readAs: string;
			/** So many letters of a line are given at most. */
			most?: number;
			asked: Parameters<ReadText>[0][];
			/** What is looked for only after a second and a half. */
			late?: string;
			/** It is written without a pause. */
			busy?: boolean;
			/** What is asked for as a whole is refused. */
			keeps?: boolean;
			/** The last lines of a file that was live. */
			ends?: () => void;
		};
	}
}

const query = new URLSearchParams(location.search);
const theme = query.get("theme");
if (theme === "dark" || theme === "light") setThemePreference(theme);
const named = query.get("text") || "log";
const name = (named in TEXTS ? named : "log") as TextName;
const cases = (query.get("file") ?? "").split(",");
const isLive = cases.includes("live");
const dev: NonNullable<Window["textDev"]> = {
	version: 1,
	added: 0,
	fails: cases.includes("refused"),
	notes: cases.includes("changed")
		? ["The file has changed since it was added to the project."]
		: [],
	readAs: "utf-8 lf",
	asked: [],
};
window.textDev = dev;
const writes = isLive
	? setInterval(() => {
			dev.added += 3;
		}, 1000)
	: undefined;
const lines = readsOf(TEXTS[name], {
	wait: cases.includes("slow") ? 1200 : 30,
	state: cases.includes("gone") ? "gone" : "current",
	notes: () => dev.notes,
	readAs: () => dev.readAs,
	version: () => dev.version,
	added: () => dev.added,
	most: () => dev.most,
	isBusy: () => dev.busy,
});
const read: ReadText = async (asked) => {
	dev.asked.push(asked);
	if (asked.find && asked.find === dev.late)
		await new Promise((done) => setTimeout(done, 1500));
	const page = await lines(asked);
	if (dev.keeps && asked.whole) throw new Error("The disk is not there.");
	if (dev.fails) {
		dev.fails = !cases.includes("refused");
		throw new Error("The file is missing or cannot be read.");
	}
	return page;
};
const FILE = { ref: "isd://studio/text", name: TEXTS[name].name };

export function TextPage() {
	const [announcer, say] = useAnnouncer();
	const [isWritten, setWritten] = useState(isLive);
	useEffect(() => {
		dev.ends = () => {
			clearInterval(writes);
			dev.added += 2;
			setWritten(false);
		};
	}, []);
	const [size] = useState(() => {
		const sizeOf = (side: string) => Number(query.get(side)) || undefined;
		return { width: sizeOf("width"), height: sizeOf("height") };
	});
	return (
		<TooltipProvider>
			<main
				className="bg-ink-2 p-4 text-base text-chalk"
				style={{ width: size.width ?? "100vw", height: size.height ?? "100vh" }}
			>
				<TextFile
					file={FILE}
					read={read}
					isLive={isWritten}
					onTell={say}
					onSay={toast}
				/>
			</main>
			{announcer}
			<Toaster />
		</TooltipProvider>
	);
}
