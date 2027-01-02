import { defineConfig } from "@playwright/test";

const baseURL = "http://127.0.0.1:4173";
// The version 2.0 components are shown on development-only pages (/?components and others), which the production build does not
// contain: they are bundled for the tests as each run begins (vite.pages.config.ts), so that none reads what was bundled before the
// last change. `dist` is only what `npm run build` wrote last. Only the tests that load or change a single module, or listen to what
// React says, need the development server. tests/components-page.ts repeats the two addresses. No server is reused: one that is
// already listening on a port fails the run, so that a test never reads another checkout's code.
const pagesURL = "http://127.0.0.1:5175";
const modulesURL = "http://127.0.0.1:5176";

export default defineConfig({
	testDir: "./tests",
	// Every test opens a page of its own, so the tests of one file run beside each other too.
	fullyParallel: true,
	// Half the cores is the default, two on GitHub. Most tests wait, for the second a request's answers keep still among others.
	workers: process.env.CI ? 4 : undefined,
	// With four at once on a machine there each test takes longer. This is only how long one waits before it fails.
	timeout: process.env.CI ? 60_000 : 30_000,
	expect: { timeout: process.env.CI ? 15_000 : 5_000 },
	use: { baseURL },
	webServer: [
		{
			command:
				"npm run preview -- --bypass-lock --host 127.0.0.1 --port 4173 --strictPort",
			url: baseURL,
		},
		{
			// Vite takes two of its servers in one project for a mistake.
			command:
				"npm run build:pages && npm run preview -- --outDir dist-pages --bypass-lock --host 127.0.0.1 --port 5175 --strictPort",
			url: pagesURL,
		},
		{
			command:
				"npm run dev -- --bypass-lock --host 127.0.0.1 --port 5176 --strictPort",
			url: modulesURL,
		},
	],
});
