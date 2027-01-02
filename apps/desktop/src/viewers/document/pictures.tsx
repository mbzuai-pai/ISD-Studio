// The pictures that a document names, drawn where it has them. They are read from the project's folder and from nowhere else: an
// address of a page is a link here too, since who has written it would learn that somebody reads this.
import { ArrowLeft } from "lucide-react";
import {
	type ReactNode,
	useEffect,
	useEffectEvent,
	useId,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { Button } from "@/components/ui/button";
import { AgentText } from "@/design-system/components/AgentText";
import { type FigureAnswer, pictureOf } from "../figure/FigureFile";
import { FigureView, type Picture } from "../figure/FigureView";
import type { Area } from "../figure/view";

/** Asks Studio for a picture by the path that the document has for it. It rejects with an error whose message is a sentence for a person. */
export type ReadPicture = (
	path: string,
) => Promise<Pick<FigureAnswer, "media_type" | "width" | "height" | "data">>;

/** What tells two files apart. The bytes themselves would be held twice: here, and in the picture that the window has. */
const digestOf = async (data: string) =>
	String(
		new Uint8Array(
			await crypto.subtle.digest("SHA-256", new TextEncoder().encode(data)),
		),
	);

/** Those that were read, for as long as the document is open: it is drawn anew more often than they change. */
export function picturesOf(read: ReadPicture) {
	const kept = new Map<string, { digest: string; picture: Picture }>();
	const asked = new Map<string, Promise<Picture>>();
	/** What the window holds of them, which is let go at the end: one that was replaced may still be shown large, or be copied. */
	const made = new Set<string>();
	/** Nobody has the document open any more: what comes now is let go at once. */
	let isOver = false;
	const reads = async (path: string) => {
		const answer = await read(path);
		const digest = await digestOf(answer.data);
		const was = kept.get(path);
		if (was?.digest === digest) return was.picture;
		const picture = await pictureOf(answer);
		if (isOver) {
			URL.revokeObjectURL(picture.src);
			return picture;
		}
		made.add(picture.src);
		kept.set(path, { digest, picture });
		return picture;
	};
	return {
		known: (path: string) => kept.get(path)?.picture,
		/** As the file is now. */
		reads: (path: string) => {
			const before = asked.get(path);
			if (before) return before;
			const reading = reads(path).finally(() => asked.delete(path));
			asked.set(path, reading);
			return reading;
		},
		/** From now on they are kept, until what this gives back is called. */
		opens: () => {
			isOver = false;
			return lets;
		},
	};
	function lets() {
		isOver = true;
		for (const src of made) URL.revokeObjectURL(src);
		made.clear();
		kept.clear();
	}
}
export type Pictures = ReturnType<typeof picturesOf>;

function usePicture(
	{ known, reads }: Pictures,
	path: string,
	/** It is read again for another one. */
	turn: number,
	isWanted: boolean,
) {
	const [read, setRead] = useState<{ picture?: Picture; why?: string }>(() => ({
		picture: known(path),
	}));
	// biome-ignore lint/correctness/useExhaustiveDependencies: whenever it can be another one
	useEffect(() => {
		if (!isWanted) return;
		let isOver = false;
		reads(path).then(
			(picture) => !isOver && setRead({ picture }),
			(error: Error) => !isOver && setRead({ why: error.message }),
		);
		return () => {
			isOver = true;
		};
	}, [reads, path, turn, isWanted]);
	return read;
}

/** So far from the view it is read already, in pixels. */
const AHEAD = "1000px 0px";

export function DocumentPicture({
	pictures,
	path,
	alt,
	turn,
	link,
	isCaption,
	onOpen,
}: {
	pictures: Pictures;
	path: string;
	alt: string;
	/** Its words stand under it. */
	isCaption: boolean;
	turn: number;
	/** It as a link, where it cannot be shown. */
	link: ReactNode;
	/** It is to be seen large. */
	onOpen: () => void;
}) {
	const place = useRef<HTMLSpanElement>(null);
	const [isNear, setNear] = useState(false);
	useEffect(() => {
		const at = place.current;
		if (!at) return;
		const watches = new IntersectionObserver(
			// Of several that came together the last one tells how it is now.
			(all) => setNear(all.at(-1)?.isIntersecting ?? false),
			{ root: at.closest("[data-slot=document]"), rootMargin: AHEAD },
		);
		watches.observe(at);
		return () => watches.disconnect();
	}, []);
	const { picture, why } = usePicture(pictures, path, turn, isNear);
	const words = useId();
	const caption = isCaption && (
		<span id={words} data-slot="document-caption">
			<AgentText prose>{alt}</AgentText>
		</span>
	);
	return (
		<span
			ref={place}
			data-slot="document-picture"
			data-waits={!picture && !why ? "" : undefined}
			data-missing={!picture && why ? "" : undefined}
		>
			{picture ? (
				<button
					type="button"
					aria-label={isCaption ? "Picture" : `Picture: ${alt || path}`}
					aria-describedby={isCaption ? words : undefined}
					onClick={onOpen}
				>
					<img
						src={picture.src}
						width={picture.width}
						height={picture.height}
						alt=""
						draggable={false}
					/>
				</button>
			) : why ? (
				<>
					{link}
					<span data-own className="text-quiet">
						{" "}
						{why}
					</span>{" "}
				</>
			) : (
				// What it is can be read before it is there.
				<>
					<span className="sr-only">{`Picture: ${alt || path}`}</span>
					<span data-slot="document-picture-place" />
				</>
			)}
			{/* The same words while it comes and when it is there: they can be marked, and something can be found in them. */}
			{(picture || !why) && caption}
		</span>
	);
}

/** One of them instead of the document, until somebody goes back to that. */
export function LargePicture({
	pictures,
	path,
	alt,
	turn,
	document,
	onClose,
	...says
}: {
	pictures: Pictures;
	path: string;
	alt: string;
	turn: number;
	/** What the document is called. */
	document: string;
	onClose: () => void;
	onTell: (what: string) => void;
	onSay: (why: string) => void;
}) {
	const place = useRef<HTMLDivElement>(null);
	const [area, setArea] = useState<Area>();
	const { picture, why } = usePicture(pictures, path, turn, true);
	const closes = useEffectEvent(onClose);
	// It is gone: the document says so where it was.
	useEffect(() => {
		if (why) closes();
	}, [why]);
	useLayoutEffect(
		() =>
			place.current
				?.querySelector<HTMLElement>("[data-takes-keys]")
				?.focus({ preventScroll: true }),
		[],
	);
	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: a way back for the keys, beside the button
		<div
			ref={place}
			data-slot="document-large"
			className="absolute inset-0 z-10"
			onKeyDown={(event) => {
				if (event.key !== "Escape" || event.defaultPrevented) return;
				event.preventDefault();
				event.stopPropagation();
				onClose();
			}}
		>
			{picture && (
				<FigureView
					{...says}
					name={alt || path}
					picture={picture}
					area={area}
					onArea={setArea}
					title={
						<div className="flex min-w-0 items-center gap-2">
							<Button
								variant="ghost"
								size="sm"
								className="max-w-1/2 shrink-0"
								onClick={onClose}
							>
								<ArrowLeft aria-hidden />
								<span className="truncate">{document}</span>
							</Button>
							<span aria-hidden className="truncate text-quiet text-sm">
								{alt}
							</span>
						</div>
					}
				/>
			)}
		</div>
	);
}
