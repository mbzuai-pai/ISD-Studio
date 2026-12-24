// The development page for the workspace shell's frame: `npm run dev`, then open /?shell. Not in the production build.
//
// Query: `project` (the project key; default alpha), `hosted` (the regions that have a view, comma separated, from sidebar,
// inspector, dock and agent; default all), `agent=left`, `canvas=start` (a canvas with no viewer, as Start has), `theme=light|dark`. `window.shellDev` lets a test register and take
// away the views of a region while the page runs, and read the stored layout.
import { Settings } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setThemePreference } from "@/design-system/theme";
import { Shell } from "../Shell";
import type { StorageLike } from "../storage";
import { createViewRegistry, type ViewRegion } from "../views";
import { registerStandIns, standInStatus, ViewerStandIn } from "./standIns";

const ALL: ViewRegion[] = ["sidebar", "inspector", "dock", "agent"];

declare global {
	interface Window {
		shellDev?: {
			hide: (region: ViewRegion) => void;
			show: (region: ViewRegion) => void;
		};
	}
}

/** The options of the page. A key that is not here is a mistake in a test or a link, and the page says so. */
const OPTIONS = ["shell", "project", "hosted", "agent", "canvas", "theme"];

/**
 * The layout's storage with the page's own answer laid over what it reads: `agent=left` puts the agent panel on the left
 * whatever was stored. Writes go through, so that the person's next act keeps the side.
 */
function withAgentSide(storage: Storage, side: "left" | "right"): StorageLike {
	return {
		getItem(key) {
			let value: unknown;
			try {
				const raw = storage.getItem(key);
				value = raw === null ? { version: 1 } : JSON.parse(raw);
			} catch {
				return storage.getItem(key);
			}
			if (typeof value !== "object" || value === null)
				return storage.getItem(key);
			return JSON.stringify({ ...value, agentSide: side });
		},
		setItem: (key, value) => storage.setItem(key, value),
		removeItem: (key) => storage.removeItem(key),
	};
}

export function ShellPage() {
	const query = useMemo(() => new URLSearchParams(location.search), []);
	useMemo(() => {
		for (const key of query.keys())
			if (!OPTIONS.includes(key))
				console.error(`The shell page has no option "${key}"`);
		const agent = query.get("agent");
		if (agent !== null && agent !== "left" && agent !== "right")
			console.error(`The shell page has no agent side "${agent}"`);
	}, [query]);
	const storage = useMemo(
		() =>
			query.get("agent") === "left"
				? withAgentSide(localStorage, "left")
				: undefined,
		[query],
	);
	const theme = query.get("theme");
	useMemo(() => {
		if (theme === "light" || theme === "dark") setThemePreference(theme);
	}, [theme]);
	const [project, setProject] = useState(query.get("project") ?? "alpha");
	const registry = useMemo(() => createViewRegistry(), []);
	const [hosted] = useState(() => {
		const asked = query.get("hosted");
		return asked === null
			? ALL
			: (asked.split(",").filter(Boolean) as ViewRegion[]);
	});

	useEffect(() => {
		const undo = new Map<ViewRegion, () => void>();
		const show = (region: ViewRegion) => {
			if (!undo.has(region))
				undo.set(region, registerStandIns(registry, [region]));
		};
		const hide = (region: ViewRegion) => {
			undo.get(region)?.();
			undo.delete(region);
		};
		for (const region of hosted) show(region);
		window.shellDev = { hide, show };
		return () => {
			for (const region of [...undo.keys()]) hide(region);
			delete window.shellDev;
		};
	}, [registry, hosted]);

	const status = useMemo(() => standInStatus(), []);
	return (
		<TooltipProvider delayDuration={300}>
			<Shell
				projectKey={project}
				registry={registry}
				storage={storage}
				project={(iconOnly) => (
					<button
						type="button"
						aria-label={`Project ${project}`}
						onClick={() =>
							setProject((p) => (p === "alpha" ? "beta" : "alpha"))
						}
						className="inline-flex h-7 min-w-(--target-min) items-center rounded-md px-1 text-sm hover:bg-ink-3"
					>
						{iconOnly
							? project.slice(0, 1).toUpperCase()
							: `Stand-in project ${project}`}
					</button>
				)}
				search={(asButton) =>
					asButton ? (
						<button
							type="button"
							aria-label="Search"
							className="inline-flex h-7 items-center rounded-md px-2 text-sm text-quiet hover:bg-ink-3"
						>
							Search
						</button>
					) : (
						<input
							aria-label="Search"
							placeholder="Stand-in search and command field"
							className="h-7 w-full min-w-0 rounded-md border border-line-2 bg-ink-3 px-2 text-sm"
						/>
					)
				}
				railFoot={
					<button
						type="button"
						aria-label="Settings"
						className="inline-flex size-8 items-center justify-center rounded-md text-quiet hover:bg-ink-3 hover:text-chalk"
					>
						<Settings aria-hidden className="size-4" />
					</button>
				}
				canvas={
					query.get("canvas") === "start" ? (
						<p className="px-(--region-inset) py-3 text-sm text-quiet">
							Stand-in Start: no viewer
						</p>
					) : (
						<ViewerStandIn />
					)
				}
				composerStrip={
					<div className="flex min-h-[calc(var(--tab-min-height)-1px)] items-center px-(--region-inset)">
						<button
							type="button"
							className="min-h-(--control-min-height-sm) w-full text-left text-sm text-quiet"
						>
							Stand-in composer strip
						</button>
					</div>
				}
				status={status}
				attention={{ agent: "a request is waiting" }}
			/>
		</TooltipProvider>
	);
}
