// Development-only gallery of the design tokens in both themes: `npm run dev`, then open /?tokens. Not in the production
// bundle. Each panel carries its own `data-theme`, so the two themes sit side by side whatever the page's theme is; the
// contrast figures are computed from the values the browser resolved for that panel. A panel has no `data-project` of
// its own: the root carries the default ramp, and a project block inside a dark panel on a light page is the one
// combination tokens.css does not support.
import { useLayoutEffect, useRef, useState } from "react";
import { SegmentedControl } from "@/components";
import { contrast, parseColour, type Rgb, toHex } from "./colour";
import {
	readThemePreference,
	setThemePreference,
	type Theme,
	type ThemePreference,
} from "./theme";

type Values = Record<string, Rgb>;

const names = [
	"--ink",
	"--ink-2",
	"--ink-3",
	"--ink-4",
	"--comp",
	"--chip",
	"--bubble",
	"--chalk",
	"--word-2",
	"--quiet",
	"--line",
	"--line-2",
	"--outline",
	"--action",
	"--action-hover",
	"--action-press",
	"--on-action",
	"--accent",
	"--accent-2",
	"--select",
	"--select-wash",
	"--ring",
	"--success",
	"--warning",
	"--danger",
	"--found",
	"--found-on",
	"--missing",
	"--agent",
	"--agent-wash",
	"--on-data-light",
	"--on-data-dark",
	...[1, 2, 3, 4, 5, 6].flatMap((n) => [`--ramp-${n}`, `--chart-${n}`]),
	...[0, 1, 2, 3, 4, 5, 6].map((n) => `--heat-${n}`),
	...[4, 3, 2, 1].map((n) => `--div-neg-${n}`),
	...[1, 2, 3, 4].map((n) => `--div-pos-${n}`),
];

const grounds = [
	"--ink",
	"--ink-2",
	"--ink-3",
	"--ink-4",
	"--select-wash",
	"--comp",
	"--chip",
	"--bubble",
];
const words = [
	"--chalk",
	"--word-2",
	"--quiet",
	"--accent-2",
	"--success",
	"--warning",
	"--danger",
	"--agent",
];
const needs: Record<string, number> = {
	"--outline": 3,
	"--ring": 3,
};

function Swatch({
	name,
	values,
	label,
}: {
	name: string;
	values: Values;
	label?: string;
}) {
	const rgb = values[name];
	const light = rgb && contrast(rgb, [255, 255, 255]) < 3;
	return (
		<div className="grid gap-1" title={name}>
			<div
				className="h-9 rounded-md border border-line"
				style={{ background: `var(${name})` }}
			>
				{label && (
					<span
						className="grid h-full place-items-center text-xs font-medium"
						style={{
							color: light ? "var(--on-data-dark)" : "var(--on-data-light)",
						}}
					>
						{label}
					</span>
				)}
			</div>
			<div className="text-xs leading-tight text-quiet">
				<div className="text-chalk">{name.slice(2)}</div>
				<div className="font-mono">{rgb ? toHex(rgb) : ""}</div>
			</div>
		</div>
	);
}

