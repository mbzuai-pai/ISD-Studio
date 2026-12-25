// The inspector's toggle, for a viewer's toolbar (docs/design/design-system.md, section 4: "Every viewer's toolbar has that
// toggle"). Pressing it opens or closes the inspector, on `Mod+I`. Below 868 px the inspector's sheet opens from the same toggle.
//
// A viewer puts this in its toolbar and marks its tab group `data-tab-group`. Where no inspector has a view it draws nothing. A
// press takes no focus from whoever is typing, so the canvas makes the toggle's tab group the focused one by the press itself.
import { useShell } from "./context";
import { ToggleButton } from "./ToggleButton";

export function InspectorToggle() {
	const { shown, toggles, toggle } = useShell();
	if (!toggles.inspector.offered) return null;
	// Under it stand the inspector's own buttons. Above it is the top bar, whose toggles are there where the canvas reaches the
	// window's right edge.
	const atTheEdge = shown.agent.side === "left" || shown.agent.takes === 0;
	return (
		<ToggleButton
			region="inspector"
			state={toggles.inspector}
			side={atTheEdge ? "left" : "top"}
			onToggle={(region) => toggle(region, "press")}
		/>
	);
}
