// The 3D model of a record without a page: where it is looked at from, what it is built of, and where its words stand
// (docs/design/workspace-interaction.md, section 13).
import { expect, test } from "@playwright/test";
import {
	between,
	type Camera,
	firstTurn,
	fitted,
	frontOf,
	heldTo,
	inSight,
	onPane,
	radiusOf,
	seenFrom,
	shifted,
	type Turn,
	turned,
	turnTo,
	zoomed,
} from "../src/viewers/model/camera";
import { complexOf, made } from "../src/viewers/model/dev/made";
import { boxOnLine, placedLabels } from "../src/viewers/model/labels";
import {
	dot,
	length,
	less,
	type Model,
	mean,
	type Residue,
	residuesOf,
	type Vec,
} from "../src/viewers/model/model";
import {
	middleOf,
	ribbon,
	type Shape,
	stacksOf,
	sticks,
	TINTED,
	traceOf,
} from "../src/viewers/model/shape";
import { RECORDS } from "../src/viewers/structure/dev/records";
import { elementsOf } from "../src/viewers/structure/elements";

const RNA = RECORDS["RNA-001"];
const size = { width: 640, height: 480 };
const pointsOf = (model: Model) =>
	residuesOf(model).flatMap(({ atoms }) =>
		atoms.map(({ x, y, z }): Vec => [x, y, z]),
	);
const model = made("R", RNA);
const points = pointsOf(model);
const centre = mean(points);
const radius = radiusOf(points, centre);
const fit = fitted(points, firstTurn(points), size, radius);

const isTurn = (turn: Turn) => {
	for (const [i, a] of turn.entries())
		for (const [j, b] of turn.entries())
			expect(dot(a, b)).toBeCloseTo(i === j ? 1 : 0, 9);
	// Right-handed: the mirror image of a molecule is another molecule.
	const [[a, b, c], [d, e, f], [g, h, i]] = turn;
	expect(
		a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g),
	).toBeCloseTo(1, 9);
};

