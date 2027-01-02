import { TableOfContents } from "lucide-react";
import { useState } from "react";
import { DropdownMenu } from "@/design-system/components/Menu";
import { Tool } from "../structure/Tool";
import type { Heading } from "./reading";

/** So much further in one stands under another, in pixels. */
const IN = 14;
/** Further in than under so many there would be no room for its words. */
const DEEP = 5;

/** The headings of a document: what it is made of, where somebody is in it, and a way to each. */
export function Headings({
	all,
	onOpens,
	onPick,
	goesOnTo,
}: {
	all: readonly Heading[];
	/** Asked as the list opens: the block of the heading that somebody is under. */
	onOpens: () => number | undefined;
	onPick: (at: number) => void;
	/** What has the keys once one was picked. */
	goesOnTo: () => HTMLElement | null;
}) {
	const [here, setHere] = useState<number>();
	return (
		<DropdownMenu
			align="end"
			onOpenChange={(isOpen) => isOpen && setHere(onOpens())}
			goesOnTo={goesOnTo}
			entries={all.map(({ at, words, depth }) => ({
				type: "radio",
				id: String(at),
				label: words,
				// Who listens does not see how far in it stands.
				name: depth ? `${words}, level ${depth + 1}` : undefined,
				checked: at === here,
				leading: depth > 0 && (
					<span
						aria-hidden
						className="-mr-2.5 shrink-0"
						style={{ width: Math.min(depth, DEEP) * IN }}
					/>
				),
				onSelect: () => onPick(at),
			}))}
		>
			<Tool label="Headings">
				<TableOfContents aria-hidden />
			</Tool>
		</DropdownMenu>
	);
}
