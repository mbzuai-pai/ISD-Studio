// What the frame gives to the views it hosts: the layout that is shown, a few controls, the canvas's title row, and the viewer
// body that holds the inspector. A view reads `useShell()` for the values the design system says a region exposes to what it holds: the band,
// and whether it is short (the agent panel under 480 px of height, the canvas under 360).
import { createContext, type ReactNode, useContext } from "react";
import { cn } from "@/lib/utils";
import {
	type Main,
	type ShownLayout,
	type StoredLayout,
	TITLE_START,
} from "./layout";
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
	/** The sheet that is open over the window, if any (below 1180 px for the sidebar, below 868 for the others). */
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
	/** Open the agent panel, or show Agent, with focus on what a word told of: `data-agent-spot` in the panel's view. */
	openAgentAt: (spot: string) => void;
	/** `Reset layout`: forget what the person set for this project. The palette has it. */
	resetLayout: () => void;
	/** Whether the system draws the window's own buttons over the title row. */
	windowButtons: boolean;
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
 * For a row at the window's top edge. On macOS the window has no title bar of its own: the empty parts of these rows move it,
 * and a double click on them zooms it. "deep" is Tauri's word for a row whose controls stay controls: a press on a button, a
 * tab, a field or anything else that takes focus is theirs. Elsewhere the system draws a title bar above, which does it.
 */
export const movesWindow = (windowButtons: boolean) =>
	windowButtons ? { "data-tauri-drag-region": "deep" } : undefined;

/** `--row-inset`, in CSS px. */
const ROW_INSET = 8;
/** Between the sidebar's toggle and the first tab. A strip that is scrolled ends at the toggle and not under it. */
const AFTER_TOGGLE = 2;

/**
 * The first row of the canvas, or of one of its two tab groups: the tabs. The window's own buttons, the sidebar's toggle and the
 * controls at the right end lie over the title row at places that never change (docs/design/design-system.md, section 4), and
 * the tabs leave them exactly the room they take. Under the row it leaves the room of the notice, which runs across the canvas
 * and the agent panel. Of two groups side by side the left one is at the `start` and the right one at the `end`.
 */
export function CanvasTitleRow({
	children,
	start = true,
	end = true,
}: {
	children: ReactNode;
	start?: boolean;
	end?: boolean;
}) {
	const { shown, toggles, windowButtons } = useShell();
	const { own, overTabs } = shown.titleRow;
	const at = TITLE_START[windowButtons ? "buttons" : "none"];
	const underButtons = start && overTabs;
	const afterToggle = underButtons && toggles.sidebar.offered;
	const underControls = end && !own && shown.agent.takes === 0;
	return (
		<>
			<div
				data-slot="canvas-title-row"
				{...(own ? undefined : movesWindow(windowButtons))}
				className="frame-text flex min-h-(--title-row-height) shrink-0 items-center"
				style={{
					// The strip has an inset of its own before its first tab.
					["--strip-inset" as string]: afterToggle
						? `${AFTER_TOGGLE}px`
						: undefined,
					paddingLeft: underButtons
						? afterToggle
							? at.tabs - AFTER_TOGGLE
							: at.toggle - ROW_INSET
						: undefined,
					paddingRight: underControls ? "var(--title-end)" : undefined,
				}}
			>
				{children}
			</div>
			<NoticeRoom />
		</>
	);
}

/** The room of the notice, under a region's first row: the notice is one line across the canvas and the agent panel. */
export function NoticeRoom() {
	const { shown } = useShell();
	if (shown.titleRow.own || !shown.window.notice) return null;
	return (
		<div
			aria-hidden
			data-slot="notice-room"
			className="shrink-0"
			style={{ height: shown.window.notice }}
		/>
	);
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
