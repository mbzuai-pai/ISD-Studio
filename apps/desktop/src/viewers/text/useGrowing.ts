// A file that other programs write is looked at again and again, as long as it is shown.
import { useEffect, useEffectEvent, useRef } from "react";

/** So often, in ms: while it is being written, and where it has not been for a while. */
const SOON = 2000;
const LATER = 10_000;
/** What is known to be there already is read after so long. */
const AT_ONCE = 250;
/** And where a look takes a while, so much less often than it takes. */
const SPARES = 10;

export function useGrowing(
	/** Reads on. Whether there was more; it does not reject. */
	readsOn: () => Promise<boolean>,
	{
		isLive,
		hasMore,
	}: {
		/** It is known to be written now. */
		isLive: boolean;
		/** An answer has said that it goes on. */
		hasMore: boolean;
	},
) {
	const looks = useEffectEvent(readsOn);
	const isMore = useEffectEvent(() => hasMore);
	const wasLive = useRef(false);
	useEffect(() => {
		let timer: ReturnType<typeof setTimeout>;
		let isOver = false;
		const waits = (ms: number) => {
			clearTimeout(timer);
			timer = setTimeout(async () => {
				const began = performance.now();
				const grew = !document.hidden && (await looks());
				if (isOver) return;
				const took = performance.now() - began;
				waits(
					Math.max(
						isMore() ? AT_ONCE : isLive || grew ? SOON : LATER,
						took * SPARES,
					),
				);
			}, ms);
		};
		// What was written last came after the last look.
		waits(hasMore || wasLive.current ? AT_ONCE : isLive ? SOON : LATER);
		wasLive.current = isLive;
		/** Whoever comes back to the window wants to see it as it is now. */
		const comes = () => !document.hidden && waits(AT_ONCE);
		window.addEventListener("focus", comes);
		document.addEventListener("visibilitychange", comes);
		return () => {
			isOver = true;
			clearTimeout(timer);
			window.removeEventListener("focus", comes);
			document.removeEventListener("visibilitychange", comes);
		};
	}, [isLive, hasMore]);
}
