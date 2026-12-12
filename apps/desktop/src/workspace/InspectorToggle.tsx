// The inspector's toggle, for a viewer's toolbar (docs/design/design-system.md, section 4: "Every viewer's toolbar has that
// toggle"). Pressing it opens or closes the inspector, on `Mod+I`, and makes the viewer's tab group the focused one: the
// inspector describes the viewer of the focused group. Below 868 px the inspector's sheet opens from the same toggle.
//
// A viewer puts this in its toolbar and marks its tab group `data-tab-group`. Where no inspector has a view it draws nothing.
import { useShell } from "./context";
import { ToggleButton } from "./ToggleButton";

export function InspectorToggle() {
	const { toggles, toggle } = useShell();
	if (!toggles.inspector.offered) return null;
	return (
		<ToggleButton
			region="inspector"
			state={toggles.inspector}
			onToggle={(region, opener) => {
				// A press with a pointer does not always focus a button (WebKit does not): the group takes focus by the toggle in it.
				if (opener.closest("[data-tab-group]")) opener.focus();
				toggle(region, opener);
			}}
		/>
	);
}
