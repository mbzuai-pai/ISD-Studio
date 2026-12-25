// How a card in the agent panel tells the panel that it needs more room or less (`Conversation.tsx` measures and gives it), and how
// a text that may be cut tells the layout how high it is (`LongText.tsx`).
import { createContext } from "react";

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
