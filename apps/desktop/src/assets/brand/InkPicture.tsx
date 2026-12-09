import draft from "./art/draft.webp";

/**
 * "Draft", an ISD ink picture: a molecule half drawn, half still a line in the ramp that ends in the rings. Cropped
 * from web/art/draft-1536.webp in mbzuai-pai/ISD-Design (ecffe8d). The picture's ink ground is lightened away, so it
 * sits on ink or ink-2 without a visible rectangle.
 */
export function InkPicture({
	width = 180,
	className,
}: {
	width?: number;
	className?: string;
}) {
	return (
		<img
			src={draft}
			alt=""
			width={width}
			height={Math.round((width * 410) / 390)}
			draggable={false}
			className={["select-none mix-blend-lighten", className]
				.filter(Boolean)
				.join(" ")}
		/>
	);
}
