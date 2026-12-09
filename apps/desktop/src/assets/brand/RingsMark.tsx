// The ISD rings: two rings that overlap, the overlap a lens. Ported from marks/build.py in mbzuai-pai/ISD-Design
// (ecffe8d), with fewer arc segments so that it stays light at 16–32px. The colours are the mark's own ramp on ink;
// they belong to the logo, not to the theme, so they live here and not in the tokens.

const RAMP = [
	"#C24457",
	"#CE4F61",
	"#D85D6C",
	"#E36A77",
	"#EC7A85",
	"#F58C94",
	"#FAA3AA",
	"#FDC1C5",
	"#FFDCDF",
];
const SIZE = 100;
const WEIGHT = 19;
const OVERLAP = 0.5;
const STEPS = 36;

const n = (v: number) => Number(v.toFixed(2));

function colour(t: number) {
	const x = Math.min(Math.max(t, 0), 1) * (RAMP.length - 1);
	const i = Math.min(Math.floor(x), RAMP.length - 2);
	const [a, b] = [RAMP[i], RAMP[i + 1]].map((c) =>
		[1, 3, 5].map((k) => Number.parseInt(c.slice(k, k + 2), 16)),
	);
	return `rgb(${a.map((v, j) => Math.round(v + (b[j] - v) * (x - i))).join(" ")})`;
}

type Arc = { d: string; stroke: string };

function arcs(
	cx: number,
	cy: number,
	r: number,
	t0: number,
	t1: number,
	only?: [number, number],
): Arc[] {
	const out: Arc[] = [];
	for (let i = 0; i < STEPS; i++) {
		const a0 = (i * 360) / STEPS;
		const a1 = Math.min(((i + 1.18) * 360) / STEPS, 360);
		if (only && !(only[0] <= (a0 + a1) / 2 && (a0 + a1) / 2 <= only[1]))
			continue;
		const [p, q] = [a0, a1].map((a) => [
			cx + r * Math.sin((a * Math.PI) / 180),
			cy - r * Math.cos((a * Math.PI) / 180),
		]);
		out.push({
			d: `M${n(p[0])} ${n(p[1])}A${n(r)} ${n(r)} 0 0 1 ${n(q[0])} ${n(q[1])}`,
			stroke: colour(t0 + ((t1 - t0) * i) / (STEPS - 1)),
		});
	}
	return out;
}

const r = (SIZE - WEIGHT) / 2;
const d = OVERLAP * SIZE;
const [cy, c1, c2] = [SIZE / 2, SIZE / 2, SIZE / 2 + d];
const cross = (Math.acos(d / 2 / r) * 180) / Math.PI;
const hole = SIZE / 2 - WEIGHT + 1;
const mid = SIZE / 2 + d / 2;
const tip = Math.sqrt(hole * hole - (d / 2) ** 2);
const LENS = `M${n(mid)} ${n(cy - tip)}A${hole} ${hole} 0 0 1 ${n(mid)} ${n(cy + tip)}A${hole} ${hole} 0 0 1 ${n(mid)} ${n(cy - tip)}Z`;
// The left ring passes over the right ring at the top and under it at the bottom, like two links of a chain.
const PATHS = [
	...arcs(c1, cy, r, 0, 0.5),
	...arcs(c2, cy, r, 0.5, 1),
	...arcs(c1, cy, r, 0, 0.5, [90 - cross - 30, 90 - cross + 30]),
];
const WIDTH = d + SIZE;

export type RingsMarkProps = {
	/** Height in pixels; the mark is 1.5 times as wide. */
	size?: number;
	/** Accessible name. Leave empty when a visible "ISD" label sits next to the mark. */
	title?: string;
	className?: string;
};

/** The ISD rings symbol as inline SVG. */
export function RingsMark({ size = 24, title, className }: RingsMarkProps) {
	return (
		<svg
			viewBox={`0 0 ${WIDTH} ${SIZE}`}
			width={(size * WIDTH) / SIZE}
			height={size}
			className={className}
			role={title ? "img" : undefined}
			aria-hidden={title ? undefined : true}
			aria-label={title}
			focusable="false"
		>
			<path d={LENS} fill={RAMP[RAMP.length - 1]} />
			<g fill="none" strokeWidth={WEIGHT} strokeLinecap="butt">
				{PATHS.map((p, i) => (
					// biome-ignore lint/suspicious/noArrayIndexKey: a fixed, generated list
					<path key={i} d={p.d} stroke={p.stroke} />
				))}
			</g>
		</svg>
	);
}

/** The product lockup: rings, then "ISD" in medium and "Studio" in regular. */
export function Lockup({
	size = 20,
	className,
}: {
	size?: number;
	className?: string;
}) {
	return (
		<span
			className={["inline-flex items-center gap-2.5", className]
				.filter(Boolean)
				.join(" ")}
		>
			<RingsMark size={size} />
			<span className="text-[15px] leading-none tracking-[-0.01em] text-chalk">
				<span className="font-medium">ISD</span>{" "}
				<span className="font-normal">Studio</span>
			</span>
		</span>
	);
}
