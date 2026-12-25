// Version 1's pages in version 2.0's window. On macOS that window has no title bar of its own: the system draws its buttons
// over the page's first row (src-tauri/tauri.conf.json). Version 2.0's title row leaves them room; version 1's first row is
// 44 px higher there, and it moves the window. This goes with version 1's pages.
import { isTauri } from "@tauri-apps/api/core";
import { detectPlatform } from "@/design-system/shortcuts";

/** Only in the app: a browser, also one on a Mac, has a title bar of its own. The app's page on macOS runs in a WKWebView. */
export function leaveRoomForWindowButtons() {
	if (isTauri() && detectPlatform() === "mac" && "webkit" in window)
		document.documentElement.dataset.windowBar = "";
}
