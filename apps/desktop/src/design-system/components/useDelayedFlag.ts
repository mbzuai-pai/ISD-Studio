import { useEffect, useState } from "react";

/**
 * True once `active` has been true for `milliseconds`. A loading state shows its skeleton only after 200 ms, so that a
 * response that comes at once never flashes one (docs/design/design-system.md, section 6).
 */
export function useDelayedFlag(active: boolean, milliseconds = 200): boolean {
	const [late, setLate] = useState(false);
	useEffect(() => {
		if (!active) {
			setLate(false);
			return;
		}
		const timer = setTimeout(() => setLate(true), milliseconds);
		return () => clearTimeout(timer);
	}, [active, milliseconds]);
	return active && late;
}
