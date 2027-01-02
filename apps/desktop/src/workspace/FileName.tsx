// The name of a file: where there is no room for all of it the middle goes, since what tells one file from the next, "_v3.csv" and
// "_v4.csv", stands at its end. Of one with its folder that is the end of the folder, "1e-3/metrics.json".
import { cn } from "@/lib/utils";

/** So many letters before the suffix stay, or before the name that stands behind a folder. */
const STAYS = 4;
const letters = new Intl.Segmenter();
/** A name that is no longer than this has nothing in the middle. */
const SHORT = 16;

export function FileName({
	name,
	className,
}: {
	name: string;
	className?: string;
}) {
	const dot = name.lastIndexOf(".");
	const suffix = dot > 0 && name.length - dot <= 12 ? name.length - dot : 0;
	const slash = name.lastIndexOf("/");
	const end = slash > 0 ? slash : name.length - suffix;
	// Between two letters, and not within one that is made of several signs.
	const at =
		end > STAYS
			? (letters.segment(name).containing(end - STAYS)?.index ?? 0)
			: 0;
	if (name.length <= SHORT || at <= 0)
		return <span className={cn("min-w-0 truncate", className)}>{name}</span>;
	return (
		<span className={cn("flex min-w-0 max-w-full", className)}>
			{/* Of it there is always room for the "…": the end alone would read as a whole name. */}
			<span className="min-w-[1em] truncate whitespace-pre">
				{name.slice(0, at)}
			</span>
			{/* The end gives way only where there is no room for itself. */}
			<span className="max-w-[calc(100%-1em)] shrink-0 truncate whitespace-pre">
				{name.slice(at)}
			</span>
		</span>
	);
}
