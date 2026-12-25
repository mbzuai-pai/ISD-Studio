import { useSyncExternalStore } from "react";
import type { WindowSize } from "./layout";

// The window's size in CSS px, kept up to date. Interface zoom is the web view's own zoom (the shell's decision 5), so the
// size the page reports shrinks as the zoom grows, and the layout's bands follow the zoom as they follow a smaller window.

let last: WindowSize = { width: 0, height: 0 };
const server: WindowSize = { width: 1360, height: 860 };

function read(): WindowSize {
	const width = Math.floor(window.innerWidth);
	const height = Math.floor(window.innerHeight);
	// The same object while nothing changed, as useSyncExternalStore needs.
	if (last.width !== width || last.height !== height) last = { width, height };
	return last;
}

function subscribe(change: () => void) {
	window.addEventListener("resize", change);
	return () => window.removeEventListener("resize", change);
}

export function useWindowSize(): WindowSize {
	return useSyncExternalStore(subscribe, read, () => server);
}
