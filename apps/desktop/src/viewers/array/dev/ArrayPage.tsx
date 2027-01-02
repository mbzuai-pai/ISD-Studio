// Development-only page of the viewer of arrays: `npm run dev`, then open /?array, or /?array=pairs for another of the files in
// `made.ts`, where a stand-in answers as Studio does. `&file=` takes one or several of "slow", "held" (until a test lets them go), "refused" (the
// first time), "unsummed", "part" (more arrays than are listed), "changed" and "gone", with commas. `&theme=dark` or `light` and `&width=…&height=…` set how it is shown. Not in the production bundle.
import { useState } from "react";
import { Toaster, toast } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useAnnouncer } from "@/design-system/components";
import { setThemePreference } from "@/design-system/theme";
import { ArrayFile } from "../ArrayFile";
import type { Asked, ReadArray } from "../array";
import { isFile, standIn } from "./made";

declare global {
	interface Window {
		/** What the tests do to the file: it has another version, its reads fail, or what is asked of it waits: all of it, what all values come to, or that and the cells too. */
		arrayDev?: {
			version: number;
			fails: boolean;
			holds?: "all" | "summary" | "cells";
			asked: Asked[];
			/** Another file is shown in the same pane. */
			other?: () => void;
		};
	}
}

const query = new URLSearchParams(location.search);
const theme = query.get("theme");
if (theme === "dark" || theme === "light") setThemePreference(theme);
const named = query.get("array") || "embeddings";
const cases = (query.get("file") ?? "").split(",");
const dev: NonNullable<Window["arrayDev"]> = {
	version: 1,
	fails: cases.includes("refused"),
	holds: cases.includes("held") ? "summary" : undefined,
	asked: [],
};
window.arrayDev = dev;
const isSlow = cases.includes("slow");
const studio = standIn(isFile(named) ? named : "embeddings", {
	wait: isSlow ? 1200 : 20,
	slow: isSlow ? 4000 : 150,
	state: cases.includes("gone") ? "gone" : "current",
	notes: cases.includes("changed")
		? ["The file has changed since it was added to the project."]
		: [],
	isUnsummed: cases.includes("unsummed"),
	more: cases.includes("part") ? 2000 : 0,
	version: () => dev.version,
});
const fails = () => {
	if (!dev.fails) return;
	dev.fails = !cases.includes("refused");
	throw new Error("The file is missing or cannot be read.");
};
const read: ReadArray = async (asked) => {
	dev.asked.push(asked);
	while (
		dev.holds === "all" ||
		(dev.holds && asked.summary) ||
		(dev.holds === "cells" && asked.down)
	)
		await new Promise((done) => setTimeout(done, 20));
	const page = await studio.read(asked);
	fails();
	return page;
};
const readAll = async () => {
	const all = await studio.readAll();
	fails();
	return all;
};
const ENDS: Record<string, string> = {
	embeddings: "results.npz",
	model: "model.safetensors",
	odd: "odd.npz",
	training: "training.npz",
};
const FILE = { ref: "isd://studio/array", name: ENDS[named] ?? `${named}.npy` };

export function ArrayPage() {
	const [announcer, say] = useAnnouncer();
	const [file, setFile] = useState(FILE);
	dev.other = () => setFile({ ...FILE, ref: `${FILE.ref}/other` });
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
				<ArrayFile
					file={file}
					readAll={readAll}
					read={read}
					onTell={say}
					onSay={toast}
				/>
			</main>
			{announcer}
			<Toaster />
		</TooltipProvider>
	);
}