test.describe("where it is looked at from", () => {
	test("at first all of it is in the pane, and as large as there is room for", () => {
		isTurn(fit.turn);
		for (const pane of [
			size,
			{ width: 320, height: 700 },
			{ width: 900, height: 180 },
		]) {
			const camera = fitted(points, fit.turn, pane, radius);
			const places = points.map((one) => onPane(camera, pane, radius, one));
			const xs = places.map(({ x }) => x);
			const ys = places.map(({ y }) => y);
			expect(Math.min(...xs)).toBeGreaterThan(0);
			expect(Math.max(...xs)).toBeLessThan(pane.width);
			expect(Math.min(...ys)).toBeGreaterThan(0);
			expect(Math.max(...ys)).toBeLessThan(pane.height);
			const share = Math.max(
				(Math.max(...xs) - Math.min(...xs)) / pane.width,
				(Math.max(...ys) - Math.min(...ys)) / pane.height,
			);
			expect(share).toBeGreaterThan(0.55);
		}
	});

	test("its longest side lies across the pane", () => {
		const wide = (turn: Turn, k: 0 | 1 | 2) => {
			const along = points.map(
				(one) => seenFrom({ turn, at: centre, scale: 1 }, one)[k],
			);
			return along.reduce((sum, one) => sum + one * one, 0);
		};
		expect(wide(fit.turn, 0)).toBeGreaterThan(wide(fit.turn, 1));
		expect(wide(fit.turn, 1)).toBeGreaterThan(wide(fit.turn, 2));
	});

	test("a short helix is seen from the side, and not along its axis", () => {
		const helix = (length: number) => {
			const half = Math.floor(length / 2);
			const strand = "GCAUG".repeat(10).slice(0, half);
			const other = [...strand]
				.reverse()
				.map((base) => ({ G: "C", C: "G", A: "U", U: "A" })[base])
				.join("");
			return made("H", {
				sequence: `${strand}GAAA${other}`,
				pairs: [...strand].map((_, i): [number, number] => [
					i + 1,
					2 * half + 4 - i,
				]),
			});
		};
		for (const long of [6, 10, 16, 40]) {
			const one = helix(long);
			const residues = residuesOf(one);
			const stacks = stacksOf(residues);
			expect(stacks).toHaveLength(residues.length);
			const turn = firstTurn(pointsOf(one), stacks);
			isTurn(turn);
			// How far the bases of the stem are stacked along the line of sight.
			const stem = stacks.slice(0, long / 2);
			const along = stem.reduce((sum, v) => sum + dot(v, turn[2]) ** 2, 0);
			expect(along / stem.length).toBeLessThan(0.25);
			// And the same side is up, however it lies in the file: turned over it would be another picture of the same model.
			for (const [a, b, c] of [
				[1, 1, 1],
				[-1, -1, 1],
				[-1, 1, -1],
				[1, -1, -1],
			]) {
				const lies = ([x, y, z]: Vec): Vec => [a * x, b * y, c * z];
				const [, up] = firstTurn(pointsOf(one).map(lies), stacks.map(lies));
				expect(dot(up, [0.6, 0.5, 0.62])).toBeGreaterThanOrEqual(0);
			}
		}
		// Without bases it goes by the places alone.
		expect(firstTurn(points, [])).toEqual(firstTurn(points));
	});

	test("a drag to the right brings the left side to the front, and one down the top", () => {
		const camera: Camera = {
			turn: [
				[1, 0, 0],
				[0, 1, 0],
				[0, 0, 1],
			],
			at: [0, 0, 0],
			scale: 1,
		};
		// The axes that a drag to the right and one down turn about.
		const right = turned(camera, [0, 1, 0], 0.3);
		const front = seenFrom(right, [0, 0, 1]);
		expect(front[0]).toBeGreaterThan(0.2);
		expect(front[1]).toBeCloseTo(0);
		const down = seenFrom(turned(camera, [1, 0, 0], 0.3), [0, 0, 1]);
		expect(down[1]).toBeLessThan(-0.2);
		expect(down[0]).toBeCloseTo(0);
	});

	test("after many small turns it is still a turn", () => {
		let camera = fit;
		for (let i = 0; i < 5000; i++)
			camera = turned(camera, [Math.sin(i), 1, Math.cos(i)], 0.07);
		isTurn(camera.turn);
		expect(camera.at).toEqual(fit.at);
		expect(camera.scale).toBe(fit.scale);
	});

	test("the way from one turn to another leads there, also half round", () => {
		for (const [axis, angle] of [
			[[0, 1, 0], 0.4],
			[[1, 2, -1], 2.9],
			[[1, 0, 0], Math.PI],
			[[0, 0, 1], Math.PI],
			[[0.3, 0.5, -0.8], Math.PI],
			[[0, 1, 0], 0],
		] as const) {
			const to = turned(fit, axis, angle);
			const way = between(fit.turn, to.turn);
			expect(way.angle).toBeCloseTo(angle, 5);
			const there = turned(fit, way.axis, way.angle);
			for (const k of [0, 1, 2] as const)
				expect(length(less(there.turn[k], to.turn[k]))).toBeLessThan(1e-5);
		}
	});

	test("what is asked for is turned to by the shortest way that shows it", () => {
		const front: Camera = {
			turn: [
				[1, 0, 0],
				[0, 1, 0],
				[0, 0, 1],
			],
			at: [0, 0, 0],
			scale: 4,
		};
		const asked = [[0, 0, 0]] as const;
		const angleTo = (...others: readonly (readonly Vec[])[]) => {
			const turn = turnTo(front, [asked, ...others], [0]);
			isTurn(turn);
			return (between(front.turn, turn).angle * 180) / Math.PI;
		};
		// Nothing is before it, or only behind or beside it: the model stays as it is.
		expect(angleTo()).toBe(0);
		expect(angleTo([[0, 0, -10]], [[5, 0, 10]])).toBe(0);
		// One is, and an eighth of a turn is enough.
		expect(angleTo([[0, 0, 10]])).toBeCloseTo(45, 5);
		// A wall is: it has to be looked at from the side, or from behind where that is closed as well.
		const wall = [-12, -9, -6, -3, 0, 3, 6, 9, 12].flatMap((x) =>
			[-12, -9, -6, -3, 0, 3, 6, 9, 12].map((y): Vec[] => [[x, y, 5]]),
		);
		expect(angleTo(...wall)).toBeCloseTo(90, 5);
		const box = wall.flatMap(([[x, y]]): Vec[][] => [
			[[5, x, y]],
			[[-5, x, y]],
			[[x, 5, y]],
			[[x, -5, y]],
		]);
		const behind = angleTo(...wall, ...box.filter(([[, , z]]) => z > -4));
		expect(behind).toBeGreaterThan(130);
		// Of many it is enough that most are seen, and a residue does not hide itself.
		const places = Array.from({ length: 100 }, (_, i): Vec[] => [
			[i * 10, 0, 0],
			[i * 10, 0, 6],
		]);
		const all = places.map((_, i) => i);
		expect(turnTo(front, [...places, [[0, 0, 12]]], all)).toBe(front.turn);
		expect(turnTo(front, places, [])).toBe(front.turn);
	});

	test("zooming keeps what is under the pointer, within its limits, and the model stays in the pane", () => {
		const at = { x: 500, y: 90 };
		const under = (camera: Camera) => {
			const from = shifted(
				{ ...camera, at: camera.at },
				-(at.x - size.width / 2),
				-(at.y - size.height / 2),
			);
			return from.at;
		};
		const nearer = zoomed(fit, size, 1.7, 0.1, at);
		expect(nearer.scale).toBeCloseTo(fit.scale * 1.7);
		expect(length(less(under(nearer), under(fit)))).toBeLessThan(1e-6);
		expect(zoomed(fit, size, 1000, 0.1).scale).toBe(60);
		expect(zoomed(fit, size, 0.0001, 0.7).scale).toBe(0.7);
		const away = heldTo(shifted(fit, 5000, 200), centre, radius);
		expect(length(less(away.at, centre))).toBeCloseTo(radius);
		expect(heldTo(fit, centre, radius)).toEqual(fit);
		// Close up on empty ground the nearest of all comes to the edge of the pane, and no further.
		const close = zoomed(fit, size, 40, 0.1, { x: 5, y: 5 });
		const edge = () => 48;
		const seen = (camera: Camera) =>
			points.map((one) => onPane(camera, size, radius, one));
		const isIn = ({ x, y }: { x: number; y: number }, free: number) =>
			x >= free &&
			y >= free &&
			x <= size.width - free &&
			y <= size.height - free;
		expect(seen(close).some((one) => isIn(one, 0))).toBe(false);
		const back = inSight(close, size, radius, points, edge);
		expect(seen(back).some((one) => isIn(one, 47))).toBe(true);
		expect(seen(back).some((one) => isIn(one, 50))).toBe(false);
		expect(back.scale).toBe(close.scale);
		expect(inSight(back, size, radius, points, edge)).toBe(back);
		expect(inSight(fit, size, radius, points, edge)).toBe(fit);
		expect(inSight(close, size, radius, [], edge)).toBe(close);
		// Also one that is much nearer to the eye, or farther, than the middle: it moves by more, or by less.
		for (const near of [0.8, -0.8]) {
			const [x, y, z] = close.turn[2].map((k) => k * near * radius);
			const one: Vec = [centre[0] + x, centre[1] + y, centre[2] + z];
			const there = inSight(close, size, radius, [one], edge);
			const { x: right, y: down } = onPane(there, size, radius, one);
			expect(right).toBeCloseTo(size.width - 48, 0);
			expect(down).toBeCloseTo(size.height - 48, 0);
		}
	});

	test("a model of very many atoms has room, too", () => {
		const many = Array.from(
			{ length: 200_000 },
			(_, i): Vec => [i % 100, Math.floor(i / 100) % 50, Math.floor(i / 5000)],
		);
		const far = radiusOf(many, mean(many));
		expect(fitted(many, firstTurn(many), size, far).scale).toBeGreaterThan(1);
	});

	test("what is nearer is larger", () => {
		const front = onPane(fit, size, radius, [
			fit.at[0] + 20 * fit.turn[2][0],
			fit.at[1] + 20 * fit.turn[2][1],
			fit.at[2] + 20 * fit.turn[2][2],
		]);
		expect(front.near).toBeCloseTo(20);
		expect(front.scale).toBeGreaterThan(fit.scale);
		expect(front.x).toBeCloseTo(size.width / 2);
	});
});

