// What the graphics card draws of a model, pixel by pixel, from flat squares that face the person: whose place, colour and marks are
// known. The page is only there to have a window with WebGL and the modules of the viewer.
import { expect, type Page, test } from "@playwright/test";
import {
	ALSO,
	ATOMS,
	coloursOf,
	HOVERED,
	type Look,
	OTHER,
	SELECTED,
	type Stage,
	type Tones,
	UNMEASURED,
} from "../src/viewers/model/stage";
import { MODULES } from "./components-page";

test.use({ baseURL: MODULES, viewport: { width: 400, height: 300 } });

/** A square with this middle and half of its side, in ångströms: ten pixels each. Nearer to the person with a larger z. */
type Square = {
	owner: number;
	at: [x: number, y: number, z: number];
	half: number;
	colour?: [number, number, number];
	marks?: number;
	/** Which element's colour it has where its residue has no value: 0 for none. */
	tint?: number;
};
const RED: [number, number, number] = [200, 40, 40];
const BLUE: [number, number, number] = [40, 40, 200];
const GROUND = [20, 20, 20];
const WORDS = [250, 250, 250];
const EDGE = [0, 255, 0];

type Asked = {
	squares: readonly Square[];
	size?: { width: number; height: number };
	/** Pixels of the screen for one of the window. */
	ratio?: number;
	/** Places of the pane: which colour is there, and whose it is. */
	points?: readonly (readonly [number, number])[];
	boxes?: readonly { x: number; y: number; width: number; height: number }[];
	count?: number;
	/** From where on something is behind, in ångströms from the middle. */
	front?: number;
	/** How large the whole model is: where it is much larger than the pane, one is close up. */
	radius?: number;
};
/** Draws them, looked at along z, and says what is there. */
async function drawn(page: Page, asked: Asked) {
	await page.goto("/?structure=one");
	return page.evaluate(
		async ({ squares, size, ratio, points, boxes, count, tones, ...rest }) => {
			const at = "/src/viewers/model/stage.ts";
			const { Stage: Drawing } = (await import(at)) as {
				Stage: typeof Stage;
			};
			if (ratio)
				Object.defineProperty(window, "devicePixelRatio", { value: ratio });
			const canvas = document.createElement("canvas");
			const stage = Drawing.on(canvas);
			if (!stage) throw new Error("this window has no WebGL 2");
			const corners = [-1, -1, 1, -1, 1, 1, -1, 1];
			const shape = {
				places: new Float32Array(
					squares.flatMap(({ at: [x, y, z], half }) =>
						[0, 2, 4, 6].flatMap((i) => [
							x + corners[i] * half,
							y + corners[i + 1] * half,
							z,
						]),
					),
				),
				normals: new Float32Array(
					squares.flatMap(() => [0, 1, 2, 3].flatMap(() => [0, 0, 1])),
				),
				owners: new Float32Array(
					squares.flatMap(({ owner }) => [owner, owner, owner, owner]),
				),
				tints: new Uint8Array(
					squares.flatMap(({ tint = 0 }) => [tint, tint, tint, tint]),
				),
				corners: new Uint32Array(
					squares.flatMap((_, i) =>
						[0, 1, 2, 0, 2, 3].map((one) => 4 * i + one),
					),
				),
				thick: 1,
			};
			stage.shape(shape);
			const most = Math.max(...squares.map(({ owner }) => owner));
			const colours = new Uint8Array(4 * (most + 1));
			for (const { owner, colour = [128, 128, 128], marks = 0 } of squares)
				colours.set([...colour, marks], 4 * owner);
			stage.paints(colours);
			const look: Look = {
				camera: {
					turn: [
						[1, 0, 0],
						[0, 1, 0],
						[0, 0, 1],
					],
					at: [0, 0, 0],
					scale: 10,
				},
				size,
				tones,
				...rest,
			};
			stage.draw(look);
			// As the browser shows it: scaled down to the size of the pane.
			const small = document.createElement("canvas");
			[small.width, small.height] = [size.width, size.height];
			const on = small.getContext("2d");
			on?.drawImage(canvas, 0, 0, size.width, size.height);
			const covered = stage.coveredFrom(look);
			const out = {
				wide: canvas.width,
				high: canvas.height,
				colours: points.map(([x, y]) => [
					...(on?.getImageData(x, y, 1, 1).data.slice(0, 3) ?? []),
				]),
				owners: points.map(([x, y]) => stage.at(x, y, 0)),
				covered: boxes.map((box) => covered(box)),
				seen: [...stage.seen(count)],
				again: "",
				held: 0,
				whenLost: false,
			};
			// What the next view gets: the same drawing with nothing in it, on which all of it can be drawn once more.
			const before = canvas.toDataURL();
			stage.rests();
			out.held = canvas.width * canvas.height;
			const next = Drawing.rested();
			if (next !== stage || Drawing.rested())
				throw new Error("not one drawing");
			next.shape(shape);
			next.paints(colours);
			next.draw(look);
			out.again = canvas.toDataURL() === before ? "the same" : "another";
			// One that was taken away meanwhile is of no use.
			next.rests();
			canvas
				.getContext("webgl2")
				?.getExtension("WEBGL_lose_context")
				?.loseContext();
			out.whenLost = Drawing.rested() !== undefined;
			return out;
		},
		{
			size: { width: 200, height: 200 },
			points: [],
			boxes: [],
			count: 0,
			front: 0,
			radius: 20,
			...asked,
			tones: {
				ground: GROUND,
				words: WORDS,
				edge: EDGE,
				plain: [128, 128, 128],
				elements: [BLUE, RED, RED, RED, RED, [150, 60, 200], EDGE],
			} as unknown as Look["tones"],
		},
	);
}
const light = (colour: readonly number[]) =>
	colour.reduce((sum, one) => sum + one, 0);

