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
	/** One look at a time, and so long none after it. */
	const look = useRef({ isOn: false, rests: 0 });
	useEffect(() => {
		let timer: ReturnType<typeof setTimeout>;
		let isOver = false;
		const waits = (ms: number, isAsked = false) => {
			clearTimeout(timer);
			/** What is there already is read on without a rest. */
			const rests = () =>
				isAsked || isMore() ? 0 : look.current.rests - performance.now();
			timer = setTimeout(
				async () => {
					// A look that was on when this was set can have ended since.
					if (look.current.isOn || rests() > 0) return waits(AT_ONCE, isAsked);
					const began = performance.now();
					look.current.isOn = true;
					const grew = !document.hidden && (await looks());
					const now = performance.now();
					look.current = { isOn: false, rests: now + (now - began) * SPARES };
					if (!isOver)
						waits(isMore() ? AT_ONCE : isLive || grew ? SOON : LATER);
				},
				Math.max(ms, rests()),
			);
		};
		// What was written last came after the last look.
		waits(hasMore || wasLive.current ? AT_ONCE : isLive ? SOON : LATER);
		wasLive.current = isLive;
		/** Whoever comes back to the window wants to see it as it is now. */
		const comes = () => !document.hidden && waits(AT_ONCE, true);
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
