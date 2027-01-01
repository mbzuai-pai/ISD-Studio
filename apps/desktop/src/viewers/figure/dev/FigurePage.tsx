// Development-only page of the figure viewer: `npm run dev`, then open /?figure, or /?figure=lines for another of `FIGURES`, where a
// stand-in answers as Studio does. `&file=` takes one or several of "slow", "refused" (the first time), "never", "broken", "changed" and
// "gone", with commas. `&theme=dark` or `light` and `&width=…&height=…` set how it is shown. Not in the production bundle.
import { useState } from "react";
import { Toaster, toast } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useAnnouncer } from "@/design-system/components";
import { setThemePreference } from "@/design-system/theme";
import { type FigureAnswer, FigureFile } from "../FigureFile";
import type { Area } from "../view";
import { FIGURES, type FigureName } from "./made";

const query = new URLSearchParams(location.search);
const theme = query.get("theme");
if (theme === "dark" || theme === "light") setThemePreference(theme);
const first = (query.get("figure") || "volcano") as FigureName;
declare global {
	interface Window {
		figureDev?: {
			/** Another figure in its place, or none. */
			shows: (name: FigureName | undefined) => void;
			/** Whoever shows the viewer gives it another function to read with. */
			turns: () => void;
			/** Which of these was asked, each time. */
			asked: number[];
		};
	}
}
const cases = (query.get("file") ?? "").split(",");

const base64 = async (blob: Blob) => {
	let text = "";
	for (const one of new Uint8Array(await blob.arrayBuffer()))
		text += String.fromCharCode(one);
	return btoa(text);
};
const asked: number[] = [];
let isAgain = false;
async function read(ref: string): Promise<FigureAnswer> {
	if (cases.includes("slow"))
		await new Promise((done) => setTimeout(done, 1500));
	if (cases.includes("never") || (cases.includes("refused") && !isAgain)) {
		isAgain = true;
		throw new Error("The file is missing or cannot be read.");
	}
	const name = ref.split("/").at(-1) as FigureName;
	const { blob, width, height } = await (FIGURES[name] ?? FIGURES.volcano)();
	return {
		media_type: blob.type,
		width,
		height,
		data: cases.includes("broken") ? btoa("no picture") : await base64(blob),
		state: cases.includes("gone") ? "gone" : "current",
		notes: cases.includes("changed")
			? ["The file has changed since it was added to the project."]
			: [],
	};
}

export function FigurePage() {
	const [area, setArea] = useState<Area>();
	const [name, shows] = useState<FigureName | undefined>(first);
	const [turn, setTurn] = useState(0);
	window.figureDev = { shows, turns: () => setTurn((turn) => turn + 1), asked };
	const [announcer, say] = useAnnouncer();
	const sizeOf = (side: string) => {
		const size = Number(query.get(side));
		return size > 0 ? size : undefined;
	};
	return (
		<TooltipProvider>
			<main
				className="bg-ink-2 p-4 text-base text-chalk"
				style={{
					width: sizeOf("width") ?? "100vw",
					height: sizeOf("height") ?? "100vh",
				}}
			>
				{name && (
					<FigureFile
						file={{ ref: `isd://studio/figure/${name}`, name: "volcano.png" }}
						read={(ref) => {
							asked.push(turn);
							return read(ref);
						}}
						area={area}
						onArea={setArea}
						onTell={say}
						// A message of this kind is heard too.
						onSay={toast}
					/>
				)}
			</main>
			{announcer}
			<Toaster />
		</TooltipProvider>
	);
}