test("what is nearer covers what is behind it, in whatever order the file has them", async ({
	page,
}) => {
	const [far, near]: Square[] = [
		{ owner: 0, at: [0, 0, 0], half: 5, colour: RED },
		{ owner: 1, at: [0, 0, 6], half: 2, colour: BLUE },
	];
	for (const squares of [
		[far, near],
		[near, far],
	]) {
		const { owners, colours } = await drawn(page, {
			squares,
			points: [
				[100, 100],
				[65, 100],
				[10, 10],
			],
		});
		expect(owners).toEqual([1, 0, undefined]);
		expect(colours[0][2]).toBeGreaterThan(colours[0][0] + 80);
		expect(colours[1][0]).toBeGreaterThan(colours[1][2] + 80);
		expect(colours[2]).toEqual(GROUND);
	}
});

test("right is right and up is up, and what is nearer is larger", async ({
	page,
}) => {
	const { owners, seen } = await drawn(page, {
		squares: [
			{ owner: 0, at: [5, 4, 0], half: 1 },
			{ owner: 1, at: [-5, 4, 0], half: 1 },
			{ owner: 2, at: [0, -5, 20], half: 1 },
		],
		points: [
			[150, 60],
			[50, 60],
			[100, 163],
		],
		count: 3,
	});
	expect(owners).toEqual([0, 1, 2]);
	// Two ångströms are twenty pixels at the middle, and a quarter more so near to the eye.
	expect(seen[0]).toBeGreaterThan(370);
	expect(seen[0]).toBeLessThan(430);
	expect(seen[2] / seen[0]).toBeGreaterThan(1.4);
	expect(seen[2] / seen[0]).toBeLessThan(1.75);
});

test("each residue of a very large model has its own name and colour", async ({
	page,
}) => {
	const { owners, colours } = await drawn(page, {
		squares: [
			{ owner: 3, at: [-5, 0, 0], half: 2, colour: RED },
			{ owner: 1027, at: [0, 0, 0], half: 2, colour: BLUE },
			{ owner: 70_003, at: [5, 0, 0], half: 2, colour: [40, 200, 40] },
		],
		points: [
			[50, 100],
			[100, 100],
			[150, 100],
		],
	});
	expect(owners).toEqual([3, 1027, 70_003]);
	const strongest = colours.map((one) => one.indexOf(Math.max(...one)));
	expect(strongest).toEqual([0, 2, 1]);
});

