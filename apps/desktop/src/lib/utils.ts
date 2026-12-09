import { type ClassValue, clsx } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

// Teach tailwind-merge the ISD theme, so `cn("text-2xs", "text-quiet")` keeps both (size and colour).
const twMerge = extendTailwindMerge({
	extend: {
		theme: { text: ["2xs"], shadow: ["popover"] },
	},
});

/** Join class names and resolve Tailwind conflicts (later classes win). */
export function cn(...inputs: ClassValue[]) {
	return twMerge(clsx(inputs));
}

/** True on macOS, where shortcuts use ⌘ rather than Ctrl. */
export const isMac =
	typeof navigator !== "undefined" &&
	/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/** The modifier key's label: "⌘" on macOS, "Ctrl" elsewhere. */
export const modKey = isMac ? "⌘" : "Ctrl";
