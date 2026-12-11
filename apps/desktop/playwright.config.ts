import { defineConfig } from "@playwright/test";

const baseURL = "http://127.0.0.1:4173";
// The version 2.0 components are shown on a development-only page (/?components), which the production build does not
// contain, so tests/components.spec.ts runs against the development server (it repeats this address).
const devURL = "http://127.0.0.1:5175";

export default defineConfig({
	testDir: "./tests",
	use: { baseURL },
	webServer: [
		{
			command: "npm run preview -- --host 127.0.0.1 --port 4173 --strictPort",
			url: baseURL,
		},
		{
			command: "npm run dev -- --host 127.0.0.1 --port 5175 --strictPort",
			url: devURL,
			reuseExistingServer: !process.env.CI,
		},
	],
});