test.describe("what it is built of", () => {
	const ownersOf = ({ owners }: Shape) => new Set(owners);
	const boundsOf = ({ places, owners }: Shape, owner: number) => {
		const own: Vec[] = [];
		owners.forEach((one, i) => {
			if (one === owner)
				own.push([places[3 * i], places[3 * i + 1], places[3 * i + 2]]);
		});
		return own;
	};
	const isWhole = ({ places, normals, owners, corners }: Shape) => {
		expect(places.length).toBe(3 * owners.length);
		expect(normals.length).toBe(3 * owners.length);
		expect(corners.length % 3).toBe(0);
		expect(corners.every((one) => one < owners.length)).toBe(true);
		expect(places.every(Number.isFinite)).toBe(true);
		let wrong = 0;
		for (let i = 0; i < normals.length; i += 3) {
			const long = Math.hypot(normals[i], normals[i + 1], normals[i + 2]);
			if (Math.abs(long - 1) > 1e-3) wrong++;
		}
		expect(wrong).toBe(0);
		// Each face is seen from outside: the side that its corners go round is the one that its normals are on.
		let inward = 0;
		const at = (list: Float32Array, i: number): Vec => [
			list[3 * i],
			list[3 * i + 1],
			list[3 * i + 2],
		];
		for (let i = 0; i < corners.length; i += 3) {
			const own = [...corners.slice(i, i + 3)];
			const [a, b, c] = own.map((one) => at(places, one));
			const [ab, ac] = [b, c].map((one) => one.map((k, j) => k - a[j]));
			const out = [
				ab[1] * ac[2] - ab[2] * ac[1],
				ab[2] * ac[0] - ab[0] * ac[2],
				ab[0] * ac[1] - ab[1] * ac[0],
			];
			const up = own.map((one) => at(normals, one));
			const dot = out.reduce(
				(sum, k, j) => sum + k * (up[0][j] + up[1][j] + up[2][j]),
				0,
			);
			if (Math.hypot(...out) > 1e-6 && dot <= 0) inward++;
		}
		expect(inward).toBe(0);
	};

	for (const [name, record] of Object.entries(RECORDS).filter(
		([, { sequence }]) => sequence.length > 0 && sequence.length < 1000,
	))
		test(`${name}: every residue is in both forms, near its own atoms`, () => {
			const { model } = complexOf({ ...record, name });
			const residues = residuesOf(model);
			for (const shape of [ribbon(model, []), sticks(model)]) {
				isWhole(shape);
				const own = ownersOf(shape);
				expect(residues.flatMap((_, i) => (own.has(i) ? [] : [i]))).toEqual([]);
				expect(own.size).toBe(residues.length);
			}
			const shape = ribbon(model, []);
			for (const index of [
				0,
				Math.floor(residues.length / 2),
				residues.length - 1,
			]) {
				const atoms = residues[index].atoms.map(
					({ x, y, z }): Vec => [x, y, z],
				);
				for (const place of boundsOf(shape, index))
					expect(
						Math.min(...atoms.map((one) => length(less(one, place)))),
					).toBeLessThan(6);
			}
		});

	const strand = (count: number, gap = 0): Model => ({
		name: "S",
		chains: [
			{
				id: "A",
				residues: Array.from({ length: count }, (_, i): Residue => {
					const x = i * 6 + (i >= count / 2 ? gap : 0);
					return {
						number: `${i + 1}`,
						name: "A",
						letter: "A",
						kind: "nucleotide",
						atoms: [
							{ name: "P", element: "P", x, y: 0, z: 0 },
							{ name: "O3'", element: "O", x: x + 4.4, y: 0, z: 0 },
						],
					};
				}),
			},
		],
	});
	/** Whether something of the shape stands at this place along x. */
	const isAt = ({ places }: Shape, from: number, to: number) => {
		for (let i = 0; i < places.length; i += 3)
			if (places[i] > from && places[i] < to) return true;
		return false;
	};

	test("an amino acid has the tube round its CA, the last one of a chain too", () => {
		const { model } = complexOf({ ...RNA, name: "R" });
		const only = (index: number): Model => ({
			name: "S",
			chains: [model.chains[index]],
		});
		const reachOf = (shape: Shape, owner: number, from: Vec) =>
			Math.max(...boundsOf(shape, owner).map((one) => length(less(one, from))));
		const { residues } = model.chains[2];
		const protein = ribbon(only(2), []);
		for (const i of [0, 4, residues.length - 1]) {
			const middle = traceOf(residues[i]);
			// Half of the 3.8 Å to the next one, and the tube round it.
			expect(reachOf(protein, i, middle as Vec), `${i}`).toBeLessThan(3);
			expect(reachOf(protein, i, middle as Vec), `${i}`).toBeGreaterThan(1);
		}
	});

	test("the tube is broken where something is missing, and nowhere else", () => {
		expect(isAt(ribbon(strand(6), []), 13, 17)).toBe(true);
		const broken = ribbon(strand(6, 20), []);
		// The third residue ends at 16.4 and the fourth begins at 38.
		expect(isAt(broken, 18.5, 36)).toBe(false);
		expect(isAt(broken, 12, 16)).toBe(true);
		expect(isAt(broken, 38, 42)).toBe(true);
		// Two phosphorus atoms are up to 7.5 Å apart, and a little more in a poor model.
		expect(isAt(ribbon(strand(6, 2), []), 17.6, 18.8)).toBe(true);
		expect(isAt(ribbon(strand(6, 4), []), 17.6, 20.8)).toBe(false);
	});

	test("where the file lacks a residue the tube is broken however near the two ends are", () => {
		const broken = ribbon(strand(6, 2), [{ to: 3 }]);
		expect(isAt(broken, 17.6, 18.8)).toBe(false);
		expect(isAt(broken, 12, 16)).toBe(true);
		expect(isAt(broken, 20, 24)).toBe(true);
	});

	test("as sticks one residue is joined to the next", () => {
		const cornersOf = (gap: number) => sticks(strand(2, gap)).corners.length;
		// From the O3' at 4.4 to the phosphorus at 6, or at 8 where something is missing.
		expect(cornersOf(0)).toBeGreaterThan(cornersOf(2));
		expect(cornersOf(2)).toBe(cornersOf(20));
	});

	test("a purine has a larger plate, also one with a carbon in place of its N7", () => {
		const [purine] = model.chains[0].residues;
		const pyrimidine = model.chains[0].residues.find(({ letter }) =>
			"CU".includes(letter),
		) as Residue;
		const sizeOf = (residue: Residue) =>
			ribbon({ name: "S", chains: [{ id: "A", residues: [residue] }] }, [])
				.corners.length;
		expect(sizeOf(purine)).toBeGreaterThan(sizeOf(pyrimidine));
		const deaza = {
			...purine,
			atoms: purine.atoms.map((atom) =>
				atom.name === "N7" ? { ...atom, name: "C7", element: "C" } : atom,
			),
		};
		expect(sizeOf(deaza)).toBe(sizeOf(purine));
		expect(length(less(middleOf(deaza), middleOf(purine)))).toBeLessThan(1e-9);
		// Of a base that is there in part no plate is drawn.
		const cut = {
			...purine,
			atoms: purine.atoms.filter(({ name }) => name !== "C2"),
		};
		expect(sizeOf(cut)).toBeLessThan(sizeOf(pyrimidine));
	});

	test("an ion is larger than an atom of a molecule, also one that can be either", () => {
		const reachOf = (elements: readonly string[]) => {
			const { places } = sticks({
				name: "S",
				chains: [
					{
						id: "L",
						residues: [
							{
								number: "1",
								name: "X",
								letter: "N",
								kind: "other",
								atoms: elements.map((element, i) => ({
									name: element,
									element,
									x: 1.8 * i,
									y: 0,
									z: 0,
								})),
							},
						],
					},
				],
			});
			return -Math.min(...places.filter((_, i) => i % 3 === 0));
		};
		const atom = reachOf(["C", "CL"]);
		for (const ion of ["MG", "CL", "BR", "I"])
			expect(reachOf([ion]), ion).toBeGreaterThan(1.5 * atom);
		for (const joined of ["CL", "BR", "I"])
			expect(reachOf([joined, "C"]), joined).toBeCloseTo(atom);
		expect(reachOf(["O"])).toBeCloseTo(atom);
	});

	test("a chain of one residue, an ion and a residue without its phosphorus are seen too", () => {
		const alone: Model = {
			name: "S",
			chains: [
				{
					id: "",
					residues: [
						{
							number: "1",
							name: "G",
							letter: "G",
							kind: "nucleotide",
							atoms: [{ name: "C4'", element: "C", x: 1, y: 2, z: 3 }],
						},
						{
							number: "2",
							name: "MG",
							letter: "N",
							kind: "other",
							atoms: [{ name: "MG", element: "MG", x: 40, y: 0, z: 0 }],
						},
						{
							number: "3",
							name: "HOH",
							letter: "N",
							kind: "nucleotide",
							atoms: [{ name: "X", element: "O", x: -40, y: 0, z: 0 }],
						},
					],
				},
			],
		};
		for (const shape of [ribbon(alone, []), sticks(alone)]) {
			isWhole(shape);
			expect([...ownersOf(shape)].sort()).toEqual([0, 1, 2]);
		}
		expect(traceOf(alone.chains[0].residues[0])).toEqual([1, 2, 3]);
		expect(middleOf(alone.chains[0].residues[1])).toEqual([40, 0, 0]);
	});

	test("atoms are joined where they are near enough, hydrogens are left out", () => {
		const two = (away: number, element = "C"): Model => ({
			name: "S",
			chains: [
				{
					id: "A",
					residues: [
						{
							number: "1",
							name: "LIG",
							letter: "N",
							kind: "other",
							atoms: [
								{ name: "A", element: "C", x: 0, y: 0, z: 0 },
								{ name: "B", element, x: away, y: 0, z: 0 },
							],
						},
					],
				},
			],
		});
		const triangles = (model: Model) => sticks(model).corners.length / 3;
		const alone = triangles(two(1.1, "H"));
		// As a crystal in heavy water has it.
		expect(triangles(two(1.1, "D"))).toBe(alone);
		expect(triangles(two(3))).toBe(2 * alone);
		expect(triangles(two(1.5))).toBeGreaterThan(2 * alone);
		expect(isAt(sticks(two(1.1, "H")), 0.6, 2)).toBe(false);
		// Each half of a bond has the colour of its atom.
		const { places, tints } = sticks(two(1.4, "O"));
		const between = (from: number, to: number) =>
			new Set(
				[...tints].filter((_, i) => {
					const [x, y, z] = places.slice(3 * i, 3 * i + 3);
					// Of the stick alone: the balls are thicker.
					return x > from && x < to && Math.hypot(y, z) < 0.3;
				}),
			);
		const tintOf = (name: string) =>
			TINTED.findIndex((all) => (all as readonly string[]).includes(name)) + 1;
		expect(between(0.6, 0.8)).toEqual(new Set([0, tintOf("O")]));
		expect(between(1.35, 1.45)).toContain(tintOf("O"));
		expect(between(-0.05, 0.05)).toContain(0);
	});

	test("the middle of a nucleotide is that of its base", () => {
		const [residue] = model.chains[0].residues;
		const names = ["N9", "C8", "N7", "C5", "C6", "N1", "C2", "N3", "C4"];
		const ring = residue.atoms.filter(({ name }) => names.includes(name));
		expect(residue.letter).toMatch(/[AG]/);
		expect(
			length(
				less(
					middleOf(residue),
					mean(ring.map(({ x, y, z }): Vec => [x, y, z])),
				),
			),
		).toBeLessThan(1e-9);
	});
});

