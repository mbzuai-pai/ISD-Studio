import { readFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import {
	contrast,
	lettersOn,
	parseColour,
	type Rgb,
	smallestDeltaE,
	toHex,
	toOklab,
} from "../src/design-system/colour";

// The design system's token test (docs/design/design-system.md, section 8): it reads the token file and fails when a
// pair of section 5.1, a rule of section 5.3 or a check of section 7 drops under its limit. The file is loaded into a
// browser as it is, so that the values are the ones the cascade gives: `var()` references resolved, project blocks and
// nested themes included. The contrast arithmetic is WCAG 2's, in src/design-system/colour.ts.

const css = readFileSync(
	new URL("../src/design-system/tokens.css", import.meta.url),
	"utf8",
);

type Theme = "dark" | "light";
const themes: Theme[] = ["dark", "light"];

// The ramp, the same in both themes.
const ramp = {
	"--ramp-1": "#fed0d3",
	"--ramp-2": "#f79097",
	"--ramp-3": "#e26976",
	"--ramp-4": "#ca4a5d",
	"--ramp-5": "#ad3448",
	"--ramp-6": "#8c2b3b",
};
const [, r2, r3, r4, r5, r6] = Object.values(ramp);

// What the document's tables give, token by token and theme by theme: sections 5.1 and 7. A step of the ramp is written
// as its value.
const documented: Record<Theme, Record<string, string>> = {
	dark: {
		"--ink": "#131416",
		"--ink-2": "#1b1c1f",
		"--ink-3": "#27292d",
		"--ink-4": "#33363b",
		"--comp": "#232528",
		"--chip": "#34373c",
		"--bubble": "#2a2c30",
		"--chalk": "#ececee",
		"--word-2": "#c5c8ce",
		"--quiet": "#a4a8b1",
		"--line": "#2a2c30",
		"--line-2": "#3a3d43",
		"--outline": "#7d828d",
		...ramp,
		"--action": "#f2f2f3",
		"--action-hover": "#d9dadd",
		"--action-press": "#c5c7cb",
		"--on-action": "#131416",
		"--accent": "#d8606c",
		"--accent-2": "#f8858d",
		"--select": "#ececee",
		"--select-wash": "#303338",
		"--ring": "#ececee",
		"--on-data-light": "#ffffff",
		"--on-data-dark": "#000000",
		"--success": "#6fbf8f",
		"--warning": "#e8c547",
		"--found": "#4a4020",
		"--found-on": "#7d6620",
		"--missing": "#e8c547",
		"--danger": "#f07a4f",
		"--danger-wash": "#392926",
		"--added": "#28412f",
		"--removed": "#4c302a",
		"--agent": "#9aa9ff",
		"--agent-wash": "#23253a",
		"--paper": "#ffffff",
		"--chart-1": "#d8606c",
		"--chart-2": "#338ced",
		"--chart-3": "#d28e05",
		"--chart-4": "#00a888",
		"--chart-5": "#9887ef",
		"--chart-6": "#0aac23",
		"--heat-0": "#27292d",
		"--heat-1": "#5a2e34",
		"--heat-2": r6,
		"--heat-3": r5,
		"--heat-4": r4,
		"--heat-5": r3,
		"--heat-6": r2,
		"--div-neg-4": "#84b9f3",
		"--div-neg-3": "#519ced",
		"--div-neg-2": "#2370cd",
		"--div-neg-1": "#0f4a96",
		"--div-pos-1": r6,
		"--div-pos-2": r4,
		"--div-pos-3": r3,
		"--div-pos-4": r2,
	},
	light: {
		"--ink": "#f5f6f8",
		"--ink-2": "#ffffff",
		"--ink-3": "#eef0f2",
		"--ink-4": "#e2e5e9",
		"--comp": "#ffffff",
		"--chip": "#eef0f2",
		"--bubble": "#f1f2f4",
		"--chalk": "#17191d",
		"--word-2": "#3f444d",
		"--quiet": "#5d636f",
		"--line": "#e8eaed",
		"--line-2": "#d6d9de",
		"--outline": "#7a808b",
		...ramp,
		"--action": "#17191d",
		"--action-hover": "#33373f",
		"--action-press": "#454a54",
		"--on-action": "#ffffff",
		"--accent": "#d8606c",
		"--accent-2": "#ad3448",
		"--select": "#17191d",
		"--select-wash": "#e4e7eb",
		"--ring": "#17191d",
		"--on-data-light": "#ffffff",
		"--on-data-dark": "#000000",
		"--success": "#1b6f44",
		"--warning": "#855600",
		"--found": "#ffe894",
		"--found-on": "#ffc53d",
		"--missing": "#f0b400",
		"--danger": "#b0360f",
		"--danger-wash": "#f7ebe7",
		"--added": "#d7eddd",
		"--removed": "#f6ded6",
		"--agent": "#3d4bb8",
		"--agent-wash": "#eef0fc",
		"--paper": "#ffffff",
		"--chart-1": r4,
		"--chart-2": "#257de0",
		"--chart-3": "#f2a600",
		"--chart-4": "#00b894",
		"--chart-5": "#6a4ce2",
		"--chart-6": "#008a17",
		"--heat-0": "#eef0f2",
		"--heat-1": r2,
		"--heat-2": "#ed7d86",
		"--heat-3": r3,
		"--heat-4": r4,
		"--heat-5": r5,
		"--heat-6": r6,
		"--div-neg-4": "#0f4a96",
		"--div-neg-3": "#2370cd",
		"--div-neg-2": "#519ced",
		"--div-neg-1": "#84b9f3",
		"--div-pos-1": r2,
		"--div-pos-2": r3,
		"--div-pos-3": r4,
		"--div-pos-4": r6,
	},
};

// Tokens that are not plain colours.
const documentedRaw: Record<Theme, Record<string, string>> = {
	dark: {
		"--edge": "rgb(255 255 255 / 0.1)",
		"--shadow-card":
			"0 0 0 1px rgb(255 255 255 / 0.09), 0 6px 20px rgb(0 0 0 / 0.25)",
		// The document writes the first of these as `0 0 0 1px var(--edge)`; the reference is resolved here.
		"--shadow-pop":
			"0 0 0 1px rgb(255 255 255 / 0.1), 0 12px 32px rgb(0 0 0 / 0.45), 0 2px 6px rgb(0 0 0 / 0.3)",
		"--scrim": "rgb(0 0 0 / 0.55)",
	},
	light: {
		"--edge": "rgb(15 20 30 / 0.1)",
		"--shadow-card":
			"0 0 0 1px rgb(15 20 30 / 0.09), 0 6px 20px rgb(15 20 30 / 0.06)",
		"--shadow-pop":
			"0 0 0 1px rgb(15 20 30 / 0.08), 0 12px 32px rgb(15 20 30 / 0.14), 0 2px 6px rgb(15 20 30 / 0.06)",
		"--scrim": "rgb(15 20 30 / 0.32)",
	},
};

const colourNames = Object.keys(documented.dark);

/** A page with the token file, one element for each place a token is read, and a nested subtree of the other theme. */
async function load(page: Page, theme: Theme) {
	const other: Theme = theme === "dark" ? "light" : "dark";
	await page.setContent(`<!doctype html><html><head><style>${css}</style></head><body>
		<div id="plain"></div>
		<div id="riboloop" data-project="riboloop"></div>
		<div id="custom" data-project="custom" style="--ramp-1:#010101;--ramp-2:#020202;--ramp-3:#030303;--ramp-4:#040404;--ramp-5:#050505;--ramp-6:#060606"></div>
		<div data-theme="${other}">
			<div id="nested-plain"></div>
			<div id="nested-riboloop" data-project="riboloop"></div>
		</div>
	</body></html>`);
	await page.evaluate((t) => {
		document.documentElement.setAttribute("data-theme", t);
	}, theme);
}

/** The colour each token resolves to at an element, as `#rrggbb`, and each token's own text. */
async function read(page: Page, id: string, names: string[]) {
	return page.evaluate(
		({ id, names }) => {
			const el = document.getElementById(id) as HTMLElement;
			const probe = document.createElement("span");
			el.appendChild(probe);
			const out: Record<string, { text: string; colour: string }> = {};
			for (const name of names) {
				probe.style.color = "";
				probe.style.color = `var(${name})`;
				out[name] = {
					text: getComputedStyle(el)
						.getPropertyValue(name)
						.replace(/\s+/g, " ")
						.replace(/\( | \)/g, (bracket) => bracket.trim())
						.trim(),
					colour: getComputedStyle(probe).color,
				};
			}
			probe.remove();
			return out;
		},
		{ id, names },
	);
}

async function colours(page: Page, id: string, names = colourNames) {
	const raw = await read(page, id, names);
	const out: Record<string, Rgb> = {};
	for (const name of names) out[name] = parseColour(raw[name].colour).rgb;
	return out;
}

const hex = (rgb: Rgb) => toHex(rgb);

for (const theme of themes) {
	test.describe(`${theme} theme`, () => {
		test("every documented token exists with the documented value, in every place it is read", async ({
			page,
		}) => {
			await load(page, theme);
			const other: Theme = theme === "dark" ? "light" : "dark";
			// A figure for publication draws in a light subtree inside either theme, project blocks included. A dark
			// subtree with a project block inside a light page is not supported (see tokens.css).
			const places: [string, Theme][] = [
				["plain", theme],
				["riboloop", theme],
				["nested-plain", other],
				...(other === "light"
					? ([["nested-riboloop", other]] as [string, Theme][])
					: []),
			];
			const wrong: string[] = [];
			for (const [id, expected] of places) {
				const resolved = await colours(page, id);
				for (const name of colourNames)
					if (hex(resolved[name]) !== documented[expected][name])
						wrong.push(
							`${id}: ${name} is ${hex(resolved[name])}, the document gives ${documented[expected][name]} (${expected})`,
						);
				const raw = await read(page, id, Object.keys(documentedRaw[expected]));
				for (const [name, value] of Object.entries(documentedRaw[expected]))
					if (raw[name].text !== value)
						wrong.push(
							`${id}: ${name} is ${raw[name].text}, the document gives ${value} (${expected})`,
						);
			}
			expect(wrong).toEqual([]);
		});

		test("a project that brings its own ramp gets its own chart stops, and keeps a neutral action, selection and ring", async ({
			page,
		}) => {
			await load(page, theme);
			const got = await colours(page, "custom", [
				"--select",
				"--select-wash",
				"--ring",
				"--chalk",
				"--action",
				"--action-hover",
				"--action-press",
				"--on-action",
				"--chart-1",
				"--heat-1",
				"--heat-2",
				"--heat-3",
				"--heat-6",
				"--div-pos-1",
				"--div-pos-4",
			]);
			// The custom ramp is #010101 to #060606; each token must name its step of that ramp.
			const step = (n: number) => `#0${n}0${n}0${n}`;
			const expected: Record<string, string> =
				theme === "dark"
					? {
							"--chart-1": documented.dark["--accent"],
							"--heat-2": step(6),
							"--heat-3": step(5),
							"--heat-6": step(2),
							"--div-pos-1": step(6),
							"--div-pos-4": step(2),
						}
					: {
							"--chart-1": step(4),
							"--heat-1": step(2),
							// Its --heat-2 is a literal, and the project's own to give, as --heat-1 is in the dark theme.
							"--heat-3": step(3),
							"--heat-6": step(6),
							"--div-pos-1": step(2),
							"--div-pos-4": step(6),
						};
			const wrong = Object.entries(expected)
				.filter(([name, value]) => hex(got[name]) !== value)
				.map(([name, value]) => `${name} is ${hex(got[name])}, not ${value}`);
			// The person's selection and the focus ring are neutral: no ramp, a project's or the built-in one, reaches them.
			for (const name of ["--select", "--ring"])
				if (hex(got[name]) !== hex(got["--chalk"]))
					wrong.push(`${name} is ${hex(got[name])}, not --chalk`);
			// Nor the primary action: a rose button beside a request for permission reads as an error.
			for (const name of [
				"--select-wash",
				"--action",
				"--action-hover",
				"--action-press",
				"--on-action",
			])
				if (hex(got[name]) !== documented[theme][name])
					wrong.push(
						`${name} is ${hex(got[name])}, not ${documented[theme][name]}`,
					);
			expect(wrong).toEqual([]);
		});

		test("contrast: every text and control pairing meets WCAG 2.2 AA", async ({
			page,
		}, testInfo) => {
			await load(page, theme);
			const c = await colours(page, "plain", [...colourNames, "--chip-hover"]);
			const pair = (fg: string, bg: string) => contrast(c[fg], c[bg]);

			type Check = { fg: string; bg: string; needs: number; what: string };
			const checks: Check[] = [];
			const add = (fg: string, bgs: string[], needs: number, what: string) => {
				for (const bg of bgs) checks.push({ fg, bg, needs, what });
			};
			const grounds = ["--ink", "--ink-2", "--ink-3", "--ink-4"];
			const washes = ["--select-wash", "--agent-wash"];
			// What floats on the sheet, what stands on that, and the person's message.
			const cards = ["--comp", "--chip", "--bubble"];

			// Text: 4.5. Words, secondary words and quieter words (placeholders too) on every ground, card and wash.
			for (const [word, what] of [
				["--chalk", "words"],
				["--word-2", "secondary words"],
				["--quiet", "quieter words, placeholders"],
			])
				add(word, [...grounds, ...washes, ...cards, "--chip-hover"], 4.5, what);
			add(
				"--accent-2",
				[...grounds, "--select-wash"],
				4.5,
				"coloured words of data",
			);
			for (const status of ["--success", "--warning"])
				add(status, [...grounds, ...cards], 4.5, "status, icon and word");
			// Danger is never on a pressed well or a chip: in dark it is 4.4 and 4.3 there. A danger button has another fill when
			// it is pressed, and the hovered item of a menu has the selection wash.
			add(
				"--danger",
				[
					"--ink",
					"--ink-2",
					"--ink-3",
					"--select-wash",
					"--comp",
					"--bubble",
					// The ground of a danger badge and a danger chip, wherever they stand.
					"--danger-wash",
				],
				4.5,
				"danger, icon and word",
			);
			add("--agent", [...grounds, ...washes, ...cards], 4.5, "agent tone");
			add(
				"--chalk",
				["--added", "--removed"],
				7,
				"a line of code that comes or goes",
			);
			add("--chalk", ["--found", "--found-on"], 4.5, "what was found");
			add(
				"--on-action",
				["--action", "--action-hover", "--action-press"],
				4.5,
				"words on the primary action",
			);

			// Controls and graphics: 3. A control's boundary, the focus ring, a toggle that is on (the wash and a ring in the
			// outline's tone), the agent tone as a glyph.
			add(
				"--outline",
				[...grounds, "--select-wash", ...cards],
				3,
				"control outline",
			);
			add(
				"--outline",
				["--heat-0"],
				3,
				"a base painted with the lowest heat stop",
			);
			add("--ring", [...grounds, ...washes, ...cards], 3, "focus ring");
			add(
				"--select",
				[...grounds, "--select-wash"],
				3,
				"what says that something is selected",
			);
			for (const status of ["--success", "--warning", "--danger", "--agent"])
				add(status, grounds, 3, "status or agent glyph");
			// The person's selection on data: a chalk line between two surface casings meets them at 14.4:1 or more.
			add("--chalk", ["--ink-2"], 14.4, "selection line and its casings");

			const rows = checks.map((k) => ({ ...k, ratio: pair(k.fg, k.bg) }));
			// Letters on painted data: pure white or pure black, whichever is better, reaches 4.5 on every fill defined.
			const fills = [
				...Object.keys(ramp),
				"--accent",
				"--chart-1",
				"--chart-2",
				"--chart-3",
				"--chart-4",
				"--chart-5",
				"--chart-6",
				...[1, 2, 3, 4, 5, 6].map((n) => `--heat-${n}`),
				...[1, 2, 3, 4].flatMap((n) => [`--div-neg-${n}`, `--div-pos-${n}`]),
			];
			const letters = fills.map((bg) => {
				const light = c["--on-data-light"];
				const dark = c["--on-data-dark"];
				const best = lettersOn(c[bg], light, dark);
				return {
					fg: best === light ? "--on-data-light" : "--on-data-dark",
					bg,
					needs: 4.5,
					what: "letters on painted data",
					ratio: contrast(best, c[bg]),
				};
			});
			rows.push(...letters);
			// Pure white and pure black always reach 4.58 on one side, so the limit of 4.5 above cannot fail. The document
			// gives the lowest figure, 4.65:1 on light slot 6: a change to the letter colours or to a fill must show here.
			expect(Math.min(...letters.map((l) => l.ratio))).toBeGreaterThanOrEqual(
				4.64,
			);

			const failing = rows
				.filter((r) => r.ratio < r.needs)
				.map(
					(r) =>
						`${theme}: ${r.fg} on ${r.bg} is ${r.ratio.toFixed(2)}:1, needs ${r.needs} (${r.what})`,
				);

			await testInfo.attach(`contrast-${theme}.txt`, {
				body: rows
					.map(
						(r) =>
							`${r.ratio.toFixed(2).padStart(6)}  needs ${String(r.needs).padEnd(4)} ${r.fg} on ${r.bg}  (${r.what})`,
					)
					.join("\n"),
				contentType: "text/plain",
			});
			expect(failing).toEqual([]);
			// A guard against a list that has silently emptied.
			expect(rows.length).toBeGreaterThan(120);
		});

		test("contrast: the document's measured table is what the tokens give", async ({
			page,
		}) => {
			await load(page, theme);
			const c = await colours(page, "plain");
			const ground = ["--ink", "--ink-2", "--ink-3", "--ink-4"];
			// Section 5.1, "Measured contrast": against ground, surface, well and pressed well, in that order. The document
			// prints one decimal, so a figure is checked to 0.05.
			const table: Record<Theme, Record<string, number[]>> = {
				dark: {
					"--chalk": [15.6, 14.4, 12.3, 10.3],
					"--word-2": [11.0, 10.2, 8.7, 7.2],
					"--quiet": [7.7, 7.2, 6.1, 5.1],
					"--success": [8.4, 7.7, 6.6, 5.5],
					"--warning": [11.0, 10.1, 8.7, 7.2],
					"--danger": [6.7, 6.2, 5.3, 4.4],
					"--agent": [8.3, 7.7, 6.6, 5.5],
					"--outline": [4.8, 4.4, 3.8, 3.1],
				},
				light: {
					"--chalk": [16.3, 17.6, 15.4, 13.9],
					"--word-2": [9.1, 9.8, 8.6, 7.7],
					"--quiet": [5.6, 6.0, 5.3, 4.8],
					"--success": [5.7, 6.2, 5.4, 4.9],
					"--warning": [5.8, 6.3, 5.5, 5.0],
					"--danger": [5.7, 6.2, 5.4, 4.9],
					"--agent": [6.7, 7.2, 6.3, 5.7],
					"--outline": [3.7, 4.0, 3.5, 3.1],
				},
			};
			const differs: string[] = [];
			for (const [fg, figures] of Object.entries(table[theme]))
				ground.forEach((bg, i) => {
					const got = contrast(c[fg], c[bg]);
					if (Math.abs(got - figures[i]) > 0.055)
						differs.push(
							`${fg} on ${bg}: ${got.toFixed(2)}, the document says ${figures[i]}`,
						);
				});
			// Words on the primary action, its hovered fill and its pressed fill.
			const onAction = { dark: [16.5, 13.2, 10.9], light: [17.6, 11.9, 8.9] }[
				theme
			];
			["--action", "--action-hover", "--action-press"].forEach((bg, i) => {
				const got = contrast(c["--on-action"], c[bg]);
				if (Math.abs(got - onAction[i]) > 0.055)
					differs.push(
						`--on-action on ${bg}: ${got.toFixed(2)}, the document says ${onAction[i]}`,
					);
			});
			// The focus ring is --chalk: against the four grounds and the two washes, at least 10.3 (dark) and 13.9 (light).
			const ring = Math.min(
				...[...ground, "--select-wash", "--agent-wash"].map((bg) =>
					contrast(c["--ring"], c[bg]),
				),
			);
			if (Math.abs(ring - { dark: 10.3, light: 13.9 }[theme]) > 0.055)
				differs.push(`--ring is ${ring.toFixed(2)} at its lowest`);
			// The lowest of the three kinds of words off the four grounds: quieter words, on a chip in dark (5.0) and on the
			// selection wash in light (4.9).
			const lowest = ["--chalk", "--word-2", "--quiet"]
				.flatMap((fg) =>
					["--select-wash", "--agent-wash", "--comp", "--chip", "--bubble"].map(
						(bg) => ({ fg, bg, ratio: contrast(c[fg], c[bg]) }),
					),
				)
				.sort((x, y) => x.ratio - y.ratio)[0];
			expect({
				fg: lowest.fg,
				bg: lowest.bg,
				ratio: lowest.ratio.toFixed(1),
			}).toEqual(
				theme === "dark"
					? { fg: "--quiet", bg: "--chip", ratio: "5.0" }
					: { fg: "--quiet", bg: "--select-wash", ratio: "4.9" },
			);
			// The selection wash is a lift and never the only sign: against the sheet and against the floor.
			const lift = ["--ink-2", "--ink"].map((bg) =>
				contrast(c["--select-wash"], c[bg]).toFixed(2),
			);
			expect(lift).toEqual(
				theme === "dark" ? ["1.34", "1.45"] : ["1.24", "1.15"],
			);
			// The primary action's fill stands at 15:1 or more on the sheet.
			expect(contrast(c["--action"], c["--ink-2"])).toBeGreaterThanOrEqual(15);
			expect(differs).toEqual([]);
		});

		test("chart colour: slots, adjacent differences and contrast with the surface (section 7)", async ({
			page,
		}) => {
			await load(page, theme);
			const c = await colours(page, "plain");
			const slots = [1, 2, 3, 4, 5, 6].map((n) => c[`--chart-${n}`]);

			// Smallest ΔE (OKLab × 100) between adjacent slots, under normal vision and simulated deficiency.
			const adjacent = slots
				.slice(0, -1)
				.map((s, i) => smallestDeltaE(s, slots[i + 1]));
			const firstThree = [0, 1, 2].flatMap((i) =>
				[0, 1, 2]
					.filter((j) => j > i)
					.map((j) => smallestDeltaE(slots[i], slots[j])),
			);
			const min = (xs: number[]) => Math.min(...xs);
			const got = {
				adjacentDeficient: min(adjacent.map((r) => r.deficient)),
				adjacentNormal: min(adjacent.map((r) => r.normal)),
				firstThreeDeficient: min(firstThree.map((r) => r.deficient)),
				firstThreeNormal: min(firstThree.map((r) => r.normal)),
			};
			const doc = {
				dark: {
					adjacentDeficient: 10.0,
					adjacentNormal: 21.1,
					firstThreeDeficient: 8.5,
					firstThreeNormal: 15.6,
				},
				light: {
					adjacentDeficient: 8.8,
					adjacentNormal: 23.8,
					firstThreeDeficient: 19.5,
					firstThreeNormal: 25.4,
				},
			}[theme];
			for (const key of Object.keys(doc) as (keyof typeof doc)[])
				expect(got[key], key).toBeCloseTo(doc[key], 1);
			// The limits: 8 under deficiency and 15 under normal vision.
			expect(got.adjacentDeficient).toBeGreaterThanOrEqual(8);
			expect(got.adjacentNormal).toBeGreaterThanOrEqual(15);
			expect(got.firstThreeDeficient).toBeGreaterThanOrEqual(8);
			expect(got.firstThreeNormal).toBeGreaterThanOrEqual(15);

			// Contrast with the surface: 3:1, or visible labels. On light, yellow (slot 3) and aqua (slot 4) are under it
			// and always carry a direct label; no other slot may be.
			const underThree = slots
				.map((s, i) => ({ slot: i + 1, ratio: contrast(s, c["--ink-2"]) }))
				.filter((s) => s.ratio < 3)
				.map((s) => s.slot);
			expect(underThree).toEqual(theme === "dark" ? [] : [3, 4]);
		});

		test("the agent tone stays apart from both accent tokens (section 5.2)", async ({
			page,
		}) => {
			await load(page, theme);
			const c = await colours(page, "plain");
			for (const accent of ["--accent", "--accent-2"]) {
				const d = smallestDeltaE(c["--agent"], c[accent]);
				expect(
					d.normal,
					`--agent against ${accent}, normal vision`,
				).toBeGreaterThanOrEqual(20);
				expect(
					d.deficient,
					`--agent against ${accent}, simulated deficiency`,
				).toBeGreaterThanOrEqual(16);
			}
		});

		test("warning stays apart from danger and success where the theme can keep it apart (section 5.2)", async ({
			page,
		}) => {
			await load(page, theme);
			const c = await colours(page, "plain");
			const danger = smallestDeltaE(c["--warning"], c["--danger"]);
			const success = smallestDeltaE(c["--warning"], c["--success"]);
			if (theme === "dark") {
				// A reader called v1's dark warning and danger "nearly the same colour": 12 ΔE apart, 7 with a deficiency.
				for (const [name, d] of [
					["--danger", danger],
					["--success", success],
				] as const) {
					expect(
						d.normal,
						`--warning against ${name}, normal vision`,
					).toBeGreaterThanOrEqual(15);
					expect(
						d.deficient,
						`--warning against ${name}, simulated deficiency`,
					).toBeGreaterThanOrEqual(8);
				}
				// The document gives these four figures ("18 from danger and 16 from success, at least 12 and 10"),
				// so a change of the tokens has to change that sentence too.
				expect(Math.round(danger.normal)).toBe(18);
				expect(Math.round(success.normal)).toBe(16);
				expect(Math.floor(danger.deficient)).toBe(12);
				expect(Math.floor(success.deficient)).toBe(10);
			} else {
				// The light theme cannot keep them apart: every status colour must be dark enough for 4.5:1. The document
				// gives these two figures as the reason the glyph and the word may never be missing, so a change of the
				// tokens has to change that sentence.
				expect(Math.round(danger.normal)).toBe(10);
				expect(Math.round(danger.deficient)).toBe(2);
			}
		});
	});
}

for (const [theme, name, from, to] of [
	["dark", "--heat-1", "--ink-3", "--ramp-6"],
	["light", "--heat-2", "--ramp-2", "--ramp-3"],
] as const)
	test(`the ${theme} ${name} is the midpoint of ${from} and ${to} in OKLab`, async ({
		page,
	}) => {
		await load(page, theme);
		const c = await colours(page, "plain", [from, to, name]);
		const b = toOklab(c[to]);
		const h = toOklab(c[name]);
		const off = toOklab(c[from]).map((v, i) => (v + b[i]) / 2 - h[i]);
		expect(100 * Math.hypot(...off)).toBeLessThan(0.5);
	});

test("a bar whose length is the value begins with a step that shows on its track", () => {
	const index = readFileSync(
		new URL("../src/styles/index.css", import.meta.url),
		"utf8",
	);
	const bar = /@utility bg-heat \{([^}]*)\}/.exec(index)?.[1] ?? "";
	expect(bar.match(/--heat-\d/g)?.[0]).toBe("--heat-2");
});

