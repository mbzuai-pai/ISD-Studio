/**
 * What the person opened is in view whole, or from its start where there is no room for all of it: near the foot of the turns it
 * would open under the message box. It waits until what opens has its height.
 */
export function showWhole(opened: HTMLElement | null) {
	requestAnimationFrame(async () => {
		if (!opened) return;
		await Promise.allSettled(
			opened
				.getAnimations({ subtree: true })
				// Others may never end, as that of a command that runs.
				.filter(
					(one) =>
						one instanceof CSSAnimation &&
						one.animationName.startsWith("collapsible"),
				)
				.map((one) => one.finished),
		);
		if (opened.isConnected) opened.scrollIntoView({ block: "nearest" });
	});
}
