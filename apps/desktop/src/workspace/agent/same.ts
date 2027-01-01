// Whether what is drawn from two values would be the same. The agent panel asks it of all that a turn is given (`OneTurn`).

/** What can be compared by what is in it: not a drawn element, and not what holds things in its own way, as a Map and a Date do. */
const isData = (value: unknown): value is Record<string, unknown> =>
	Array.isArray(value) ||
	(typeof value === "object" &&
		value !== null &&
		Object.getPrototypeOf(value) === Object.prototype &&
		!("$$typeof" in value));

/**
 * Whether two say the same. Every key of both is compared, so that none that is added later is left out. What is not data says the
 * same only where it is the very one. So what is compared is copied where it changes: one that is changed in place reads as before.
 */
export function isSame(was: unknown, is: unknown): boolean {
	if (Object.is(was, is)) return true;
	if (!isData(was) || !isData(is) || Array.isArray(was) !== Array.isArray(is))
		return false;
	const keys = Object.keys(was);
	return (
		keys.length === Object.keys(is).length &&
		keys.every((key) => key in is && isSame(was[key], is[key]))
	);
}