test.describe("the made-up model", () => {
	const at = (residue: Residue, name: string): Vec => {
		const atom = residue.atoms.find((one) => one.name === name);
		if (!atom) throw new Error(`no ${name}`);
		return [atom.x, atom.y, atom.z];
	};

	test("its helices are right-handed, its pairs as wide as they are in RNA, and its chain whole", () => {
		const { residues } = model.chains[0];
		expect(residues.map(({ letter }) => letter).join("")).toBe(RNA.sequence);
		for (const element of elementsOf(RNA).list) {
			if (element.kind !== "stem") continue;
			const middles = element.pairs.map(([i, j]) => {
				const ends = [
					at(residues[i - 1], "C1'"),
					at(residues[j - 1], "C1'"),
				] as const;
				expect(length(less(...ends))).toBeGreaterThan(9.5);
				expect(length(less(...ends))).toBeLessThan(11.5);
				return ends;
			});
			// Along the helix the way from strand to strand turns to the right.
			for (let k = 1; k < middles.length; k++) {
				const [a, b] = [middles[k - 1], middles[k]];
				const [x, y] = [less(a[1], a[0]), less(b[1], b[0])];
				const along = less(mean([...b]), mean([...a]));
				const twist = dot(
					[
						x[1] * y[2] - x[2] * y[1],
						x[2] * y[0] - x[0] * y[2],
						x[0] * y[1] - x[1] * y[0],
					],
					along,
				);
				expect(twist, `${element.name}, pair ${k}`).toBeGreaterThan(0);
			}
		}
		for (let i = 1; i < residues.length; i++)
			expect(
				length(less(at(residues[i], "P"), at(residues[i - 1], "O3'"))),
				`${i} to ${i + 1}`,
			).toBeLessThan(5);
	});

	test("the one like a file from a crystal has what such files have", () => {
		const { model, positions } = complexOf(RNA);
		expect(positions).toHaveLength(residuesOf(model).length);
		const [a, b, protein, others] = model.chains;
		expect(a.residues).toHaveLength(69);
		expect(b.residues).toHaveLength(72);
		expect(positions.slice(14, 18)).toEqual([15, 16, 20, 21]);
		expect(positions[69]).toBe(1);
		expect(a.residues[7]).toMatchObject({
			number: "108",
			name: "PSU",
			isModified: true,
		});
		const foreign = protein.residues.length + others.residues.length;
		expect(positions.slice(-foreign).every((one) => one === undefined)).toBe(
			true,
		);
	});
});

