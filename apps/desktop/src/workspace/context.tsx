// What the frame gives to the views it hosts: the layout that is shown, a few controls, and the viewer body that holds the
// inspector. A view reads `useShell()` for the values the design system says a region exposes to what it holds: the band,
// and whether it is short (the agent panel under 480 px of height, the canvas under 360).
import { createContext, type ReactNode, useContext } from "react";
import { cn } from "@/lib/utils";
import { clearanceOf } from "./clearance";
import type { Main, ShownLayout, StoredLayout } from "./layout";
import type { ToggleState } from "./ToggleButton";

export type SheetName = "sidebar" | "inspector" | "dock";
export type ToggleRegion = "sidebar" | "dock" | "inspector" | "agent";

export type ShellApi = {
	shown: ShownLayout;
	stored: StoredLayout;
	projectKey: string;
	/** The sheet that is open over the main region, if any (below 1180 px for the sidebar, below 868 for the others). */
	sheet: SheetName | null;
	/** Close the sheet, and return focus to what opened it. Expanding a folder or searching in a sheet does not call it. */
	closeSheet: () => void;
	/** A resource was opened from a sheet: the sheet closes, and Canvas is shown if Agent was (below 868 px). */
	resourceOpened: () => void;
	/** The same as the region's toggle and its key. `opener` is the control that was pressed, where focus returns to. */
	toggle: (region: ToggleRegion, opener?: HTMLElement | null) => void;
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
 * The body of a viewer: the part below its toolbar that shows the data. The inspector is drawn here, beside the body where
 * it pushes it and over it where it does not, so that it sits below the toolbar and above the selection bar.
 */
export function ViewerBody({
	children,
	className,
}: {
	children: ReactNode;
	className?: string;
}) {
	const { shown, inspector } = useShell();
	// A divider's centre has no other control within 12 px: beside an inspector that pushes, the body keeps that clear.
	const pushed =
		shown.inspector.placement === "docked" && shown.inspector.pushes;
	return (
		<div data-viewer-body className="relative flex min-h-0 min-w-0 flex-1">
			<div
				className={cn("min-h-0 min-w-0 flex-1", pushed && "pr-3", className)}
				// Beside an inspector that pushes, this padding is the clearance: what is inside does not add the canvas's.
				style={pushed ? clearanceOf({ end: false }) : undefined}
			>
				{children}
			</div>
			{inspector}
		</div>
	);
}
