// A figure that Studio reads from its file. What has to be known of the file stands over it, and nothing where there is nothing.
import { type ComponentProps, useEffect, useMemo, useRef } from "react";
import { FilePane, Known, knownOf, useFile } from "../reading";
import { sized } from "./drawing";
import { FigureView, type Picture } from "./FigureView";

/** What the service answers of a figure (`GET …/figure`). */
export type FigureAnswer = {
	media_type: string;
	/** Of an SVG they are left out: the window measures it (`drawing.ts`). */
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
}: Pick<
	FigureAnswer,
	"media_type" | "width" | "height" | "data"
>): Promise<Picture> {
	const bytes = Uint8Array.from(atob(data), (one) => one.charCodeAt(0));
	const isDrawn = type === "image/svg+xml";
	const src = URL.createObjectURL(
		new Blob([isDrawn ? sized(bytes) : bytes], { type }),
	);
	const image = new Image();
	image.src = src;
	try {
		await image.decode();
	} catch {
		URL.revokeObjectURL(src);
		throw new Error("The file is damaged, or it is not a picture.");
	}
	return {
		src,
		width: width ?? image.naturalWidth,
		height: height ?? image.naturalHeight,
		isDrawn,
	};
}

export function FigureFile({
	file,
	read,
	...props
}: {
	file: { ref: string; name: string };
	read: ReadFigure;
} & Omit<ComponentProps<typeof FigureView>, "name" | "picture" | "title">) {
	/** The picture that was made last, and which reading is wanted: whatever else there is of them is let go, since it can be large. */
	const made = useRef<string>(undefined);
	const wanted = useRef(0);
	const asks = useRef(read);
	useEffect(() => {
		asks.current = read;
	});
	const reads = useMemo(() => {
		const lets = () => {
			wanted.current++;
			if (made.current) URL.revokeObjectURL(made.current);
			made.current = undefined;
		};
		return Object.assign(
			async (ref: string) => {
				// It is read anew: none is shown any more.
				lets();
				const mine = wanted.current;
				const answer = await asks.current(ref);
				const picture = await pictureOf(answer);
				if (wanted.current === mine) made.current = picture.src;
				else URL.revokeObjectURL(picture.src);
				return { known: knownOf(answer), picture };
			},
			{ lets },
		);
	}, []);
	useEffect(() => reads.lets, [reads]);
	const { reading, tries, again } = useFile(file.ref, "", reads);
	return (
		<FilePane
			name={file.name}
			reading={reading}
			tries={tries}
			onAgain={again}
			known={({ known }) => known}
			onTell={props.onTell}
		>
			{({ picture, known }) => (
				<FigureView
					{...props}
					name={file.name}
					picture={picture}
					title={<Known>{known}</Known>}
				/>
			)}
		</FilePane>
	);
}
