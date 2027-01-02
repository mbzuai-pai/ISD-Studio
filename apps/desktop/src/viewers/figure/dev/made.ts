// Figures as an agent's scripts make them, drawn here: a plot saved as pixels, one of lines, a tall heatmap, a few pixels, and one
// without a ground of its own.

/** A file, and its sides where the service can tell them. */
export type Made = { blob: Blob; width: number | null; height: number | null };

/** As the service sends it. */
export const base64 = async (blob: Blob) => {
	let text = "";
	for (const one of new Uint8Array(await blob.arrayBuffer()))
		text += String.fromCharCode(one);
	return btoa(text);
};

/** The same numbers every time. */
function numbers(seed: number) {
	let at = seed;
	return () => {
		at = (at * 1103515245 + 12345) % 2147483648;
		return at / 2147483648;
	};
}

async function painted(
	width: number,
	height: number,
	paint: (on: CanvasRenderingContext2D) => void,
): Promise<Made> {
	const canvas = document.createElement("canvas");
	canvas.width = width;
	canvas.height = height;
	const on = canvas.getContext("2d");
	if (on) paint(on);
	const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done));
	return { blob: blob ?? new Blob(), width, height };
}

function axes(
	on: CanvasRenderingContext2D,
	[width, height]: [number, number],
	[across, up]: [string, string],
) {
	on.strokeStyle = "#333";
	on.lineWidth = 3;
	on.beginPath();
	on.moveTo(200, 80);
	on.lineTo(200, height - 200);
	on.lineTo(width - 80, height - 200);
	on.stroke();
	on.fillStyle = "#222";
	on.font = "48px sans-serif";
	on.textAlign = "center";
	on.fillText(across, width / 2, height - 60);
	on.save();
	on.translate(80, height / 2);
	on.rotate(-Math.PI / 2);
	on.fillText(up, 0, 0);
	on.restore();
}

const volcano = (ground?: string) =>
	painted(2400, 1600, (on) => {
		if (ground) {
			on.fillStyle = ground;
			on.fillRect(0, 0, 2400, 1600);
		}
		axes(on, [2400, 1600], ["log2 fold change", "−log10 p"]);
		const next = numbers(7);
		for (let i = 0; i < 1800; i++) {
			const change = (next() + next() + next() - 1.5) * 4;
			const sure = Math.abs(change) * next() * 4 + next();
			const isFound = Math.abs(change) > 1.5 && sure > 3;
			on.fillStyle = isFound ? (change > 0 ? "#b5342c" : "#2f6db0") : "#9aa0a6";
			on.beginPath();
			on.arc(1300 + change * 180, 1380 - sure * 62, 7, 0, 7);
			on.fill();
		}
	});

const drawing = (sides: string): Made => ({
	blob: new Blob(
		[
			`<?xml version="1.0" encoding="utf-8"?><!-- an <svg> without a size --><svg xmlns="http://www.w3.org/2000/svg" ${sides}><rect x="-10" width="320" height="190" fill="#2f6db0"/></svg>`,
		],
		{ type: "image/svg+xml" },
	),
	width: null,
	height: null,
});

export const FIGURES = {
	volcano: () => volcano("#fff"),
	clear: () => volcano(),
	tall: () =>
		painted(900, 5200, (on) => {
			const next = numbers(3);
			for (let row = 0; row < 260; row++)
				for (let column = 0; column < 12; column++) {
					const heat = Math.round(255 * next());
					on.fillStyle = `rgb(255 ${heat} ${heat})`;
					on.fillRect(180 + column * 58, row * 20, 57, 19);
					on.fillStyle = "#333";
					on.font = "15px monospace";
					on.fillText(
						`RNA-${String(row + 1).padStart(3, "0")}`,
						90,
						row * 20 + 15,
					);
				}
		}),
	small: () =>
		painted(48, 32, (on) => {
			const next = numbers(5);
			for (let x = 0; x < 48; x++)
				for (let y = 0; y < 32; y++) {
					const grey = Math.round(70 + 150 * next());
					on.fillStyle = `rgb(${grey} ${grey} ${grey})`;
					on.fillRect(x, y, 1, 1);
				}
		}),
	lines: async () => {
		const next = numbers(11);
		const at = Array.from(
			{ length: 40 },
			(_, i) =>
				`${60 + i * 13},${300 - 200 * (1 - Math.exp(-i / 9)) - 14 * next()}`,
		);
		const text = `<svg xmlns="http://www.w3.org/2000/svg" width="620" height="380" font-family="sans-serif" font-size="13"><path d="M60 40V320H590" fill="none" stroke="#333"/><polyline points="${at.join(" ")}" fill="none" stroke="#2f6db0" stroke-width="2"/>${at.map((one) => `<circle cx="${one.split(",")[0]}" cy="${one.split(",")[1]}" r="3" fill="#2f6db0"/>`).join("")}<text x="325" y="355" text-anchor="middle">Reads (million)</text><text transform="translate(24 180) rotate(-90)" text-anchor="middle">Transcripts found</text></svg>`;
		return {
			blob: new Blob([text], { type: "image/svg+xml" }),
			width: null,
			height: null,
		};
	},
	/** One that says how large it is only by its view box, and one that does not say it at all. */
	unsized: async () => drawing('viewBox="-10 0 620 380" width="100%"'),
	bare: async () => drawing(""),
	/** With what a page would run or fetch. */
	hostile: async () => ({
		blob: new Blob(
			[
				`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="600" height="400" onload="parent.ran = top.ran = 1"><script>window.ran = 1; fetch("/outside-1")</script><style>@import url("/outside-2");</style><image href="${location.origin}/outside-3.png" width="50" height="50"/><use xlink:href="${location.origin}/outside-4.svg#a"/><foreignObject width="100" height="50"><iframe xmlns="http://www.w3.org/1999/xhtml" src="${location.origin}/outside-5"/></foreignObject><rect width="600" height="400" fill="#2f6db0"/></svg>`,
			],
			{ type: "image/svg+xml" },
		),
		width: null,
		height: null,
	}),
} satisfies { [name: string]: () => Promise<Made> };
export type FigureName = keyof typeof FIGURES;
