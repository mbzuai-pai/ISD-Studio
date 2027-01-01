// Development-only page of the table viewer: `npm run dev`, then open /?table, or /?table=wide for another of `TABLES`, where a
// stand-in answers as Studio does. `&file=` takes one or several of "slow", "refused" (the first time), "changed" and "gone", with
// commas. `&theme=dark` or `light` and `&width=…&height=…` set how it is shown. Not in the production bundle.
import { useState } from "react";
import { Toaster, toast } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useAnnouncer } from "@/design-system/components";
import { setThemePreference } from "@/design-system/theme";
import { TableFile } from "../TableFile";
import type { ReadTable } from "../table";
import { readsOf, TABLES, type TableName } from "./made";

declare global {
	interface Window {
		/** What the tests do to the file: it has another version, or its reads fail. */
		tableDev?: { version: number; fails: boolean; asked: unknown[] };
	}
}

const query = new URLSearchParams(location.search);
const theme = query.get("theme");
if (theme === "dark" || theme === "light") setThemePreference(theme);
const named = query.get("table") || "expression";
const name = (named in TABLES ? named : "expression") as TableName;
const cases = (query.get("file") ?? "").split(",");
const dev = {
	version: 1,
	fails: cases.includes("refused"),
	asked: [] as unknown[],
};
window.tableDev = dev;
const rows = readsOf(name, {
	wait: cases.includes("slow") ? 1200 : 30,
	state: cases.includes("gone") ? "gone" : "current",
	notes: (cases.includes("changed")
		? ["The file has changed since it was added to the project."]
		: []) as never[],
	version: () => dev.version,
});
const read: ReadTable = async (asked) => {
	dev.asked.push(asked);
	const page = await rows(asked);
	if (dev.fails) {
		dev.fails = !cases.includes("refused");
		throw new Error("The file is missing or cannot be read.");
	}
	return page;
};
const FILE = { ref: "isd://studio/table", name: "results.csv" };

export function TablePage() {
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
				<TableFile file={FILE} read={read} onTell={say} onSay={toast} />
			</main>
			{announcer}
			<Toaster />
		</TooltipProvider>
	);
}