test("what is selected has a bright line round it, what is pointed at a thin one, and inside its colour stays", async ({
	page,
}) => {
	const of = async (marks: number) => {
		const { colours } = await drawn(page, {
			squares: [{ owner: 0, at: [0, 0, 0], half: 4, colour: RED, marks }],
			// The square goes from 60 to 140.
			points: [
				[100, 100],
				[58, 100],
				[59, 100],
				[50, 100],
			],
		});
		return colours;
	};
	const [plain, over, selected, also] = [
		await of(0),
		await of(HOVERED),
		await of(SELECTED),
		await of(ALSO),
	];
	expect(plain[1]).toEqual(GROUND);
	expect(light(selected[1])).toBeGreaterThan(light(WORDS) - 90);
	expect(light(over[2])).toBeGreaterThan(light(plain[2]) + 200);
	expect(light(over[1])).toBeLessThan(light(selected[1]) - 200);
	for (const all of [plain, over, selected]) expect(all[3]).toEqual(GROUND);
	expect(selected[0]).toEqual(plain[0]);
	// Its colour is a value: a pointer that rests on it makes no other value of it.
	expect(over[0]).toEqual(plain[0]);
	// In another copy than the one that the person is on there is a gap too, but the line has less light; what is pointed at has no gap.
	expect(also[2]).toEqual(GROUND);
	expect(light(also[1])).toBeLessThan(light(selected[1]) - 120);
	expect(light(also[1])).toBeGreaterThan(light(GROUND) + 200);
	expect(over[1]).toEqual(GROUND);
	expect(also[0]).toEqual(plain[0]);
	expect(also[3]).toEqual(GROUND);
});

test("what crosses in front leaves a gap in what is far behind it, and what is not the record fades sooner", async ({
	page,
}) => {
	const { colours } = await drawn(page, {
		squares: [
			{ owner: 0, at: [0, 0, -4], half: 7, colour: RED },
			// On the left one that lies 9 before it, on the right one that is 3 away.
			{ owner: 1, at: [-3, 0, 5], half: 1, colour: BLUE },
			{ owner: 2, at: [3, 0, -1], half: 1, colour: BLUE },
		],
		points: Array.from({ length: 100 }, (_, i) => [50 + i, 100] as const),
	});
	const isGround = (at: readonly number[]) => light(at) < light(GROUND) + 12;
	const isRed = ([r, g, b]: readonly number[]) => r > 90 && g < 80 && b < 80;
	const gapsIn = (part: readonly (readonly number[])[]) =>
		part.filter(isGround).length;
	// A gap on either side of the one, and where they may touch each other there is none.
	expect(gapsIn(colours.slice(0, 50))).toBeGreaterThanOrEqual(2);
	expect(gapsIn(colours.slice(0, 50))).toBeLessThan(8);
	expect(gapsIn(colours.slice(50))).toBe(0);
	for (const at of [0, 50, 99]) expect(isRed(colours[at])).toBe(true);
	const far = async (marks: number) =>
		light(
			(
				await drawn(page, {
					squares: [{ owner: 0, at: [0, 0, -12], half: 6, colour: RED, marks }],
					points: [[100, 100]],
				})
			).colours[0],
		);
	const [record, other] = [await far(0), await far(OTHER)];
	expect(record - other).toBeGreaterThan(40);
	expect(other).toBeGreaterThan(light(GROUND) + 20);
});

test("what is not measured is dotted, and has no colour of the scale", async ({
	page,
}) => {
	const points = Array.from({ length: 20 }, (_, i) => [90 + i, 102] as const);
	const of = async (marks: number) =>
		(
			await drawn(page, {
				squares: [{ owner: 0, at: [0, 0, 0], half: 4, colour: RED, marks }],
				points,
			})
		).colours;
	const plain = await of(0);
	expect(new Set(plain.map(String)).size).toBe(1);
	const dotted = (await of(UNMEASURED)).map(light);
	expect(Math.max(...dotted) - Math.min(...dotted)).toBeGreaterThan(60);
	for (const [red, green] of await of(UNMEASURED))
		expect(red).toBeLessThanOrEqual(green);
});

