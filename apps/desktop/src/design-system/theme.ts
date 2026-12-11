import { useSyncExternalStore } from "react";

// The theme (docs/design/design-system.md, section 5.1). It is the `data-theme` attribute on the root element, `dark` or
// `light`, and follows the operating system until the person pins one. `installTheme()` keeps the attribute in step with
// the preference and the system; `public/theme-init.js` sets it before the first paint, so that a light window never
// starts dark. Only the shell reads the theme: a component that draws on a canvas or reads tokens in script calls
// `useTheme()`, which watches the attribute, and draws again when it changes.

export type Theme = "dark" | "light";
export type ThemePreference = Theme | "system";

/** Where the preference is kept: the webview's own storage, shared by every window of the application. */
export const THEME_STORAGE_KEY = "isd-theme";

/**
 * What a person who has not chosen gets. The design system says "the operating system's theme". Version 1's pages are
 * not readable in the light theme yet (B03 moves their charts, heat scales and badges), so until they are this stays
 * `dark`; B03 changes it to `system`, here and in `public/theme-init.js`.
 */
export const DEFAULT_THEME_PREFERENCE: ThemePreference = "dark";

const query = "(prefers-color-scheme: light)";

/** The theme the operating system asks for. */
export function systemTheme(): Theme {
	return typeof matchMedia === "function" && matchMedia(query).matches
		? "light"
		: "dark";
}

export function readThemePreference(): ThemePreference {
	try {
		const stored = localStorage.getItem(THEME_STORAGE_KEY);
		if (stored === "dark" || stored === "light" || stored === "system")
			return stored;
	} catch {
		// Storage can be blocked; the default applies.
	}
	return DEFAULT_THEME_PREFERENCE;
}

export function resolveTheme(
	preference: ThemePreference,
	system: Theme = systemTheme(),
): Theme {
	return preference === "system" ? system : preference;
}

/** Make a theme the page's: the attribute, and the browser's own colour scheme for scrollbars and form controls. */
export function applyTheme(
	theme: Theme,
	root: HTMLElement = document.documentElement,
) {
	if (root.getAttribute("data-theme") !== theme)
		root.setAttribute("data-theme", theme);
	document
		.querySelector('meta[name="color-scheme"]')
		?.setAttribute("content", theme);
}

/** Pin a theme, or give the choice back to the operating system. Applies at once and in every other window. */
export function setThemePreference(preference: ThemePreference) {
	try {
		localStorage.setItem(THEME_STORAGE_KEY, preference);
	} catch {
		// Not stored: the choice lasts until the window closes.
	}
	applyTheme(resolveTheme(preference));
}

/** Apply the preference now and keep applying it when the system's theme or another window's choice changes. */
export function installTheme(): () => void {
	const apply = () => applyTheme(resolveTheme(readThemePreference()));
	apply();
	const media = typeof matchMedia === "function" ? matchMedia(query) : null;
	const onStorage = (e: StorageEvent) => {
		if (e.key === null || e.key === THEME_STORAGE_KEY) apply();
	};
	media?.addEventListener("change", apply);
	window.addEventListener("storage", onStorage);
	return () => {
		media?.removeEventListener("change", apply);
		window.removeEventListener("storage", onStorage);
	};
}

function subscribe(change: () => void) {
	const observer = new MutationObserver(change);
	observer.observe(document.documentElement, {
		attributes: true,
		attributeFilter: ["data-theme"],
	});
	return () => observer.disconnect();
}

function snapshot(): Theme {
	return document.documentElement.getAttribute("data-theme") === "light"
		? "light"
		: "dark";
}

/** The theme in effect, kept up to date: for what is drawn on a canvas or from tokens read in script. */
export function useTheme(): Theme {
	return useSyncExternalStore(subscribe, snapshot, () => "dark");
}
