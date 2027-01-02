// What the values of a block come to: it is told at once, and nobody has to take them elsewhere for it.
import { useEffect, useEffectEvent, useState } from "react";
import {
	isNumeric,
	type Lay,
	meanText,
	number,
	type Sum,
	servedBox,
	sizeOf,
	sumOf,
	type Taken,
	takenText,
} from "./array";
import type { Tiles } from "./tiles";

/** Of no more values than this, and only once nobody has gone on for so long, in ms. */
const SUMMED = 100_000;
const RESTS = 200;
/** What so many come to is there at once. */
const SOON = 5000;

export function useSum(
	taken: Taken | undefined,
	lay: Lay,
	tiles: Tiles,
	dtype: string,
	onTell: (what: string) => void,
): readonly [sum: Sum | undefined, isComing: boolean] {
	const [found, setFound] = useState<{ of: Taken; in: Tiles; sum: Sum }>();
	/** Of very many it takes a moment, and that is seen. */
	const [coming, setComing] = useState<Taken>();
	const tells = useEffectEvent(
		(of: Taken, { n, mean, spread, nan, infinite }: Sum) =>
			onTell(
				[
					takenText(of, lay),
					n > 0 && `mean ${meanText(mean, spread)}`,
					nan > 0 && `${number(nan)} nan`,
					infinite > 0 && `${number(infinite)} inf`,
				]
					.filter(Boolean)
					.join(", "),
			),
	);
	const tellsSize = useEffectEvent((of: Taken) => onTell(takenText(of, lay)));
	useEffect(() => {
		if (!taken) return;
		const size = sizeOf(taken, lay);
		if (size < 2) return;
		const hasSum = isNumeric(dtype) && size <= SUMMED;
		let isWanted = true;
		const timer = setTimeout(async () => {
			if (!hasSum) return tellsSize(taken);
			const all: string[] = [];
			if (size > SOON) setComing(taken);
			try {
				await tiles.each(
					servedBox(taken, lay),
					(row) => void all.push(...row),
					() => isWanted,
				);
			} catch {
				// It is one more thing to know, and not what somebody asked for.
				return setComing(undefined);
			}
			if (!isWanted) return;
			setComing(undefined);
			const sum = sumOf(all);
			setFound({ of: taken, in: tiles, sum });
			tells(taken, sum);
		}, RESTS);
		return () => {
			isWanted = false;
			clearTimeout(timer);
		};
	}, [taken, lay, tiles, dtype]);
	return [
		found && found.of === taken && found.in === tiles ? found.sum : undefined,
		taken !== undefined && coming === taken,
	];
}
