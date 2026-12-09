import { defineConfig } from "@playwright/test";

// The user guide's desktop screenshots (docs/user/desktop/img/), taken from the development preview with its
// demonstration data. From apps/desktop:
//
//     npx playwright test --config scripts/docs/playwright.config.ts
//
// One viewport and scale for every image, so the app looks the same size on every page of the guide. The port is
// this walk's own: a preview already running there would be another checkout's code, so it is never reused.
const port = 5187;

export default defineConfig({
	testDir: ".",
	testMatch: "screenshots.spec.ts",
	outputDir: "../../shots/docs/.results",
	reporter: [["list"]],
	timeout: 180_000,
	workers: 1,
	use: {
		actionTimeout: 15_000,
		baseURL: `http://127.0.0.1:${port}`,
		colorScheme: "dark",
		deviceScaleFactor: 2,
		viewport: { width: 1440, height: 900 },
	},
	webServer: {
		command: `npm run dev -- --host 127.0.0.1 --port ${port} --strictPort`,
		url: `http://127.0.0.1:${port}`,
		reuseExistingServer: false,
	},
});