test("depth is seen: what is far fades, an edge stands before what is behind it, and shades it", async ({
	page,
}) => {
	const { colours } = await drawn(page, {
		squares: [
			{ owner: 0, at: [-6, 0, -18], half: 3, colour: RED },
			{ owner: 1, at: [6, 0, 18], half: 2, colour: RED },
		],
		points: [
			[50, 100],
			[165, 100],
		],
	});
	expect(light(colours[1])).toBeGreaterThan(light(colours[0]) + 20);
	const behind = { owner: 0, at: [0, 0, 0], half: 9, colour: RED } as Square;
	const before = { owner: 1, at: [0, 0, 5], half: 3, colour: BLUE } as Square;
	const { colours: both } = await drawn(page, {
		squares: [behind, before],
		// The nearer one ends at 131.
		points: [
			[130, 100],
			[120, 100],
			[137, 100],
			[180, 100],
		],
	});
	const [edge, inside, beside, away] = both;
	expect(edge[1]).toBeGreaterThan(inside[1] + 60);
	expect(light(beside)).toBeLessThan(light(away) - 10);
	expect(beside[0]).toBeGreaterThan(beside[2]);
});

test("where words may stand is told by what the model covers there", async ({
	page,
}) => {
	const { covered } = await drawn(page, {
		squares: [{ owner: 0, at: [0, 5, 0], half: 4 }],
		boxes: [
			{ x: 80, y: 30, width: 40, height: 40 },
			{ x: 80, y: 130, width: 40, height: 40 },
			{ x: 40, y: 30, width: 40, height: 40 },
		],
	});
	expect(covered[0]).toBeGreaterThan(0.95);
	expect(covered[1]).toBe(0);
	expect(covered[2]).toBeGreaterThan(0.3);
	expect(covered[2]).toBeLessThan(0.7);
});

test("it is drawn finer than the screen is, but never larger than the memory allows", async ({
	page,
}) => {
	const squares: Square[] = [{ owner: 0, at: [0, 0, 0], half: 4 }];
	const one = await drawn(page, { squares });
	expect([one.wide, one.high]).toEqual([400, 400]);
	const two = await drawn(page, { squares, ratio: 2 });
	expect([two.wide, two.high]).toEqual([800, 800]);
	const three = await drawn(page, { squares, ratio: 3 });
	expect([three.wide, three.high]).toEqual([800, 800]);
	const size = { width: 3000, height: 2000 };
	const large = await drawn(page, { squares, size });
	expect(large.wide * large.high).toBeLessThan(7.1e6);
	expect(large.wide * large.high).toBeGreaterThan(6.5e6);
});

test("a residue has the colour of its base, and its marks", () => {
	const tones = {
		ground: GROUND,
		words: WORDS,
		edge: EDGE,
		plain: [128, 128, 128],
	} as unknown as Tones;
	// The second position is there twice, the first one is missing, and one residue is no base of the record.
	const positions = [2, 3, undefined, 2, 4];
	const values = [RED, BLUE, undefined, RED];
	const rows = (colours: Uint8Array) =>
		positions.map((_, i) => [...colours.slice(4 * i, 4 * i + 4)]);
	expect(
		rows(
			coloursOf(positions, tones, {
				values,
				selected: [[2, 3]],
				hovered: new Set([1, 4]),
			}),
		),
	).toEqual([
		[...BLUE, SELECTED],
		[...tones.plain, UNMEASURED | SELECTED | HOVERED],
		// Beside values the red of an oxygen would be taken for one.
		[...tones.edge, OTHER],
		[...BLUE, SELECTED],
		[...RED, HOVERED],
	]);
	// What is selected in another copy than the one that the person is on has a mark of its own there.
	const marks = rows(
		coloursOf(positions, tones, {
			selected: [[2, 2]],
			isAlso: (residue) => residue === 3,
		}),
	).map((row) => row[3]);
	expect(marks).toEqual([
		ATOMS | SELECTED,
		ATOMS,
		OTHER | ATOMS,
		ATOMS | ALSO,
		ATOMS,
	]);
	// Where the person wants no colour the atoms have none, also those that are not the record's; but what is measured keeps its elements.
	const plain = rows(
		coloursOf(positions, tones, {
			withElements: false,
			selected: [],
			close: new Set([1]),
		}),
	).map((row) => row[3]);
	expect(plain).toEqual([0, ATOMS, OTHER, 0, 0]);
	// Without a track nothing is missing, and what is not the record stands back.
	expect(rows(coloursOf(positions, tones, { selected: [] }))).toEqual([
		[...tones.plain, ATOMS],
		[...tones.plain, ATOMS],
		[...tones.edge, OTHER | ATOMS],
		[...tones.plain, ATOMS],
		[...tones.plain, ATOMS],
	]);
});

