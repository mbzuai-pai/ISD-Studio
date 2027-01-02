// The sequence viewer with files that were made up, for `npm run dev`: /?sequence=library, aligned, folded, genome, proteins, primers,
// one or odd.
import { useState } from "react";
import { Toaster, toast } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useAnnouncer } from "@/design-system/components";
import { setThemePreference } from "@/design-system/theme";
import { SequenceFile } from "../SequenceFile";
import type {
	Window as Asked,
	FindInSequences,
	ReadSequences,
} from "../sequence";
import { isFile, standIn } from "./made";

declare global {
	interface Window {
		/** What the tests do to the file: it has another version, its reads fail, or they wait. */
		sequenceDev?: {
			version: number;
			/** So many records were written before the others. */
			before: number;
			fails: boolean;
			holds: boolean;
			asked: Asked[];
			sought: Parameters<FindInSequences>[0][];
		};
	}
}

const query = new URLSearchParams(location.search);
const theme = query.get("theme");
if (theme === "dark" || theme === "light") setThemePreference(theme);
const named = query.get("sequence") || "library";
const cases = (query.get("file") ?? "").split(",");
const dev: NonNullable<Window["sequenceDev"]> = {
	version: 1,
	before: 0,
	fails: cases.includes("refused"),
	holds: cases.includes("held"),
	asked: [],
	sought: [],
};
window.sequenceDev = dev;
const studio = standIn(isFile(named) ? named : "library", {
	wait: cases.includes("slow") ? 1200 : 20,
	state: cases.includes("gone") ? "gone" : "current",
	notes: cases.includes("changed")
		? ["The file has changed since it was added to the project."]
		: [],
	version: () => dev.version,
	before: () => dev.before,
});
const stands = async () => {
	while (dev.holds) await new Promise((done) => setTimeout(done, 20));
	if (!dev.fails) return;
	dev.fails = !cases.includes("refused");
	throw new Error("The file is missing or cannot be read.");
};
const read: ReadSequences = async (asked) => {
	dev.asked.push(asked);
	await stands();
	return studio.read(asked);
};
const find: FindInSequences = async (asked) => {
	dev.sought.push(asked);
	await stands();
	return studio.find(asked);
};
const ENDS: Record<string, string> = {
	aligned: "tRNA.afa",
	folded: "hairpins.fa",
	genome: "genome.fa",
	proteins: "binders.faa",
	primers: "primers.fa",
	one: "16S.fa",
};
const FILE = {
	ref: "isd://studio/sequence",
	name: ENDS[named] ?? `${named}.fasta`,
};

export function SequencePage() {
	const [announcer, say] = useAnnouncer();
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
				<SequenceFile
					file={FILE}
					read={read}
					find={find}
					onTell={say}
					onSay={toast}
				/>
			</main>
			{announcer}
			<Toaster />
		</TooltipProvider>
	);
}
