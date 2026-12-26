// Views and who registers them. A region of the shell is a host: it is offered only when something has registered a view
// for it (the shell's decision on the brief, "no empty panel ships"). The sidebar's views are its sections, one under the
// other; the lower panel's are its tabs; the inspector and the agent panel each hold one.
import { type ReactNode, useSyncExternalStore } from "react";
import type { MenuEntry } from "@/design-system/components";

export type ViewRegion = "sidebar" | "inspector" | "dock" | "agent";

export type View = {
	/** Stable and unique within its region. */
	id: string;
	region: ViewRegion;
	/** The name the person reads: on the section's heading, on the lower panel's tab, in the region's header. */
	title: string;
	/** What stands in the region's header in place of the title: the session's name, which opens the list of sessions. */
	head?: () => ReactNode;
	/** Where it sits among the others of its region, from the first. */
	order?: number;
	/** A section of the sidebar that is folded until the person unfolds it. */
	startsFolded?: boolean;
	/**
	 * What it adds to the region's one menu, before the Resize group: a header never has a second "···". A section of the sidebar
	 * has it on its own heading ("Data menu").
	 */
	menu?: readonly MenuEntry[];
	render: () => ReactNode;
};

export type ViewRegistry = {
	/** Add a view. Returns the function that takes it away again. A view registered twice under one id replaces the first. */
	register: (view: View) => () => void;
	views: (region: ViewRegion) => readonly View[];
	subscribe: (listener: () => void) => () => void;
};

export function createViewRegistry(): ViewRegistry {
	let all: View[] = [];
	const listeners = new Set<() => void>();
	const changed = () => {
		for (const listener of listeners) listener();
	};
	// A snapshot for each region that keeps its identity until something in that region changes, as React needs.
	const snapshots = new Map<ViewRegion, readonly View[]>();
	const snapshot = (region: ViewRegion) => {
		const now = all
			.filter((view) => view.region === region)
			.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
		const before = snapshots.get(region);
		if (
			before &&
			before.length === now.length &&
			before.every((view, i) => view === now[i])
		)
			return before;
		snapshots.set(region, now);
		return now;
	};
	return {
		register(view) {
			all = [
				...all.filter((v) => !(v.region === view.region && v.id === view.id)),
				view,
			];
			changed();
			return () => {
				if (!all.includes(view)) return;
				all = all.filter((v) => v !== view);
				changed();
			};
		},
		views: snapshot,
		subscribe(listener) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
	};
}

/** The application's own registry: what B04 to B07 register their views in. The development page makes its own. */
export const viewRegistry = createViewRegistry();

export const registerView = (view: View) => viewRegistry.register(view);

/** The views of one region, kept up to date. */
export function useViews(
	registry: ViewRegistry,
	region: ViewRegion,
): readonly View[] {
	return useSyncExternalStore(
		registry.subscribe,
		() => registry.views(region),
		() => registry.views(region),
	);
}
