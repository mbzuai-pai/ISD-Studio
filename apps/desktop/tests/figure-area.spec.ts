// How a figure lies in its pane, and an area of it (`src/viewers/figure/view.ts`), without a page.
import { expect, test } from "@playwright/test";
import {
	between,
	changed,
	closerBy,
	cornerAcross,
	filled,
	fitted,
	held,
	holdAt,
	inFigure,
	inPane,
	middleOf,
	showing,
	stepped,
	zoomed,
} from "../src/viewers/figure/view";

const PANE = { width: 432, height: 332 };
const FIGURE = { width: 800, height: 600 };

test("all of it is in view, in the middle, and pixels are never blown up", () => {
	const fit = fitted(FIGURE, PANE, false);
	expect(fit).toEqual({ unit: 0.5, x: 400, y: 300 });
	expect(inPane({ x: 0, y: 0, ...FIGURE }, fit, PANE)).toEqual({
		x: 16,
		y: 16,
		width: 400,
		height: 300,
	});
	const small = { width: 40, height: 30 };
	expect(fitted(small, PANE, false).unit).toBe(1);
	// Lines have no size of their own.
	expect(fitted(small, PANE, true).unit).toBe(10);
	expect(fitted(FIGURE, { width: 1, height: 1 }, false).unit).toBeGreaterThan(
		0,
	);
});

test("an area is one of this figure where no more than a pixel of it is not", () => {
	const all = { x: 0, y: 0, ...FIGURE };
	expect(inFigure(all, FIGURE)).toBe(all);
	const more = { x: 100, y: 200, width: 701, height: 401 };
	expect(inFigure(more, FIGURE)).toEqual({ ...more, width: 700, height: 400 });
	expect(inFigure({ ...more, width: 702 }, FIGURE)).toBeUndefined();
	expect(inFigure({ ...more, height: 402 }, FIGURE)).toBeUndefined();
	// Nothing would be left of it.
	expect(
		inFigure({ x: 800, y: 0, width: 1, height: 9 }, FIGURE),
	).toBeUndefined();
	expect(
		inFigure({ x: 0, y: 600, width: 9, height: 1 }, FIGURE),
	).toBeUndefined();
});

test("an area goes on from the corner that is furthest from where one presses", () => {
	const area = { x: 100, y: 200, width: 40, height: 20 };
	expect(cornerAcross(area, { x: 10, y: 10 })).toEqual({ x: 140, y: 220 });
	expect(cornerAcross(area, { x: 500, y: 10 })).toEqual({ x: 100, y: 220 });
	expect(cornerAcross(area, { x: 119, y: 211 })).toEqual({ x: 140, y: 200 });
});

test("larger, and what is under the pointer stays there", () => {
	const fit = fitted(FIGURE, PANE, false);
	const at = { x: 116, y: 66 };
	const next = zoomed(fit, PANE, 4, fit.unit, at);
	expect(next.unit).toBe(2);
	expect(inPane({ x: 200, y: 100, width: 1, height: 1 }, next, PANE)).toEqual({
		...at,
		width: 2,
		height: 2,
	});
	// No smaller than all of it, and no larger than where one pixel can be told from the next.
	expect(zoomed(fit, PANE, 0.5, fit.unit).unit).toBe(fit.unit);
	expect(zoomed(fit, PANE, 1000, fit.unit).unit).toBe(32);
});

test("it leaves no empty room at a side while it reaches beyond the pane", () => {
	const away = held({ unit: 1, x: -500, y: 9000 }, FIGURE, PANE);
	expect(inPane({ x: 0, y: 0, ...FIGURE }, away, PANE)).toEqual({
		x: 16,
		y: 332 - 16 - 600,
		...FIGURE,
	});
	// Along a side where all of it has room it stays in the middle.
	expect(held({ unit: 0.5, x: 0, y: 0 }, FIGURE, PANE)).toEqual({
		unit: 0.5,
		x: 400,
		y: 300,
	});
});

test("an area has each pixel that it touches, and none beside the figure", () => {
	const area = { x: 10, y: 20, width: 31, height: 11 };
	expect(between({ x: 10.9, y: 30.1 }, { x: 40.2, y: 20 }, FIGURE)).toEqual(
		area,
	);
	expect(between({ x: 40.2, y: 20 }, { x: 10.9, y: 30.1 }, FIGURE)).toEqual(
		area,
	);
	expect(between({ x: -50, y: -1 }, { x: 9000, y: 9000 }, FIGURE)).toEqual({
		x: 0,
		y: 0,
		...FIGURE,
	});
	// Begun and ended beside it, on one side, it touches nothing.
	expect(between({ x: 800, y: 5 }, { x: 950, y: 90 }, FIGURE)).toBeUndefined();
	expect(between({ x: 5, y: -40 }, { x: 90, y: 0 }, FIGURE)).toBeUndefined();
});