test("labels stand beside what they name, in the pane, and not on each other", () => {
	const wanted = Array.from({ length: 24 }, (_, i) => ({
		key: `${i}`,
		text: `G${100 + i}`,
		at: { x: 30 + (i % 6) * 9, y: 40 + Math.floor(i / 6) * 9 },
		away: 14,
	}));
	const pane = { width: 200, height: 160 };
	const written = placedLabels(wanted, pane);
	expect(written.length).toBeGreaterThan(3);
	expect(written.length).toBeLessThan(wanted.length);
	// The first ones have the first choice.
	expect(written[0].key).toBe("0");
	for (const [i, one] of written.entries()) {
		const { at } = wanted[Number(one.key)];
		expect(Math.hypot(one.x - at.x, one.y - at.y)).toBeGreaterThan(14);
		expect(one.x).toBeGreaterThan(14);
		expect(one.x).toBeLessThan(pane.width - 14);
		expect(one.y).toBeGreaterThan(7);
		for (const other of written.slice(i + 1))
			expect(
				Math.abs(one.x - other.x) >= 28 || Math.abs(one.y - other.y) >= 15,
			).toBe(true);
	}
	expect(placedLabels(wanted, undefined)).toEqual([]);
	// It goes where the model is not, and says by a line what it leads to; it keeps that way while there is room.
	const alone = { key: "a", text: "G9", at: { x: 100, y: 80 }, away: 4 };
	const leads = { ...alone, from: { x: 80, y: 80 } };
	const [right] = placedLabels([leads], pane);
	expect(right).toMatchObject({ y: 80, way: { direction: 0, tick: 7 } });
	expect(right.x).toBeGreaterThan(110);
	// It begins on the thing itself, and not beside it, where something else can be.
	expect(right.line?.[0]).toEqual({ x: 100, y: 80 });
	const [left] = placedLabels([leads], pane, ({ x }) => (x > 80 ? 1 : 0));
	expect(left.x).toBeLessThan(90);
	expect(Math.abs(left.way?.direction ?? 0)).toBeGreaterThan(2);
	const [kept] = placedLabels([{ ...leads, way: left.way }], pane);
	expect([kept.x, kept.y]).toEqual([left.x, left.y]);
	// Close up it stands on what it names.
	expect(placedLabels([{ ...alone, away: 30 }], pane)).toEqual([
		{ ...alone, away: 30, x: 100, y: 80 },
	]);
	// Nothing is written over the words in a corner: there it goes the other way.
	const low = { ...alone, at: { x: 60, y: 140 } };
	const corner = { x: 0, y: 130, width: 100, height: 30 };
	const [there] = placedLabels([low], pane);
	expect(there.y).toBeGreaterThan(130);
	const [clear] = placedLabels([low], pane, undefined, [corner]);
	expect(clear.y).toBeLessThanOrEqual(130 - 7);
	// No word stands on the line of another one, which would seem to begin there: it goes another way.
	const below = {
		key: "b",
		text: "3′",
		at: { x: 104, y: 100 },
		from: { x: 104, y: 120 },
		away: 4,
	};
	const [up] = placedLabels([below], pane);
	expect(up.way?.direction).toBe(0);
	const [first, second] = placedLabels([leads, below], pane);
	expect(first).toEqual(right);
	expect(Math.abs(up.y - right.y)).toBeLessThan(7);
	expect(second.way?.direction).not.toBe(0);
	// What is out of sight has no label at the edge.
	const [out] = placedLabels([{ ...wanted[0], at: { x: -90, y: 50 } }], pane);
	expect(out).toBeUndefined();
});