function Panel({ theme }: { theme: Theme }) {
	const ref = useRef<HTMLDivElement>(null);
	const [values, setValues] = useState<Values>({});
	useLayoutEffect(() => {
		const style = getComputedStyle(ref.current as Element);
		const next: Values = {};
		for (const name of names)
			next[name] = parseColour(style.getPropertyValue(name)).rgb;
		setValues(next);
	}, []);
	const ratio = (fg: string, bg: string) =>
		values[fg] && values[bg] ? contrast(values[fg], values[bg]) : 0;
	return (
		<div
			ref={ref}
			data-theme={theme}
			className="grid content-start gap-7 rounded-xl border border-line bg-ink p-6 text-chalk"
		>
			<h2 className="title-section">
				{theme === "dark" ? "Dark theme" : "Light theme"}
			</h2>

			<section className="grid gap-3">
				<h3 className="eyebrow">Grounds, words and their contrast</h3>
				<table className="w-full border-collapse text-xs">
					<thead>
						<tr className="text-left text-quiet">
							<th className="pb-1 font-medium">on</th>
							{grounds.map((g) => (
								<th key={g} className="pb-1 font-medium">
									{g.slice(2)}
								</th>
							))}
						</tr>
					</thead>
					<tbody>
						{words.map((w) => (
							<tr key={w}>
								<th className="py-0.5 text-left font-medium">{w.slice(2)}</th>
								{grounds.map((g) => (
									<td
										key={g}
										className="px-2 py-1"
										style={{ background: `var(${g})`, color: `var(${w})` }}
									>
										Aa {ratio(w, g).toFixed(1)}
									</td>
								))}
							</tr>
						))}
					</tbody>
				</table>
			</section>

			<section className="grid gap-3">
				<h3 className="eyebrow">Controls, selection and focus</h3>
				<div className="flex flex-wrap items-center gap-3">
					<span
						className="inline-flex h-8 items-center rounded-md border bg-ink-2 px-3 text-sm"
						style={{ borderColor: "var(--outline)" }}
					>
						Control outline {ratio("--outline", "--ink-2").toFixed(1)}
					</span>
					<span
						className="inline-flex h-8 items-center rounded-md bg-ink-2 px-3 text-sm"
						style={{ outline: "2px solid var(--ring)", outlineOffset: 2 }}
					>
						Focus ring {ratio("--ring", "--ink-2").toFixed(1)}
					</span>
					<span
						className="inline-flex h-8 items-center rounded-md px-3 text-sm font-medium"
						style={{ background: "var(--select-wash)" }}
					>
						Selected row
					</span>
					<span
						className="inline-flex h-8 items-center rounded-md px-3 text-sm font-medium"
						style={{
							background: "var(--select-wash)",
							boxShadow: "inset 0 0 0 1px var(--outline)",
						}}
					>
						On
					</span>
					<span className="inline-flex h-8 items-center rounded-md px-3 text-sm text-quiet">
						Off
					</span>
					<span
						className="inline-flex h-8 items-center gap-1.5 px-3 text-sm"
						style={{ background: "var(--agent-wash)", color: "var(--agent)" }}
					>
						Agent 1
					</span>
				</div>
				<div className="flex flex-wrap items-center gap-3">
					{(
						[
							["Primary", "--action"],
							["Hovered", "--action-hover"],
							["Pressed", "--action-press"],
						] as const
					).map(([label, bg]) => (
						<span
							key={bg}
							className="inline-flex h-8 items-center rounded-md px-3 text-sm font-medium"
							style={{ background: `var(${bg})`, color: "var(--on-action)" }}
						>
							{label} {ratio("--on-action", bg).toFixed(1)}
						</span>
					))}
					<span
						className="inline-flex h-8 items-center rounded-md px-3 text-sm"
						style={{
							background: "var(--comp)",
							boxShadow: "var(--shadow-card)",
						}}
					>
						Card
					</span>
					<span
						className="inline-flex h-8 items-center rounded-md px-3 text-sm"
						style={{
							background: "var(--comp)",
							boxShadow: "var(--shadow-pop)",
						}}
					>
						Popover
					</span>
				</div>
			</section>

			<section className="grid gap-3">
				<h3 className="eyebrow">Chart colour, slots 1 to 6</h3>
				<div className="grid grid-cols-6 gap-2">
					{[1, 2, 3, 4, 5, 6].map((n) => (
						<Swatch
							key={n}
							name={`--chart-${n}`}
							values={values}
							label={`${ratio(`--chart-${n}`, "--ink-2").toFixed(1)}`}
						/>
					))}
				</div>
			</section>

			<section className="grid gap-3">
				<h3 className="eyebrow">Magnitude and signed values</h3>
				<div className="grid grid-cols-7 gap-1.5">
					{[0, 1, 2, 3, 4, 5, 6].map((n) => (
						<Swatch key={n} name={`--heat-${n}`} values={values} />
					))}
				</div>
				<div className="grid grid-cols-9 gap-1.5">
					{[4, 3, 2, 1].map((n) => (
						<Swatch key={`n${n}`} name={`--div-neg-${n}`} values={values} />
					))}
					<Swatch name="--ink-3" values={values} />
					{[1, 2, 3, 4].map((n) => (
						<Swatch key={`p${n}`} name={`--div-pos-${n}`} values={values} />
					))}
				</div>
			</section>

			<section className="grid gap-3">
				<h3 className="eyebrow">Status</h3>
				<div className="flex flex-wrap gap-3 text-sm">
					{["--success", "--warning", "--danger"].map((s) => (
						<span key={s} style={{ color: `var(${s})` }}>
							● {s.slice(2)}
						</span>
					))}
				</div>
			</section>
			<p className="text-xs text-quiet">
				Needs 4.5 for words, 3 for {Object.keys(needs).join(" and ")} (WCAG 2.2
				AA).
			</p>
		</div>
	);
}

export function TokenGallery() {
	const [preference, setPreference] = useState<ThemePreference>(
		readThemePreference(),
	);
	return (
		<div className="mx-auto grid max-w-[1280px] gap-6 px-8 py-10">
			<header className="flex flex-wrap items-end justify-between gap-4">
				<div className="grid gap-1">
					<span className="eyebrow">Development</span>
					<h1 className="title-page">Design tokens</h1>
					<p className="text-sm text-quiet">
						docs/design/design-system.md, sections 5 and 7. Each panel sets its
						own theme; the page's theme follows this switch.
					</p>
				</div>
				<SegmentedControl
					aria-label="Page theme"
					value={preference}
					onValueChange={(v) => {
						setPreference(v);
						setThemePreference(v);
					}}
					items={[
						{ value: "system", label: "System" },
						{ value: "dark", label: "Dark" },
						{ value: "light", label: "Light" },
					]}
				/>
			</header>
			<div className="grid gap-6 lg:grid-cols-2">
				<Panel theme="dark" />
				<Panel theme="light" />
			</div>
		</div>
	);
}
