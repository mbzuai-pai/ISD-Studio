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
const [r1, r2, r3, r4, r5, r6] = Object.values(ramp);

// What the document's tables give, token by token and theme by theme: sections 5.1 and 7. A step of the ramp is written
// as its value.
const documented: Record<Theme, Record<string, string>> = {
	dark: {
		"--ink": "#111013",
		"--ink-2": "#18161b",
		"--ink-3": "#201e24",
		"--ink-4": "#29262e",
		"--chalk": "#f3f1ee",
		"--quiet": "#aba6b0",
		"--line": "#34313a",
		"--line-2": "#4a4651",
		"--outline": "#77737e",
		...ramp,
		"--accent": "#d8606c",
		"--accent-hover": r2,
		"--accent-press": r3,
		"--on-accent": "#111013",
		"--accent-2": "#f8858d",
		"--select": "#f3f1ee",
		"--select-wash": "#322f39",
		"--ring": "#f3f1ee",
		"--on-data-light": "#ffffff",
		"--on-data-dark": "#000000",
		"--success": "#6fbf8f",
		"--warning": "#e8c547",
		"--danger": "#f07a4f",
		"--agent": "#9aa9ff",
		"--agent-wash": "#1f2030",
		"--paper": "#ffffff",
		"--chart-1": "#d8606c",
		"--chart-2": "#338ced",
		"--chart-3": "#d28e05",
		"--chart-4": "#00a888",
		"--chart-5": "#9887ef",
		"--chart-6": "#0aac23",
		"--heat-0": "#201e24",
		"--heat-1": r6,
		"--heat-2": r5,
		"--heat-3": r4,
		"--heat-4": r3,
		"--heat-5": r2,
		"--heat-6": r1,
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
		"--ink": "#f5f3f0",
		"--ink-2": "#ffffff",
		"--ink-3": "#eceae6",
		"--ink-4": "#e1ded9",
		"--chalk": "#18161b",
		"--quiet": "#5f5a66",
		"--line": "#dcd9d5",
		"--line-2": "#c9c5c0",
		"--outline": "#7d7984",
		...ramp,
		"--accent": "#d8606c",
		"--accent-hover": r3,
		"--accent-press": "#d25766",
		"--on-accent": "#111013",
		"--accent-2": "#ad3448",
		"--select": "#18161b",
		"--select-wash": "#e1ded9",
		"--ring": "#18161b",
		"--on-data-light": "#ffffff",
		"--on-data-dark": "#000000",
		"--success": "#1b6f44",
		"--warning": "#855600",
		"--danger": "#b0360f",
		"--agent": "#3d4bb8",
		"--agent-wash": "#eceefb",
		"--paper": "#ffffff",
		"--chart-1": r4,
		"--chart-2": "#257de0",
		"--chart-3": "#f2a600",
		"--chart-4": "#00b894",
		"--chart-5": "#6a4ce2",
		"--chart-6": "#008a17",
		"--heat-0": "#eceae6",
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
		"--shadow-pop": "0 8px 24px rgb(0 0 0 / 0.5)",
		"--scrim": "rgb(0 0 0 / 0.55)",
	},
	light: {
		"--shadow-pop": "0 8px 24px rgb(24 22 27 / 0.16)",
		"--scrim": "rgb(24 22 27 / 0.32)",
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
					text: getComputedStyle(el).getPropertyValue(name).trim(),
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

		test("a project that brings its own ramp gets its own hover and chart stops, and keeps a neutral selection and ring", async ({
			page,
		}) => {
			await load(page, theme);
			const got = await colours(page, "custom", [
				"--select",
				"--select-wash",
				"--ring",
				"--chalk",
				"--accent-hover",
				"--accent-press",
				"--chart-1",
				"--heat-1",
				"--heat-6",
				"--div-pos-1",
				"--div-pos-4",
			]);
			// The custom ramp is #010101 to #060606; each token must name its step of that ramp. `--accent-press` in the
			// light theme is a literal of the built-in ramp and stays.
			const step = (n: number) => `#0${n}0${n}0${n}`;
			const expected: Record<string, string> =
				theme === "dark"
					? {
							"--accent-hover": step(2),
							"--accent-press": step(3),
							"--chart-1": documented.dark["--accent"],
							"--heat-1": step(6),
							"--heat-6": step(1),
							"--div-pos-1": step(6),
							"--div-pos-4": step(2),
						}
					: {
							"--accent-hover": step(3),
							"--accent-press": "#d25766",
							"--chart-1": step(4),
							"--heat-1": step(2),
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
			if (hex(got["--select-wash"]) !== documented[theme]["--select-wash"])
				wrong.push(
					`--select-wash is ${hex(got["--select-wash"])}, not ${documented[theme]["--select-wash"]}`,
				);
			expect(wrong).toEqual([]);
		});

		test("contrast: every text and control pairing meets WCAG 2.2 AA", async ({
			page,
		}, testInfo) => {
			await load(page, theme);
			const c = await colours(page, "plain");
			const pair = (fg: string, bg: string) => contrast(c[fg], c[bg]);

			type Check = { fg: string; bg: string; needs: number; what: string };
			const checks: Check[] = [];
			const add = (fg: string, bgs: string[], needs: number, what: string) => {
				for (const bg of bgs) checks.push({ fg, bg, needs, what });
			};
			const grounds = ["--ink", "--ink-2", "--ink-3", "--ink-4"];
			const washes = ["--select-wash", "--agent-wash"];

			// Text: 4.5. Words and quieter words (placeholders too) on every ground and on both washes.
			add("--chalk", [...grounds, ...washes], 4.5, "words");
			add(
				"--quiet",
				[...grounds, ...washes],
				4.5,
				"quieter words, placeholders",
			);
			add(
				"--accent-2",
				[...grounds, "--select-wash"],
				4.5,
				"small coloured words, links",
			);
			for (const status of ["--success", "--warning", "--danger"])
				add(status, grounds, 4.5, "status, icon and word");
			add("--agent", [...grounds, "--agent-wash"], 4.5, "agent tone");
			add(
				"--on-accent",
				["--accent", "--accent-hover", "--accent-press"],
				4.5,
				"words on the primary action",
			);

			// Controls and graphics: 3. A control's boundary, the focus ring, the selection bar, the agent tone as a glyph.
			add("--outline", grounds, 3, "control outline");
			add(
				"--outline",
				["--heat-0"],
				3,
				"a base painted with the lowest heat stop",
			);
			add("--ring", [...grounds, ...washes], 3, "focus ring");
			add("--select", [...grounds, "--select-wash"], 3, "selection bar");
			for (const status of ["--success", "--warning", "--danger", "--agent"])
				add(status, grounds, 3, "status or agent glyph");
			// The person's selection on data: a chalk line between two surface casings meets them at 15.9:1 or more.
			add("--chalk", ["--ink-2"], 15.9, "selection line and its casings");

			const rows = checks.map((k) => ({ ...k, ratio: pair(k.fg, k.bg) }));
			// Letters on painted data: pure white or pure black, whichever is better, reaches 4.5 on every fill defined.
			const fills = [
				...Object.keys(ramp),
				"--accent",
				"--accent-hover",
				"--accent-press",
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
			expect(rows.length).toBeGreaterThan(90);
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
					"--chalk": [16.8, 15.9, 14.6, 13.2],
					"--quiet": [8.0, 7.5, 6.9, 6.2],
					"--accent-2": [7.9, 7.5, 6.9, 6.2],
					"--success": [8.6, 8.1, 7.5, 6.8],
					"--warning": [11.3, 10.7, 9.8, 8.9],
					"--danger": [6.9, 6.5, 6.0, 5.4],
					"--agent": [8.6, 8.1, 7.5, 6.7],
					"--outline": [4.1, 3.9, 3.6, 3.2],
				},
				light: {
					"--chalk": [16.2, 18.0, 14.9, 13.4],
					"--quiet": [6.0, 6.7, 5.6, 5.0],
					"--accent-2": [5.6, 6.2, 5.2, 4.7],
					"--success": [5.6, 6.2, 5.1, 4.6],
					"--warning": [5.7, 6.3, 5.3, 4.7],
					"--danger": [5.6, 6.2, 5.2, 4.6],
					"--agent": [6.5, 7.2, 6.0, 5.4],
					"--outline": [3.8, 4.3, 3.5, 3.2],
				},
			};
			const differs: string[] = [];
			for (const [fg, figures] of Object.entries(table[theme]))
				ground.forEach((bg, i) => {
					const got = contrast(c[fg], c[bg]);
					if (Math.abs(got - figures[i]) > 0.05)
						differs.push(
							`${fg} on ${bg}: ${got.toFixed(2)}, the document says ${figures[i]}`,
						);
				});
			// Words on the primary action, its hovered fill and its pressed fill.
			const onAccent = { dark: [5.2, 8.5, 5.9], light: [5.2, 5.9, 4.8] }[theme];
			["--accent", "--accent-hover", "--accent-press"].forEach((bg, i) => {
				const got = contrast(c["--on-accent"], c[bg]);
				if (Math.abs(got - onAccent[i]) > 0.05)
					differs.push(
						`--on-accent on ${bg}: ${got.toFixed(2)}, the document says ${onAccent[i]}`,
					);
			});
			// The focus ring is --chalk: against the four grounds and the two washes, at least 11.6 (dark) and 13.3 (light).
			const ring = Math.min(
				...[...ground, "--select-wash", "--agent-wash"].map((bg) =>
					contrast(c["--ring"], c[bg]),
				),
			);
			if (ring < { dark: 11.6, light: 13.3 }[theme])
				differs.push(`--ring is ${ring.toFixed(2)} at its lowest`);
			// Quieter words on the washes: 5.5 and 6.7 (dark), 5.0 and 5.8 (light).
			{
				const washes = ["--select-wash", "--agent-wash"].map((bg) =>
					contrast(c["--quiet"], c[bg]),
				);
				const doc = { dark: [5.5, 6.7], light: [5.0, 5.8] }[theme];
				if (washes.some((w, i) => Math.abs(w - doc[i]) > 0.05))
					differs.push(
						`quieter words on the washes: ${washes.map((w) => w.toFixed(2))}`,
					);
			}
			// The primary action's fill on the light surface is 3.6:1: acceptable because its label identifies it.
			if (theme === "light")
				expect(contrast(c["--accent"], c["--ink-2"])).toBeCloseTo(3.6, 1);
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

test("the light --heat-2 is the midpoint of --ramp-2 and --ramp-3 in OKLab", async ({
	page,
}) => {
	await load(page, "light");
	const c = await colours(page, "plain", ["--ramp-2", "--ramp-3", "--heat-2"]);
	const a = toOklab(c["--ramp-2"]);
	const b = toOklab(c["--ramp-3"]);
	const h = toOklab(c["--heat-2"]);
	const middle = a.map((v, i) => (v + b[i]) / 2);
	const distance =
		100 * Math.hypot(h[0] - middle[0], h[1] - middle[1], h[2] - middle[2]);
	expect(distance).toBeLessThan(0.5);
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
		"primary-hover": "accent-hover",
		"primary-press": "accent-press",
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
		"chalk",
		"quiet",
		"line",
		"line-2",
		"outline",
		"on-accent",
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