test("the length of a line stands on it, beside a short one, and never on another", () => {
	const middleOfBox = (box?: ReturnType<typeof boxOnLine>) =>
		box && [box.x + box.width / 2, box.y + box.height / 2];
	const a = { x: 100, y: 100 };
	const long = [a, { x: 300, y: 100 }, "3.4 Å"] as const;
	const first = boxOnLine(...long, []);
	expect(middleOfBox(first)).toEqual([200, 100]);
	// Where another length stands it moves along the line.
	const second = boxOnLine(...long, first ? [first] : []);
	expect(second).toMatchObject({ y: first?.y });
	expect(Math.abs((second?.x ?? 0) - (first?.x ?? 0))).toBeGreaterThanOrEqual(
		first?.width ?? 0,
	);
	// So short that the length would hide it: it stands beside it, on the side that is free.
	const short = [a, { x: 130, y: 100 }, "3.4 Å"] as const;
	const [below, above] = [[], [{ x: 90, y: 101, width: 60, height: 20 }]].map(
		(taken) => boxOnLine(...short, taken),
	);
	expect(below?.y).toBeGreaterThan(100);
	expect((above?.y ?? 100) + (above?.height ?? 0)).toBeLessThan(100);
	expect(middleOfBox(below)?.[0]).toBe(115);
	// Down the pane there is room for it on a line where across it would not be.
	expect(middleOfBox(boxOnLine(a, { x: 100, y: 160 }, "3.4 Å", []))).toEqual([
		100, 130,
	]);
	// Seen from its end a line has no length, and with no room there is none.
	expect(boxOnLine(a, a, "3.4 Å", [])).toBeDefined();
	const all = [{ x: 0, y: 0, width: 400, height: 400 }];
	expect(boxOnLine(...long, all)).toBeUndefined();
	expect(boxOnLine(...short, all)).toBeUndefined();
});

