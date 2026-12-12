// Where overlays (menus, peeks, dialogs) are drawn. By default in `document.body`, which sits under the document's
// `data-theme`. A gallery that shows two themes side by side gives each panel its own container, so that an overlay opened in
// a panel takes that panel's tokens and is drawn inside it.
import { createContext, useContext } from "react";

export const PortalContainerContext = createContext<HTMLElement | null>(null);

/** The element overlays are drawn in, or `null` for the document body. */
export function usePortalContainer(): HTMLElement | null {
	return useContext(PortalContainerContext);
}
