import { createRoot } from "react-dom/client";
import { leaveRoomForWindowButtons } from "./app/windowBar";
import { installTheme } from "./design-system/theme";
import { ScientificApp } from "./ScientificApp";
import "./styles/index.css";

// Development-only browser preview: `npm run dev`, then open /?fixture (demo workspace), /?fixture=empty (first run),
// /?fixture=reset (demo, discarding changes), /?kit (component gallery), /?tokens (the design tokens in both themes) or
// /?components (the version 2.0 components in both themes), /?shell (the workspace shell's frame with stand-in views),
// /?structure (a record with its secondary structure), /?figure (a figure as a picture), /?table (a table of a file) or
// /?text (a text of a file).
// import.meta.env.DEV is false in `vite build`, so neither the fixture nor the galleries are in the production bundle.
if (import.meta.env.DEV) {
	const mode = new URLSearchParams(location.search).get("fixture");
	if (mode !== null) {
		const { fixtureOptions, installFixture } = await import(
			"./fixture/runtime"
		);
		installFixture(
			fixtureOptions({
				seed: mode === "empty" ? "empty" : "demo",
				rich: true,
				latency: 80,
				storeKey: mode === "empty" ? "isd-fixture-empty" : "isd-fixture-demo",
				reset: mode === "reset" || mode === "empty",
			}),
		);
	}
}

installTheme();

const root = document.getElementById("root");
if (!root) throw new Error("Missing application root");
const dev = new URLSearchParams(location.search);
if (import.meta.env.DEV && dev.has("kit")) {
	const { KitGallery } = await import("./dev/KitGallery");
	createRoot(root).render(<KitGallery />);
} else if (import.meta.env.DEV && dev.has("components")) {
	const { ComponentGallery } = await import("./design-system/ComponentGallery");
	createRoot(root).render(<ComponentGallery />);
} else if (import.meta.env.DEV && dev.has("shell")) {
	const { ShellPage } = await import("./workspace/dev/ShellPage");
	createRoot(root).render(<ShellPage />);
} else if (import.meta.env.DEV && dev.has("structure")) {
	const { StructurePage } = await import(
		"./viewers/structure/dev/StructurePage"
	);
	createRoot(root).render(<StructurePage />);
} else if (import.meta.env.DEV && dev.has("figure")) {
	const { FigurePage } = await import("./viewers/figure/dev/FigurePage");
	createRoot(root).render(<FigurePage />);
} else if (import.meta.env.DEV && dev.has("table")) {
	const { TablePage } = await import("./viewers/table/dev/TablePage");
	createRoot(root).render(<TablePage />);
} else if (import.meta.env.DEV && dev.has("document")) {
	const { DocumentPage } = await import("./viewers/document/dev/DocumentPage");
	createRoot(root).render(<DocumentPage />);
} else if (import.meta.env.DEV && dev.has("array")) {
	const { ArrayPage } = await import("./viewers/array/dev/ArrayPage");
	createRoot(root).render(<ArrayPage />);
} else if (import.meta.env.DEV && dev.has("sequence")) {
	const { SequencePage } = await import("./viewers/sequence/dev/SequencePage");
	createRoot(root).render(<SequencePage />);
} else if (import.meta.env.DEV && dev.has("text")) {
	const { TextPage } = await import("./viewers/text/dev/TextPage");
	createRoot(root).render(<TextPage />);
} else if (import.meta.env.DEV && dev.has("tokens")) {
	const { TokenGallery } = await import("./design-system/TokenGallery");
	createRoot(root).render(<TokenGallery />);
} else {
	leaveRoomForWindowButtons();
	createRoot(root).render(<ScientificApp />);
}