test("a drawing that nobody looks at holds nothing, and serves the next view", async ({
	page,
}) => {
	const { held, again, whenLost } = await drawn(page, {
		squares: [
			{ owner: 0, at: [0, 0, 0], half: 4, colour: RED },
			{ owner: 1, at: [2, 2, 3], half: 3, colour: BLUE },
		],
	});
	expect(held).toBe(1);
	expect(again).toBe("the same");
	expect(whenLost).toBe(false);
});

test("an atom has the colour of its element where its residue has no value", async ({
	page,
}) => {
	// Of the elements in the test the first is blue and the second one red.
	const { colours } = await drawn(page, {
		squares: [
			{ owner: 0, at: [-5, 0, 0], half: 2, marks: ATOMS, tint: 1 },
			{ owner: 1, at: [0, 0, 0], half: 2, marks: ATOMS, tint: 2 },
			{ owner: 2, at: [5, 0, 0], half: 2, marks: ATOMS },
			{ owner: 3, at: [0, 6, 0], half: 2, colour: RED, tint: 1 },
		],
		points: [
			[50, 100],
			[100, 100],
			[150, 100],
			[100, 40],
		],
	});
	expect(colours[0][2]).toBeGreaterThan(colours[0][0] + 80);
	expect(colours[1][0]).toBeGreaterThan(colours[1][2] + 80);
	expect(Math.abs(colours[2][0] - colours[2][2])).toBeLessThan(4);
	// A value is not covered by what the atom is.
	expect(colours[3][0]).toBeGreaterThan(colours[3][2] + 80);
});

test("what is far behind goes into the ground, a value less than the rest, and what is selected not at all", async ({
	page,
}) => {
	const at = (z: number): Square[] => [
		{ owner: 0, at: [-5, 0, z], half: 2, marks: ATOMS },
		{ owner: 1, at: [0, 0, z], half: 2 },
		{ owner: 2, at: [5, 0, z], half: 2, marks: ATOMS | SELECTED },
	];
	const points = [
		[60, 100],
		[100, 100],
		[140, 100],
	] as const;
	const radius = 100;
	const near = await drawn(page, { squares: at(0), points, radius });
	const far = await drawn(page, { squares: at(-28), points, radius });
	const left = far.colours.map(
		(one, i) =>
			(light(one) - light(GROUND)) / (light(near.colours[i]) - light(GROUND)),
	);
	expect(left[0]).toBeLessThan(0.4);
	expect(left[1]).toBeGreaterThan(0.55);
	expect(left[1]).toBeLessThan(0.75);
	expect(left[2]).toBeGreaterThan(0.9);
	// Where all that is in the pane is as far away, it is what the person looks at.
	const front = await drawn(page, {
		squares: at(-28),
		points,
		radius,
		front: -28,
	});
	for (const [i, one] of front.colours.entries())
		expect(
			(light(one) - light(GROUND)) / (light(near.colours[i]) - light(GROUND)),
		).toBeGreaterThan(0.9);
	// And all of a model in view is not faded: only close up is anything behind.
	const all = await drawn(page, { squares: at(-12), points, radius: 14 });
	expect(light(all.colours[0])).toBe(light(all.colours[1]));
});