test("what the pointer takes hold of: a side, a corner, or all of it", () => {
	const box = { x: 100, y: 100, width: 80, height: 60 };
	for (const [x, y, hold] of [
		[140, 130, { right: 0, down: 0 }],
		[97, 130, { right: -1, down: 0 }],
		[183, 158, { right: 1, down: 1 }],
		[140, 104, { right: 0, down: -1 }],
		[93, 130, undefined],
		[140, 167, undefined],
	] as const)
		expect(holdAt(box, { x, y }), `${x}, ${y}`).toEqual(hold);
	// A small one can still be moved.
	expect(holdAt({ ...box, width: 8, height: 8 }, { x: 104, y: 104 })).toEqual({
		right: 0,
		down: 0,
	});
});

test("moved or changed, it stays within the figure, and a side can pass the other one", () => {
	const area = { x: 100, y: 100, width: 200, height: 50 };
	const by = (right: -1 | 0 | 1, down: -1 | 0 | 1, x: number, y: number) =>
		changed(area, { right, down }, { x, y }, FIGURE);
	expect(by(0, 0, 10.4, -5)).toEqual({ ...area, x: 110, y: 95 });
	expect(by(0, 0, 9000, -9000)).toEqual({ ...area, x: 600, y: 0 });
	expect(by(1, 0, 20, 99)).toEqual({ ...area, width: 220 });
	expect(by(1, 1, 9000, -80)).toEqual({
		x: 100,
		y: 70,
		width: 700,
		height: 30,
	});
	expect(by(-1, 0, -30, 99)).toEqual({ ...area, x: 70, width: 230 });
	expect(by(-1, -1, 250, -9000)).toEqual({
		x: 300,
		y: 0,
		width: 50,
		height: 150,
	});
	// Where they meet one pixel is left, on the side on which it was.
	expect(by(1, -1, -200, 50)).toEqual({ x: 100, y: 149, width: 1, height: 1 });
});

test("with the keyboard it begins in the middle of what is seen, and the view follows it", () => {
	const fit = fitted(FIGURE, PANE, false);
	expect(middleOf(fit, FIGURE, PANE)).toEqual({
		x: 184,
		y: 134,
		width: 432,
		height: 332,
	});
	const view = { unit: 1, x: 400, y: 300 };
	const near = { x: 300, y: 250, width: 100, height: 50 };
	expect(showing(near, view, PANE)).toEqual(view);
	const away = { x: 700, y: 20, width: 100, height: 50 };
	expect(inPane(away, showing(away, view, PANE), PANE)).toEqual({
		x: 432 - 16 - 100,
		y: 16,
		width: 100,
		height: 50,
	});
	// One that is larger than the pane is seen from its beginning, or where somebody changes it.
	const large = { x: 50, y: 60, width: 700, height: 500 };
	expect(inPane(large, showing(large, view, PANE), PANE)).toMatchObject({
		x: 16,
		y: 16,
	});
	const goes = (right: number, down: number, from = view) => {
		const { x, y } = showing(large, from, PANE, { right, down });
		return [x - from.x, y - from.y];
	};
	const [left, top] = [-134, -74];
	expect(inPane(large, view, PANE)).toMatchObject({ x: left, y: top });
	expect(goes(0, 0)).toEqual([0, 0]);
	// Its right side is beyond the pane, and its left one is too.
	expect(goes(1, 0)).toEqual([left + 700 - (432 - 16), 0]);
	expect(goes(-1, 0)).toEqual([left - 16, 0]);
	expect(goes(0, 1)).toEqual([0, top + 500 - (332 - 16)]);
});

test("a step stops where a pixel of the figure is one of the screen", () => {
	expect(0.81 * stepped(0.81, 1.25)).toBe(1);
	expect(1.1 * stepped(1.1, 0.8)).toBeCloseTo(1, 9);
	expect(stepped(1, 1.25)).toBe(1.25);
	expect(stepped(1, 0.8)).toBe(0.8);
	expect(stepped(0.5, 1.25)).toBe(1.25);
	expect(stepped(2, 0.8)).toBe(0.8);
});

test("closer, an area fills the pane, and a tall figure can be read along its width", () => {
	const area = { x: 100, y: 100, width: 200, height: 100 };
	const near = filled(area, PANE);
	expect(near).toEqual({ unit: 2, x: 200, y: 150 });
	expect(closerBy(FIGURE, PANE, 0.5)).toBe(3);
	const tall = { width: 800, height: 8000 };
	const { unit } = fitted(tall, PANE, false);
	expect(unit * closerBy(tall, PANE, unit)).toBeCloseTo(400 / 800, 9);
	// No larger for that than it is in the file.
	const strip = { width: 40, height: 9000 };
	const thin = fitted(strip, PANE, false);
	expect(thin.unit * closerBy(strip, PANE, thin.unit)).toBeCloseTo(1, 9);
});
