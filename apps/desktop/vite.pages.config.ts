// The application with its development-only pages (/?components, /?shell and the rest), bundled and with React as it ships. The browser
// tests open such a page some thousand times: the development server would send it as hundreds of modules each time, with the slower
// React of development, and that took more than a third of their work. `npm run build:pages` writes it, Playwright runs that before it serves
// it (playwright.config.ts), and nothing of it is shipped.
import { cpSync } from "node:fs";
import { defineConfig, mergeConfig } from "vite";
import app from "./vite.config.ts";

const OUT = "dist-pages";

export default mergeConfig(
	app,
	defineConfig({
		// `main.tsx` asks for this before it loads one of them.
		define: { "import.meta.env.DEV": "true" },
		build: { outDir: OUT },
		plugins: [
			{
				name: "fixtures-of-the-tests",
				// The development server has them at the same address.
				closeBundle: () =>
					cpSync("tests/fixtures", `${OUT}/tests/fixtures`, {
						recursive: true,
					}),
			},
		],
	}),
);
