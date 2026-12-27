// The agent's words, drawn (docs/design/workspace-interaction.md, section 3, "Prose"). What they say is read by `markdown.ts`; what
// stands here is only elements of React with text in them, so nothing that an agent writes can become a part of the page.
import { Check, Copy } from "lucide-react";
import {
	createElement,
	Fragment,
	memo,
	type ReactNode,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { Button, growingButton } from "@/components/ui/button";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@/components/ui/popover";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { type Block, type Inline, pieces } from "../markdown";
import { AgentText, agentWords } from "./AgentText";

export type MarkdownProps = {
	/** As the agent wrote it. */
	children: string;
	/** More of it is on its way: what stands open at its end is drawn as if it were closed there. */
	live?: boolean;
	/** The level of the heading that it stands under: the headings in it are below that. */
	under?: number;
};

export function Markdown({ children, live = false, under = 3 }: MarkdownProps) {
	const all = useMemo(() => pieces(children, live), [children, live]);
	return all.map(({ block, text }, at) => (
		<Piece
			// biome-ignore lint/suspicious/noArrayIndexKey: see `Blocks`
			key={at}
			text={text}
			open={live && at === all.length - 1}
			under={under}
		>
			{block}
		</Piece>
	));
}

/** A block goes by its text: one that stands as it stood is not drawn again while more is written below it. */
const Piece = memo(
	({
		under,
		children,
	}: {
		text: string;
		/** More of it may come. */
		open: boolean;
		under: number;
		children: Block;
	}) => drawn(children, under, false),
	(before, now) =>
		before.text === now.text &&
		before.open === now.open &&
		before.under === now.under,
);

// A text that is read again and again as it grows has its parts in the same places: their numbers are their keys.
function Blocks({
	under,
	tight = false,
	children,
}: {
	under: number;
	/** The items of a list without empty lines: their words are no paragraphs of their own. */
	tight?: boolean;
	children: readonly Block[];
}) {
	return children.map((block, at) => (
		// biome-ignore lint/suspicious/noArrayIndexKey: see above
		<Fragment key={at}>{drawn(block, under, tight)}</Fragment>
	));
}

function drawn(block: Block, under: number, tight: boolean): ReactNode {
	switch (block.kind) {
		case "paragraph":
			return tight ? (
				<Words>{block.of}</Words>
			) : (
				<p>
					<Words>{block.of}</Words>
				</p>
			);
		case "heading":
			return createElement(
				`h${Math.min(6, under + block.level)}`,
				{ "data-level": block.level },
				<Words>{block.of}</Words>,
			);
		case "rule":
			return <hr />;
		case "quote":
			return (
				<blockquote>
					<Blocks under={under}>{block.of}</Blocks>
				</blockquote>
			);
		case "code":
			return <Code language={block.language}>{block.text}</Code>;
		case "table":
			return <Table table={block} />;
		case "list": {
			const items = block.items.map(({ done, of }, at) => (
				<li
					// biome-ignore lint/suspicious/noArrayIndexKey: see above
					key={at}
					data-task={done === undefined ? undefined : ""}
				>
					{done !== undefined && <Box done={done} />}
					<Blocks under={under} tight={!block.loose}>
						{of}
					</Blocks>
				</li>
			));
			return block.start === undefined ? (
				<ul>{items}</ul>
			) : (
				<ol start={block.start}>{items}</ol>
			);
		}
	}
}

/** What an agent ticked. It is no control: nobody ticks it here. */
function Box({ done }: { done: boolean }) {
	return (
		<span data-slot="task-box" className="task-box">
			{done && <Check aria-hidden />}
			<span className="sr-only">{done ? "Done: " : "Not done: "}</span>
		</span>
	);
}

function Words({ children }: { children: readonly Inline[] }) {
	return children.map((one, at) => (
		// biome-ignore lint/suspicious/noArrayIndexKey: see `Blocks`
		<Fragment key={at}>{word(one)}</Fragment>
	));
}

function word(one: Inline): ReactNode {
	switch (one.kind) {
		case "text":
			return <AgentText prose>{one.text}</AgentText>;
		case "code":
			return (
				<code>
					<AgentText prose>{one.text}</AgentText>
				</code>
			);
		case "break":
			return <br />;
		case "strong":
		case "em":
		case "del":
			return createElement(one.kind, null, <Words>{one.of}</Words>);
		case "link":
			return (
				<Link to={one.to} picture={one.picture}>
					{one.of}
				</Link>
			);
	}
}

/**
 * Where a link leads is told before anyone goes there: the words of it are the agent's, and can name another place. A press shows
 * the address, whole, to be read and copied. Nothing opens by itself, and Studio does not open it (not built yet).
 */
function Link({
	to,
	picture = false,
	children,
}: {
	to: string;
	picture?: boolean;
	children: readonly Inline[];
}) {
	const [copied, copy] = useCopy();
	// "C:\\data" is a path: no address has one letter before its colon.
	const web = /^[a-z][a-z\d+.-]+:/i.test(to);
	const what = web ? "Address" : "File";
	return (
		<Popover>
			<Tooltip content={<span className="break-all">{agentWords(to)}</span>}>
				<PopoverTrigger asChild>
					<button type="button" data-slot="prose-link" className="prose-link">
						{picture && "Picture: "}
						<Words>{children}</Words>
					</button>
				</PopoverTrigger>
			</Tooltip>
			<PopoverContent
				aria-label={what}
				collisionPadding={8}
				className="w-max max-w-[min(360px,calc(100vw-24px))] px-3 py-2.5 text-sm"
			>
				<p className="text-xs text-quiet">
					{picture ? `${what} of a picture. Studio does not load it.` : what}
				</p>
				<p
					data-slot="prose-link-to"
					className="mt-0.5 max-h-40 overflow-y-auto break-all font-mono text-xs/[18px] text-chalk select-text"
				>
					<AgentText>{to}</AgentText>
				</p>
				<button
					type="button"
					onClick={() => copy(to)}
					className={cn(growingButton({ size: "sm" }), "mt-2")}
				>
					{copied === "copied"
						? "Copied"
						: copied === "failed"
							? "Could not be copied"
							: `Copy ${web ? "address" : "path"}`}
				</button>
			</PopoverContent>
		</Popover>
	);
}

function Code({ language, children }: { language?: string; children: string }) {
	const [copied, copy] = useCopy();
	const said =
		copied === "failed"
			? "Could not be copied"
			: copied === "copied"
				? "Copied"
				: "Copy";
	return (
		<div data-slot="prose-code" className="prose-code">
			<div className="flex min-h-8 items-center justify-between pr-1 pl-3 text-xs text-quiet">
				<span className="truncate">
					{language ? <AgentText prose>{language}</AgentText> : "Code"}
				</span>
				<Tooltip content={said}>
					<Button
						variant="ghost"
						size="icon-sm"
						aria-label="Copy code"
						onClick={() => copy(children)}
					>
						{copied === "copied" ? <Check aria-hidden /> : <Copy aria-hidden />}
					</Button>
				</Tooltip>
				<span role="status" className="sr-only">
					{copied && said}
				</span>
			</div>
			<Wide name={language ? `Code: ${agentWords(language)}` : "Code"}>
				<pre>
					<AgentText>{children}</AgentText>
				</pre>
			</Wide>
		</div>
	);
}

function Table({ table }: { table: Extract<Block, { kind: "table" }> }) {
	const { align, head, rows } = table;
	const at = (i: number) => ({ textAlign: align[i] ?? "left" }) as const;
	return (
		<Wide name="Table" className="prose-table">
			<table>
				<thead>
					<tr>
						{head.map((cell, i) => (
							// biome-ignore lint/suspicious/noArrayIndexKey: see `Blocks`
							<th key={i} scope="col" style={at(i)}>
								<Words>{cell}</Words>
							</th>
						))}
					</tr>
				</thead>
				<tbody>
					{rows.map((row, n) => (
						// biome-ignore lint/suspicious/noArrayIndexKey: see `Blocks`
						<tr key={n}>
							{row.map((cell, i) => (
								// biome-ignore lint/suspicious/noArrayIndexKey: see `Blocks`
								<td key={i} style={at(i)}>
									<Words>{cell}</Words>
								</td>
							))}
						</tr>
					))}
				</tbody>
			</table>
		</Wide>
	);
}

/** What can be wider than the panel: it scrolls by itself, and is a stop for the keyboard only while there is something to scroll. */
function Wide({
	name,
	className,
	children,
}: {
	name: string;
	className?: string;
	children: ReactNode;
}) {
	const box = useRef<HTMLDivElement>(null);
	/** On which sides there is more. */
	const [more, setMore] = useState<"" | "left" | "right" | "both">("");
	const look = useCallback(() => {
		const el = box.current;
		if (!el) return;
		const left = el.scrollLeft > 1;
		const right = el.scrollWidth - el.clientWidth - el.scrollLeft > 1;
		setMore(left && right ? "both" : left ? "left" : right ? "right" : "");
	}, []);
	useLayoutEffect(() => {
		const el = box.current;
		if (!el) return;
		look();
		const observer = new ResizeObserver(look);
		for (const one of [el, ...el.children]) observer.observe(one);
		return () => observer.disconnect();
	}, [look]);
	return (
		// biome-ignore lint/a11y/useSemanticElements: it is a few words that scroll, not a set of fields
		<div
			ref={box}
			role="group"
			aria-label={name}
			tabIndex={more ? 0 : undefined}
			data-more={more || undefined}
			onScroll={look}
			className={cn("prose-wide focus-inside overflow-x-auto", className)}
		>
			{children}
		</div>
	);
}

/** What became of the last press on Copy, for two seconds. */
function useCopy() {
	const [state, setState] = useState<"copied" | "failed">();
	const timer = useRef<number>(undefined);
	useEffect(() => () => window.clearTimeout(timer.current), []);
	const copy = async (text: string) => {
		try {
			await navigator.clipboard.writeText(text);
			setState("copied");
		} catch {
			setState("failed");
		}
		window.clearTimeout(timer.current);
		timer.current = window.setTimeout(() => setState(undefined), 2000);
	};
	return [state, copy] as const;
}
