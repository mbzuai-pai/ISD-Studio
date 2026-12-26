// Where overlays (menus, peeks, dialogs) are drawn. By default in `document.body`, which sits under the document's
// `data-theme`. A gallery that shows two themes side by side gives each panel its own container, so that an overlay opened in
// a panel takes that panel's tokens and is drawn inside it.
import { createContext, useContext } from "react";

export const PortalContainerContext = createContext<HTMLElement | null>(null);

/** The element overlays are drawn in, or `null` for the document body. */
export function usePortalContainer(): HTMLElement | null {
	return useContext(PortalContainerContext);
}

const controls = new WeakMap<Element, () => HTMLElement | null>();

/** A popover is drawn outside the region it belongs to: this is the control in that region that it stands at. */
export const standsAt = (
	popover: Element,
	control: () => HTMLElement | null,
) => {
	popover.setAttribute("data-stands-at", "");
	controls.set(popover, control);
};

/** The control that the popover around this element stands at, for a frame that asks which region the person is in. */
export function controlOf(el: Element): HTMLElement | null {
	const popover = el.closest("[data-stands-at]");
	return (popover && controls.get(popover)?.()) || null;
}
