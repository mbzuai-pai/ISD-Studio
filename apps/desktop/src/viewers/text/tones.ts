// What of a line of a log is told by its colour: that something went wrong in it, and what is the same in every line. Pure.

export type Tone = "quiet" | "warning" | "danger";
/** From one letter to another. */
export type Toned = readonly [number, number, Tone];

/** What a program says of a line stands at its beginning. */
const HEAD = 200;
const TIME =
	/^\W?\d{4}-\d\d-\d\d[T ]\d\d:\d\d(?::\d\d(?:[.,]\d+)?)?(?:Z|[+-]\d\d:?\d\d)?\W?(?= |$)/;
const LEVEL =
	/(?<![\w./-])(?:(DEBUG|INFO|NOTICE|TRACE)|(WARN(?:ING)?)|(ERROR|ERR|FATAL|CRITICAL|PANIC))(?![\w./-])/;
/** The last line of what Python says when a program ends, and its first one. */
const RAISED =
	/^(?:Traceback \(most recent call last\):|(?:[\w.]+\.)?[A-Z]\w*(?:Error|Exception|Interrupt|Exit)(?=:|$))/;

export function tonesOf(text: string): readonly Toned[] {
	const head = text.slice(0, HEAD);
	const tones: Toned[] = [];
	const time = TIME.exec(head);
	if (time) tones.push([0, time[0].length, "quiet"]);
	const level = LEVEL.exec(head);
	if (level) {
		const [word, , warns, fails] = level;
		tones.push([
			level.index,
			level.index + word.length,
			fails ? "danger" : warns ? "warning" : "quiet",
		]);
	}
	const raised = RAISED.exec(head);
	if (raised) tones.push([0, raised[0].length, "danger"]);
	return tones;
}
