import { defineConfig } from "@playwright/test";

// `npm run shots`: capture every page and state of the development preview (/?fixture) for visual review. Not a test
// suite: it never fails on looks, only when a page does not reach the state it should capture.
const baseURL = "http://127.0.0.1:5174";

export default defineConfig({
	testDir: "./scripts",
	testMatch: "shots.spec.ts",
	outputDir: "./shots/.results",
	reporter: [["list"]],
	timeout: 120_000,
	workers: 1,
	use: { baseURL, colorScheme: "dark", deviceScaleFactor: 1 },
	projects: [
		{ name: "1440x900", use: { viewport: { width: 1440, height: 900 } } },
		{ name: "1100x800", use: { viewport: { width: 1100, height: 800 } } },
	],
	webServer: {
		command: "npm run dev -- --host 127.0.0.1 --port 5174 --strictPort",
		url: baseURL,
		reuseExistingServer: true,
	},
});
