import { createRoot } from "react-dom/client";
import { ScientificApp } from "./ScientificApp";
import "./styles/index.css";

// Development-only browser preview: `npm run dev`, then open /?fixture (demo workspace), /?fixture=empty (first run),
// /?fixture=reset (demo, discarding changes) or /?kit (component gallery). import.meta.env.DEV is false in
// `vite build`, so neither the fixture nor the gallery is in the production bundle.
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

const root = document.getElementById("root");
if (!root) throw new Error("Missing application root");
if (import.meta.env.DEV && new URLSearchParams(location.search).has("kit")) {
	const { KitGallery } = await import("./dev/KitGallery");
	createRoot(root).render(<KitGallery />);
} else createRoot(root).render(<ScientificApp />);
