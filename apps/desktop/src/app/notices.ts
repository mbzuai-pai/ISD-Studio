import { invoke, isTauri } from "@tauri-apps/api/core";
import { toast } from "@/components/ui/sonner";
import { errorText } from "@/science";

/** The entry's name in the sidebar footer and the command palette; the macOS Help menu has the same item. */
export const noticesLabel = "Licences and third-party notices";

// The development preview (`npm run dev`, then /?fixture) stands in for the desktop app's runtime with the fixture,
// but has no installed files to open. import.meta.env.DEV is false in `vite build`, so this is always false there.
const preview =
	import.meta.env.DEV && new URLSearchParams(location.search).has("fixture");

/**
 * Opens the bundled THIRD-PARTY-NOTICES.txt with the system's default application (the `open_notices` command).
 * Outside the desktop app it says where the notices are. A failure, such as a development build without the
 * notices or no application to open them, shows as an error toast.
 */
export async function openNotices() {
	if (preview || !isTauri()) {
		toast.info(`${noticesLabel} open in the desktop app`, {
			description: "This browser preview has no installed files to show.",
		});
		return;
	}
	try {
		await invoke("open_notices");
	} catch (e) {
		toast.error("Could not open the licences and third-party notices", {
			description: errorText(e),
		});
	}
}
