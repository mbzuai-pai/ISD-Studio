import { Fragment } from "react";

/**
 * A path that wraps only after its slashes, never inside a segment (a hyphen in "seed-44" is a break opportunity for
 * the browser). The text content is the path unchanged.
 */
export function PathText({ path }: { path: string }) {
	const parts = path.split("/");
	return (
		<>
			{parts.map((part, i) => (
				// biome-ignore lint/suspicious/noArrayIndexKey: segments of one path, in order
				<Fragment key={i}>
					<span className="whitespace-nowrap">
						{part}
						{i < parts.length - 1 && "/"}
					</span>
					{i < parts.length - 1 && <wbr />}
				</Fragment>
			))}
		</>
	);
}