test("switching the theme attribute changes every themed token without a reload", async ({
	page,
}) => {
	await load(page, "dark");
	const before = await colours(page, "plain");
	await page.evaluate(() =>
		document.documentElement.setAttribute("data-theme", "light"),
	);
	const after = await colours(page, "plain");
	// Everything that differs between the themes changed; everything that does not stayed.
	for (const name of colourNames) {
		const changes = documented.dark[name] !== documented.light[name];
		expect(hex(before[name]) !== hex(after[name]), name).toBe(changes);
	}
	await page.evaluate(() =>
		document.documentElement.removeAttribute("data-theme"),
	);
	const bare = await colours(page, "plain");
	// Without the attribute the dark theme applies.
	for (const name of colourNames)
		expect(hex(bare[name]), name).toBe(hex(before[name]));
});

test("each Tailwind colour points at the token it is named for", () => {
	// styles/index.css maps the tokens to utilities (`bg-primary-hover`). The README tells components to use these names,
	// so a slip such as `primary-hover` pointing at the pressed token must fail here and not in the app.
	const index = readFileSync(
		new URL("../src/styles/index.css", import.meta.url),
		"utf8",
	);
	const block = /@theme inline \{([^}]*)\}/.exec(index)?.[1] ?? "";
	const mapped = new Map(
		[...block.matchAll(/--color-([a-z0-9-]+):\s*var\(--([a-z0-9-]+)\);/g)].map(
			(m) => [m[1], m[2]],
		),
	);
	// A colour is named after the token it reads, except these.
	const exceptions: Record<string, string> = {
		accent: "ink-3", // shadcn's accent is a hover wash; ISD's --accent is the brand colour (see index.css)
		"accent-foreground": "chalk",
		brand: "accent",
		"brand-2": "accent-2",
		"primary-hover": "action-hover",
		"primary-press": "action-press",
	};
	const wrong = [...mapped]
		.filter(([name, token]) => token !== (exceptions[name] ?? name))
		.map(([name, token]) => `bg-${name} reads --${token}`);
	expect(wrong).toEqual([]);
	// Every name the README and the document use is mapped.
	const required = [
		"ink",
		"ink-2",
		"ink-3",
		"ink-4",
		"comp",
		"chip",
		"bubble",
		"chalk",
		"word-2",
		"quiet",
		"line",
		"line-2",
		"edge",
		"outline",
		"on-action",
		"select",
		"select-wash",
		"agent",
		"agent-wash",
		"scrim",
		"on-data-light",
		"on-data-dark",
		"primary-hover",
		"primary-press",
		"success",
		"warning",
		"danger",
		"danger-wash",
		"added",
		"removed",
		...[1, 2, 3, 4, 5, 6].map((n) => `chart-${n}`),
		...[0, 1, 2, 3, 4, 5, 6].map((n) => `heat-${n}`),
		...[1, 2, 3, 4].flatMap((n) => [`div-neg-${n}`, `div-pos-${n}`]),
	];
	expect(required.filter((name) => !mapped.has(name))).toEqual([]);
	// And every token a colour reads is declared in tokens.css.
	const declared = new Set(
		[...css.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1]),
	);
	expect(
		[...new Set(mapped.values())]
			.filter((token) => !declared.has(`--${token}`))
			.map((token) => `--${token}`),
	).toEqual([]);
});
