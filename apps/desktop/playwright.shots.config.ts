import { defineConfig } from "@playwright/test";

// `npm run shots`: capture every page and state of the development preview (/?fixture) for visual review. Not a test
// suite: it never fails on looks, only when a page does not reach the state it should capture.
const baseURL = "http://127.0.0.1:5174";

export default defineConfig({
	testDir: "./scripts",
	outputDir: "./shots/.results",
	reporter: [["list"]],
	timeout: 120_000,
	workers: 1,
	use: { baseURL, deviceScaleFactor: 1 },
	projects: [
		// Every v1 page and state in both themes: the pages take their colours from the tokens, and a change there shows here.
		...(["dark", "light"] as const).flatMap((theme) =>
			[
				{ width: 1440, height: 900 },
				{ width: 1100, height: 800 },
			].map((viewport) => ({
				name: `${viewport.width}x${viewport.height}-${theme}`,
				testMatch: "shots.spec.ts",
				use: { viewport, colorScheme: theme },
			})),
		),
		// The frame of the workspace shell at its five windows; the spec sets each size itself.
		{ name: "shell", testMatch: "shell-shots.spec.ts" },
	],
	webServer: {
		command: "npm run dev -- --host 127.0.0.1 --port 5174 --strictPort",
		url: baseURL,
		// A server that listens there already can be another checkout's: these pictures would be of its pages.
		reuseExistingServer: false,
	},
});
