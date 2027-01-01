// Development-only page of the structure viewer: `npm run dev`, then open /?structure, or /?structure=large for another record of
// `records.ts`. `&theme=dark` or `light` and `&width=…&height=…` set how it is shown, `&tracks=none` leaves the values out, and
// `&tracks=9` adds so many more; `&tracks=unusual` has those that a view can go wrong with.
// `&model` puts a 3D model beside the drawing, and `&model=complex` one as files from a crystal are; in `&model=bound` a ligand, an ion and a protein touch it, and `&model=three` has the RNA once more. It follows the address without loading again, as a tab does whose record changes. Not in the production bundle.
import { useMemo, useSyncExternalStore } from "react";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setThemePreference } from "@/design-system/theme";
import { boundOf, complexOf, modelOf, threeOf } from "../../model/dev/made";
import { RecordView } from "../RecordView";
import { FilesPage } from "./FilesPage";
import {
	featuresOf,
	RECORDS,
	type RecordName,
	tracksOf,
	unusualOf,
} from "./records";

const theme = new URLSearchParams(location.search).get("theme");
if (theme === "dark" || theme === "light") setThemePreference(theme);

const MODELS: { [name: string]: typeof modelOf | undefined } = {
	complex: complexOf,
	bound: boundOf,
	three: threeOf,
};

const follows = (changed: () => void) => {
	addEventListener("popstate", changed);
	return () => removeEventListener("popstate", changed);
};

export function StructurePage() {
	const search = useSyncExternalStore(follows, () => location.search);
	const query = new URLSearchParams(search);
	const name = (query.get("structure") || "RNA-001") as RecordName;
	const record = RECORDS[name] ?? RECORDS["RNA-001"];
	const wanted = query.get("tracks");
	const tracks = useMemo(
		() =>
			wanted === "none"
				? undefined
				: wanted === "unusual"
					? unusualOf(record)
					: [...tracksOf(record), ...featuresOf(record, Number(wanted) || 0)],
		[record, wanted],
	);
	const model = query.get("model");
	const files = query.get("files");
	const linked = useMemo(
		() => (model === null ? undefined : (MODELS[model] ?? modelOf)(record)),
		[record, model],
	);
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
				{files === null ? (
					<RecordView record={record} tracks={tracks} linked={linked} />
				) : (
					<FilesPage cases={files} />
				)}
			</main>
			<Toaster />
		</TooltipProvider>
	);
}
