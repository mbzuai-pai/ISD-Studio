// What the frame gives to the views it hosts: the layout that is shown, a few controls, and the viewer body that holds the
// inspector. A view reads `useShell()` for the values the design system says a region exposes to what it holds: the band,
// and whether it is short (the agent panel under 480 px of height, the canvas under 360).
import { createContext, type ReactNode, useContext } from "react";
import { cn } from "@/lib/utils";
import type { Main, ShownLayout, StoredLayout } from "./layout";
import type { ToggleState } from "./ToggleButton";

export type SheetName = "sidebar" | "inspector" | "dock";
export type ToggleRegion = "sidebar" | "dock" | "inspector" | "agent";
/**
 * How the person showed or hid a region. A key takes them into the dock and the agent panel, which are opened to type in. A press
 * on a toggle moves nobody: whoever is typing goes on typing.
 */
export type By = "key" | "press";

export type ShellApi = {
	shown: ShownLayout;
	stored: StoredLayout;
	projectKey: string;
	/** The sheet that is open over the main region, if any (below 1180 px for the sidebar, below 868 for the others). */
	sheet: SheetName | null;
	/** Close the sheet, and return focus to what opened it. Expanding a folder or searching in a sheet does not call it. */
	closeSheet: () => void;
	/**
	 * A resource was opened in the canvas: a sheet closes, Canvas is shown if Agent was (below 868 px), and the person goes to the
	 * viewer. Only a click on a row beside the canvas leaves them on the row, so that the arrow keys go on from there.
	 */
	resourceOpened: () => void;
	/** The same as the region's key, or as its toggle. */
	toggle: (region: ToggleRegion, by?: By) => void;
	/** Whether each region has a view, and whether it is open (a sheet shows as pressed while it is open). */
	toggles: Record<ToggleRegion, ToggleState>;
	/** Below 868 px, show Canvas or Agent. */
	setMain: (main: Main) => void;
	/** `Reset layout`: forget what the person set for this project. The command field calls it (piece C). */
	resetLayout: () => void;
	/** Where the agent panel sits: the setting that moves it to the left. */
	setAgentSide: (side: "left" | "right") => void;
	/** The inspector, drawn where the viewer's body is (`ViewerBody`). */
	inspector: ReactNode;
};

export const ShellContext = createContext<ShellApi | null>(null);

export function useShell(): ShellApi {
	const api = useContext(ShellContext);
	if (!api) throw new Error("useShell() outside a Shell");
	return api;
}

/**
 * The body of a viewer: the part below its toolbar that shows the data. The inspector is drawn here, beside the body and never
 * over it, so that it sits below the toolbar and above the selection bar. Below 868 px it is a sheet.
 *
 * What a viewer draws may run to the body's edges; its text and its outermost controls keep `--region-inset` from them
 * (docs/design/design-system.md, section 4, "One grid for every region"), which also keeps them clear of a divider there.
 */
export function ViewerBody({
	children,
	className,
}: {
	children: ReactNode;
	className?: string;
}) {
	const { inspector } = useShell();
	return (
		<div data-viewer-body className="relative flex min-h-0 min-w-0 flex-1">
			<div className={cn("min-h-0 min-w-0 flex-1", className)}>{children}</div>
			{inspector}
		</div>
	);
}
