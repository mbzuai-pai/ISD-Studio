// Sets the theme before the first paint, so that a light window never starts dark (docs/design/design-system.md,
// section 5.1). A classic script in the head, because the application's content security policy allows scripts from its
// own origin only and a module would run after the first paint. Keep it in step with src/design-system/theme.ts:
// tests/theme.spec.ts checks that both choose the same theme.
(() => {
	let preference = "dark"; // DEFAULT_THEME_PREFERENCE
	try {
		const stored = localStorage.getItem("isd-theme");
		if (stored === "dark" || stored === "light" || stored === "system")
			preference = stored;
	} catch {
		// Storage can be blocked; the default applies.
	}
	const theme =
		preference === "system"
			? matchMedia("(prefers-color-scheme: light)").matches
				? "light"
				: "dark"
			: preference;
	document.documentElement.setAttribute("data-theme", theme);
	document
		.querySelector('meta[name="color-scheme"]')
		?.setAttribute("content", theme);
})();
