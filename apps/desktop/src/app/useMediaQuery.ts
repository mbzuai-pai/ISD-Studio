import { useSyncExternalStore } from "react";

/** Whether a CSS media query matches, kept up to date. */
export function useMediaQuery(query: string) {
	return useSyncExternalStore(
		(change) => {
			const list = window.matchMedia(query);
			list.addEventListener("change", change);
			return () => list.removeEventListener("change", change);
		},
		() => window.matchMedia(query).matches,
		() => false,
	);
}
