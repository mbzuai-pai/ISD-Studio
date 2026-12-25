// How a card in the agent panel tells the panel that it needs more room or less (`Conversation.tsx` measures and gives it), and how
// a text that may be cut tells the layout how high it is (`LongText.tsx`).
import { createContext } from "react";

/** While a card scrolls, a row over its foot names what lies below: so high, in px. */
export const FOOT_ROW = 24;
export const goesOnBelow = (body: HTMLElement) =>
	body.scrollHeight - body.clientHeight - body.scrollTop > 2;
/** Where a command that is cut ends the part in sight, the names stand in the row of its own button and take nothing. */
export const inCommandsRow = (body: HTMLElement) => {
	const row = body.querySelector(
		"[data-slot=request-command] > [data-slot=more-lines]",
	);
	const [end, fold] = [row, body].map(
		(el) => el?.getBoundingClientRect().bottom ?? Number.NaN,
	);
	return Math.abs(end - fold) <= AIR + 1;
};
/** What the row takes of the part that scrolls, where it stands now. */
export const footOf = (body: HTMLElement) =>
	goesOnBelow(body) && !inCommandsRow(body) ? FOOT_ROW : 0;
/** Between the last line in sight and the line above the answers, in px. */
export const AIR = 2;

export const PanelFit = createContext<() => void>(() => {});

/**
 * Writes the height of its whole text, and of the lines that stand of it at least, on every box with `data-lines` in `root`, or on
 * `root` itself. Both depend on the width alone, so this can be done before anything is measured.
 */
export function tellHeights(root: HTMLElement) {
	const boxes = root.hasAttribute("data-lines")
		? [root]
		: root.querySelectorAll<HTMLElement>("[data-lines]");
	for (const box of boxes) {
		const style = getComputedStyle(box);
		const [line, above, under] = ["--line", "--above", "--under"].map((name) =>
			Number.parseFloat(style.getPropertyValue(name)),
		);
		const text =
			box.querySelector<HTMLElement>("[data-text]")?.offsetHeight ?? 0;
		const whole = above + text + under;
		const least = above + Number(box.dataset.lines) * line + under;
		box.style.setProperty("--whole", `${whole}px`);
		box.style.setProperty("--least", `${Math.min(whole, least)}px`);
	}
}
