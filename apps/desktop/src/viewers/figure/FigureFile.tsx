// A figure that Studio reads from its file. What has to be known of the file stands over it, and nothing where there is nothing.
import { TriangleAlert } from "lucide-react";
import {
	type ComponentProps,
	useEffect,
	useEffectEvent,
	useLayoutEffect,
	useMemo,
	useRef,
} from "react";
import { Fails, SOON, useFile, Waits } from "../reading";
import { FigureView, type Picture } from "./FigureView";

/** What the service answers of a figure (`GET …/figure`). */
export type FigureAnswer = {
	media_type: string;
	/** Of an SVG they are left out: the window measures it. */
	width: number | null;
	height: number | null;
	/** The bytes of the file, in base64. */
	data: string;
	/** "gone": the version that was asked for is no longer there, and this is the file as it is now. */
	state: string;
	notes: readonly string[];
};
/** Asks Studio for a figure. It rejects with an error whose message is a sentence for a person. */
export type ReadFigure = (ref: string) => Promise<FigureAnswer>;

/** A picture that the window can show, from what Studio has read. Nothing in an SVG runs, and it fetches nothing: it is shown as an image. */
export async function pictureOf({
	media_type: type,
	width,
	height,
	data,
}: FigureAnswer): Promise<Picture> {
	const bytes = Uint8Array.from(atob(data), (one) => one.charCodeAt(0));
	const src = URL.createObjectURL(new Blob([bytes], { type }));
	const image = new Image();
	image.src = src;
	try {
		await image.decode();
	} catch {
		URL.revokeObjectURL(src);
		throw new Error("The file is damaged, or it is no picture.");
	}
	return {
		src,
		width: width ?? image.naturalWidth,
		height: height ?? image.naturalHeight,
		isDrawn: type === "image/svg+xml",
	};
}

/** What a person has to know of what they see. */
const toldOf = ({ state, notes }: FigureAnswer) => [
	...(state === "gone" ? ["Newer than the version asked for."] : []),
	...notes,
];

export function FigureFile({
	file,
	read,
	...props
}: {
	file: { ref: string; name: string };
	read: ReadFigure;
} & Omit<ComponentProps<typeof FigureView>, "name" | "picture" | "title">) {
	const reads = useMemo(
		() => async (ref: string) => {
			const answer = await read(ref);
			return { told: toldOf(answer), picture: await pictureOf(answer) };
		},
		[read],
	);
	const { reading, tries, again } = useFile(file.ref, "", reads);
	const src = reading.state === "read" ? reading.answer.picture.src : undefined;
	useEffect(() => () => void (src && URL.revokeObjectURL(src)), [src]);
	const why = reading.state === "failed" ? reading.why : undefined;
	const known = reading.state === "read" ? reading.answer.told.join(" ") : "";
	/** Whoever heard that it is being read hears that it has been. */
	const isHeard = useRef(false);
	const tells = useEffectEvent(() => {
		const became =
			why ?? (isHeard.current ? `${file.name} is shown. ${known}` : known);
		const isRead = reading.state !== "reading";
		isHeard.current = !isRead;
		const said = isRead ? became : `${file.name} is being read`;
		if (said) props.onTell(said.trim());
	});
	// biome-ignore lint/correctness/useExhaustiveDependencies: whenever something has become of the file
	useEffect(() => {
		const timer = setTimeout(() => tells(), SOON);
		return () => clearTimeout(timer);
	}, [reading.state, why, known, tries]);

	// Whoever had the focus on what stood here before has it on what stands here now.
	const place = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		if (reading.state === "read" && document.activeElement === place.current)
			place.current
				?.querySelector<HTMLElement>("[data-slot=figure]")
				?.focus({ preventScroll: true });
	}, [reading.state]);
	return (
		<div
			ref={place}
			tabIndex={-1}
			className="flex h-full min-h-0 flex-col rounded-2xl bg-ink outline-none"
		>
			{reading.state === "reading" && <Waits name={file.name} />}
			{reading.state === "failed" && (
				<Fails
					isRead={false}
					tries={tries}
					why={reading.why}
					onAgain={() => {
						place.current?.focus({ preventScroll: true });
						again();
					}}
				/>
			)}
			{reading.state === "read" && (
				<FigureView
					{...props}
					name={file.name}
					picture={reading.answer.picture}
					title={
						known && (
							<p className="flex items-center gap-1.5 px-1 text-quiet text-sm">
								<TriangleAlert
									aria-hidden
									className="size-3.5 shrink-0 text-warning"
								/>
								{known}
							</p>
						)
					}
				/>
			)}
		</div>
	);
}
