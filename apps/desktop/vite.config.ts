import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

const pkg = JSON.parse(
	readFileSync(new URL("./package.json", import.meta.url), "utf8"),
) as { version: string };

export default defineConfig({
	plugins: [tailwindcss()],
	resolve: {
		alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
	},
	define: { __APP_VERSION__: JSON.stringify(pkg.version) },
	// The development server prepares what it finds the app importing. Only src/stream.ts imports this one, which
	// the app does not use yet; found later, when its spec loads it, the server reloads every open page.
	optimizeDeps: { include: ["@tauri-apps/api/event"] },
	build: {
		// The Tauri CSP allows images and fonts from 'self' only, so never inline
		// assets as data: URIs.
		assetsInlineLimit: 0,
		// A desktop app loads its bundle from disk, so one chunk of this size is fine.
		chunkSizeWarningLimit: 800,
		rolldownOptions: {
			onwarn(warning, warn) {
				// Radix, cmdk, sonner and lucide mark their modules "use client" for React Server Components, which this
				// client-only app does not use.
				if (warning.code === "MODULE_LEVEL_DIRECTIVE") return;
				warn(warning);
			},
		},
	},
});