test("what the person looks at is not behind, however the model was moved", () => {
	const from = (x: number): Camera => ({
		turn: [
			[1, 0, 0],
			[0, 1, 0],
			[0, 0, 1],
		],
		at: [x, 0, 0],
		scale: 10,
	});
	// Two parts, 200 Å from each other, of which the second one is 30 Å further back.
	const [near, far] = [0, -30].map((z, i) =>
		Array.from(
			{ length: 20 },
			(_, one): Vec => [i * 200 + one - 10, 0, z + (one % 3)],
		),
	);
	const frontAt = (x: number, about: readonly Vec[] = []) =>
		frontOf(from(x), size, 120, [...near, ...far], about);
	expect(frontAt(0)).toBe(0);
	// Moved to the second part: that is what is looked at now, and not something behind it.
	const front = frontAt(200);
	expect(front).toBeGreaterThan(-31);
	expect(front).toBeLessThan(-27);
	// What is selected does not stand back either, as long as it can be seen.
	const behind: Vec = [2, 0, -50];
	expect(frontAt(0, [behind])).toBeCloseTo(-50, 5);
	expect(frontAt(200, [behind])).toBe(front);
	// The nearest of several is what counts, and with nothing in the pane there is no front.
	expect(frontAt(0, [behind, [3, 0, -20]])).toBeCloseTo(-20, 5);
	expect(frontAt(900)).toBe(0);
});
