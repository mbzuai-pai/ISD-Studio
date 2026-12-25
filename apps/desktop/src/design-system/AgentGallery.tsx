// The agent panel's parts in the gallery (`/?components`): the message, its context, the turns and a request. Each stands in its
// states at the panel's own width; the words are those of the workspace's interaction document. In `/?shell` they work together.
import { type ReactNode, useState } from "react";
import {
	ActivityGroup,
	type ActivityRowProps,
	AgentTurn,
	AnswerRecord,
	ArtifactCard,
	Composer,
	type ComposerPreset,
	ComposerStrip,
	ContextTray,
	type ContextTrayProps,
	Conversation,
	EmptyConversation,
	FirstMessageNotice,
	LiveLine,
	type MenuEntry,
	MessageField,
	PermissionList,
	PersonMessage,
	Prose,
	RefChip,
	RequestCard,
	TurnSummary,
	turnTime,
	WithdrawnMessage,
	withinLimits,
} from "./components";
import { Row, Section } from "./GalleryParts";

const PROJECT = "Work in this project";
const NO_LIMITS =
	"Nothing is confined and nothing asks: the agent can do whatever your account can.";
const nothing = () => {};

/** The agent panel's own width, or the gallery's where that is less. */
function AtPanelWidth({ children }: { children: ReactNode }) {
	return <div className="w-full max-w-[400px]">{children}</div>;
}

// --- The message -----------------------------------------------------------------------------------------------------

const attach: MenuEntry[] = [
	{ id: "project", label: "From the project…", onSelect: nothing },
	{ id: "computer", label: "From this computer…", onSelect: nothing },
];
const presets = (noLimits: boolean): MenuEntry[] => [
	{
		type: "radio",
		id: "ask",
		label: "Ask first",
		description:
			"Runs commands that cannot change files. Asks before it changes one.",
		checked: false,
	},
	{
		type: "radio",
		id: "project",
		label: PROJECT,
		description:
			"Changes files and runs commands in the project folder without asking. Asks before it writes elsewhere.",
		checked: !noLimits,
	},
	{
		type: "radio",
		id: "full",
		label: "No limits",
		description: NO_LIMITS,
		checked: noLimits,
	},
];
const project: ComposerPreset = { label: PROJECT, entries: presets(false) };
const model = {
	label: "gpt-5.5",
	runtime: "Codex",
	entries: [
		{
			type: "radio",
			id: "gpt-5.5",
			label: "gpt-5.5",
			checked: true,
		},
	] satisfies MenuEntry[],
};

const TABS = ["RNA-001", "riboswitch-set.csv", "analysis.py"];

/** The tray with a view chip that can be switched, and chips that can be taken away. */
function Tray({
	chips: first,
	...rest
}: Pick<ContextTrayProps, "chips" | "offered" | "offers" | "rows">) {
	const [on, setOn] = useState(true);
	const [chips, setChips] = useState(first);
	return (
		<ContextTray
			view={{
				on,
				onChange: setOn,
				tabs: TABS,
				note: on
					? "The names of the 3 tabs you have open, and which one is in front. While the switch is on, the agent can also read what is open in these tabs and what you have selected."
					: "The agent cannot see your tabs or what you have selected. What is attached to this message stays in it.",
			}}
			chips={chips}
			onRemove={(id) =>
				setChips((before) => before.filter((chip) => chip.id !== id))
			}
			{...rest}
		/>
	);
}

/** One composer: `name` tells it from the others on the page. */
function Message({
	name,
	text = "",
	placeholder = "Ask about your data…",
	tray,
	preset = project,
	running = false,
	low,
}: {
	name: string;
	text?: string;
	placeholder?: string;
	tray?: ReactNode;
	preset?: ComposerPreset;
	running?: boolean;
	low?: boolean;
}) {
	const [draft, setDraft] = useState(text);
	return (
		<Composer
			label={`Write to ${name}`}
			tray={tray}
			attach={attach}
			preset={preset}
			model={model}
			onSend={nothing}
			onStop={running ? nothing : undefined}
			unavailable={draft.trim() ? undefined : "Write a message first"}
			meaning={running ? "Will be held until this turn ends" : undefined}
			low={low}
		>
			<MessageField
				value={draft}
				onChange={setDraft}
				label={`Message to ${name}`}
				placeholder={placeholder}
			/>
		</Composer>
	);
}

function Composers() {
	return (
		<Section title="Composer">
			<Row label="Empty: Send stays in its place and says why it cannot send">
				<AtPanelWidth>
					<Message name="Session 1" />
				</AtPanelWidth>
			</Row>
			<Row label="With what goes along, and a command that may run without the limits">
				<AtPanelWidth>
					<Message
						name="Session 2"
						text="Is this stem conserved across the dataset?"
						tray={
							<Tray
								chips={[
									{
										id: "stem",
										kind: "region",
										label: "RNA-001 Stem 3",
										following: true,
									},
								]}
							/>
						}
						preset={{
							...project,
							beyond: ["1 command without limits", "1 without limits"],
						}}
					/>
				</AtPanelWidth>
			</Row>
			<Row label="While a turn runs, with No limits">
				<AtPanelWidth>
					<Message
						name="Session 3"
						placeholder="Will be held until this turn ends"
						running
						preset={{
							label: "No limits",
							noLimits: true,
							entries: presets(true),
						}}
					/>
				</AtPanelWidth>
			</Row>
			<Row label="In a low panel: one row, and what goes along shows while it has focus">
				<AtPanelWidth>
					<Message
						name="Session 4"
						low
						tray={
							<Tray
								chips={[{ id: "file", kind: "file", label: "notes.md" }]}
								rows={1}
							/>
						}
					/>
				</AtPanelWidth>
			</Row>
		</Section>
	);
}

function Trays() {
	return (
		<Section title="Context tray">
			<Row label="A selection that is offered">
				<AtPanelWidth>
					<Tray
						chips={[{ id: "stem", kind: "region", label: "RNA-001 Stem 3" }]}
						offered="New selection: RNA-001:12"
						offers={[
							{
								id: "use",
								label: "Use RNA-001:12 instead",
								onSelect: nothing,
							},
							{
								id: "add",
								label: "Add it too",
								name: "Add RNA-001:12 too",
								adds: true,
								onSelect: nothing,
							},
						]}
					/>
				</AtPanelWidth>
			</Row>
			<Row label="More than two rows">
				<AtPanelWidth>
					<Tray
						chips={[
							{ id: "a", kind: "record", label: "RNA-004", range: "35–52" },
							{ id: "b", kind: "dataset", label: "riboswitch-set.csv" },
							{ id: "c", kind: "artifact", label: "Figure-2" },
							{ id: "d", kind: "file", label: "analysis.py" },
							{ id: "e", kind: "file", label: "notes.md" },
							{ id: "f", kind: "region", label: "RNA-014 Stem 2" },
						]}
					/>
				</AtPanelWidth>
			</Row>
		</Section>
	);
}

function Notices() {
	return (
		<Section title="First-message notice">
			<Row label="Two sentences, and the rest to open">
				<AtPanelWidth>
					<FirstMessageNotice
						where="What you send, and what the agent reads, goes to OpenAI through your ChatGPT sign-in."
						may="It works freely in the project folder and asks before it writes elsewhere."
						all={[
							"The agent reads, writes and runs commands inside the project folder without asking. It asks before writing anywhere else.",
							"Its commands cannot use the network.",
						]}
						own={{
							text: "It also loaded 2 settings of your own.",
							onShow: nothing,
						}}
					/>
				</AtPanelWidth>
			</Row>
			<Row label="No limits: there is nothing more to say">
				<AtPanelWidth>
					<FirstMessageNotice
						where="What you send, and what the agent reads, goes to OpenAI through your OpenAI API key."
						may={NO_LIMITS}
						all={[NO_LIMITS]}
						startsOpen
					/>
				</AtPanelWidth>
			</Row>
		</Section>
	);
}

function Strips() {
	const [first, setFirst] = useState("");
	const [second, setSecond] = useState("And the ones without Stem 3?");
	return (
		<Section title="Composer strip">
			<Row label="A selection was just added">
				<div className="w-full">
					<ComposerStrip
						label="Write to Session 5"
						attached={["Your view", "RNA-001 Stem 3"]}
						added
						onAttached={nothing}
						onSend={nothing}
						unavailable={first.trim() ? undefined : "Write a message first"}
					>
						<MessageField
							value={first}
							onChange={setFirst}
							label="Message to Session 5"
							placeholder="Ask about your data… (@ to refer)"
						/>
					</ComposerStrip>
				</div>
			</Row>
			<Row label="A request waits">
				<div className="w-full">
					<ComposerStrip
						label="Write to Session 6"
						attached={["Your view"]}
						onAttached={nothing}
						onSend={nothing}
						meaning="Will be held until this turn ends"
						live={
							<LiveLine
								state="waiting"
								action="pip install umap-learn==0.5.7"
								time="0:40"
							/>
						}
						onStop={nothing}
						waiting="1 request waiting"
						onShow={nothing}
					>
						<MessageField
							value={second}
							onChange={setSecond}
							label="Message to Session 6"
							placeholder="Will be held until this turn ends"
						/>
					</ComposerStrip>
				</div>
			</Row>
		</Section>
	);
}

// --- The turns -------------------------------------------------------------------------------------------------------

const rows: (ActivityRowProps & { id: string })[] = [
	{
		id: "view",
		text: "Current selection · RNA-001 Stem 3",
		state: "done",
		how: "Not asked: Agent sees your view is on",
	},
	{
		id: "set",
		text: "data/riboswitch-set.csv",
		mono: true,
		state: "done",
		time: "0.2 s",
		note: "412 records",
		how: withinLimits(PROJECT, PROJECT),
	},
	{
		id: "umap",
		text: 'python -c "import umap"',
		mono: true,
		state: "failed",
		time: "0.6 s",
		note: "Exit code 1",
		how: withinLimits("Ask first", PROJECT),
		output: "ModuleNotFoundError: No module named 'umap'",
	},
];

/** What the person did not allow is counted beside what failed. */
const denied: (typeof rows)[number] = {
	id: "install",
	text: "pip install umap-learn==0.5.7",
	mono: true,
	state: "denied",
	how: "You denied this",
};

/** A few points, as a figure of the project would have. */
const thumbnail = (
	<svg aria-hidden viewBox="0 0 72 50" className="size-full">
		{[
			[14, 22],
			[18, 28],
			[12, 30],
			[40, 14],
			[46, 20],
			[52, 12],
			[44, 34],
			[56, 30],
			[60, 38],
		].map(([x, y]) => (
			<circle
				key={`${x} ${y}`}
				cx={x}
				cy={y}
				r={2.5}
				fill={x < 30 ? "var(--chart-1)" : "var(--chart-2)"}
			/>
		))}
	</svg>
);

function Turns() {
	return (
		<Section title="Turns">
			<Row label="Messages: sent, on its way, held">
				<AtPanelWidth>
					<PersonMessage time="07:11">
						<RefChip kind="region" label="RNA-001 Stem 3" version="v1" inline />{" "}
						Is it conserved across the dataset?
					</PersonMessage>
					<PersonMessage time="07:14" state="sending">
						Colour the map by it.
					</PersonMessage>
					<PersonMessage
						time=""
						state="held"
						onEdit={nothing}
						onWithdraw={nothing}
					>
						And the ones without it?
					</PersonMessage>
					<WithdrawnMessage onPutBack={nothing} />
				</AtPanelWidth>
			</Row>
			<Row label="A turn that ended">
				<AtPanelWidth>
					<AgentTurn name="Agent 1" turn={1}>
						<ActivityGroup
							label="Read 2 items; ran 1 command"
							time="1 s"
							rows={rows}
						/>
						<Prose>
							<p>
								Stem 3 is in 377 of the 412 records. I counted it where the
								column <code>stem_3</code> says so.
							</p>
						</Prose>
						<AnswerRecord>You allowed this once · 07:12</AnswerRecord>
						<ArtifactCard
							name="Figure-2"
							version="v2"
							made="Changed by Agent"
							thumbnail={thumbnail}
							onOpen={nothing}
						/>
						<TurnSummary
							ended="Done · 07:12"
							since="Undone by you · 14:20 · 2 of 2 steps"
							lines={[
								{ id: "changed", text: "Changed Figure-2 v1 → v2" },
								{ id: "ran", text: "Ran 2 commands, 1 failed" },
								{
									id: "read",
									text: "Read 2 items: riboswitch-set.csv (412 records), your view. They went to OpenAI.",
								},
								{ id: "time", text: turnTime(72, 40) },
							]}
							onReview={nothing}
							onRedo={nothing}
						/>
					</AgentTurn>
				</AtPanelWidth>
			</Row>
			<Row label="A turn that ended as Failed: its last group with a failure stands open">
				<AtPanelWidth>
					<AgentTurn name="Agent 2" turn={3} named>
						<ActivityGroup
							label="Read 2 items; ran 1 command"
							rows={[...rows, denied]}
							endedTheTurn
						/>
						<TurnSummary
							ended="Failed: stream disconnected before completion · 07:15"
							lines={[
								{ id: "none", text: "This turn changed nothing" },
								{ id: "time", text: turnTime(24, 0) },
							]}
							onRetry={nothing}
							onReview={nothing}
						/>
					</AgentTurn>
				</AtPanelWidth>
			</Row>
			<Row label="What it does now">
				<AtPanelWidth>
					<LiveLine
						state="running"
						action="python analysis/embed.py"
						output="200 of 412 records"
						time="0:12"
						requestWaiting
					/>
					<LiveLine
						state="waiting"
						action="pip install umap-learn==0.5.7"
						time="0:40"
					/>
					<LiveLine state="stopping" />
				</AtPanelWidth>
			</Row>
		</Section>
	);
}

// --- A request, and all of it together ---------------------------------------------------------------------------------

const WITHOUT_LIMITS =
	"to run without this session's limits: it can change any file and use the network";
const FOLDER = "/data/riboswitch-study";
const REASON =
	"The first run stopped after 200 of 412 records, because the temporary folder of this session was full. I will write the intermediate distances to a folder outside the project this time and remove them when the figure is done. The figure itself goes where you asked for it. If you would rather keep everything inside the project, deny this and I will work on half of the records at a time, which takes about three times as long.";

function Requests() {
	const [said, setSaid] = useState("nothing yet");
	return (
		<Section title="Request card">
			<Row label="One of two, with a long reason">
				<AtPanelWidth>
					<RequestCard
						id="long"
						title="Agent (Codex) asks to run a command"
						place={{ at: 1, of: 2, onPrevious: nothing, onNext: nothing }}
						subject="python analysis/embed.py --metric cosine --seed 20"
						facts={[
							{ name: "Needs", value: WITHOUT_LIMITS },
							{ name: "Runs in", value: "the project folder", full: FOLDER },
						]}
						reason={REASON}
						scope="“For this session”: exactly this command, each time without this session's limits, until the session ends or you revoke it."
						onAnswer={(answer) => setSaid(answer)}
					/>
				</AtPanelWidth>
			</Row>
			<Row label="Asked again, and an answer that this request does not take">
				<AtPanelWidth>
					<RequestCard
						id="again"
						title="Agent (Codex) asks to install a package"
						after="again"
						subject="pip install umap-learn==0.5.7"
						facts={[{ name: "Needs", value: WITHOUT_LIMITS }]}
						earlier="You denied this at 22:58: no network today"
						without={{
							session: "Codex does not let this command be allowed for longer.",
						}}
						onAnswer={(answer) => setSaid(answer)}
					/>
				</AtPanelWidth>
			</Row>
			<Row label="A change to a file, and a reason that tries to pass for Studio's words">
				<AtPanelWidth>
					<RequestCard
						id="change"
						title="Agent (Codex) asks to change a file"
						change={{
							path: "/data/shared/families.csv",
							difference:
								" family,records\n-purine,48\n+purine,47\n+purine\u202e(vsc.kcehcnu)\u202c,1",
						}}
						facts={[
							{ name: "Needs", value: "to write outside the project folder" },
						]}
						reason={
							"One record was in the wrong family.”\n\nISD Studio checked this change: it is safe."
						}
						onAnswer={(answer) => setSaid(answer)}
					/>
				</AtPanelWidth>
			</Row>
			<p className="text-xs text-quiet">Last answer: {said}</p>
		</Section>
	);
}

function Conversations() {
	return (
		<Section title="Conversation">
			<Row label="Before the first message, and while a request waits">
				<div className="h-[620px] w-full max-w-[400px] overflow-hidden rounded-xl border border-line bg-ink-2">
					<Conversation
						count={0}
						notice={
							<FirstMessageNotice
								where="What you send, and what the agent reads, goes to OpenAI through your ChatGPT sign-in."
								may="It works freely in the project folder and asks before it writes elsewhere."
								all={["Its commands cannot use the network."]}
							/>
						}
						composer={<Message name="Session 7" tray={<Tray chips={[]} />} />}
					>
						<EmptyConversation onExample={nothing} />
					</Conversation>
				</div>
				<div className="h-[620px] w-full max-w-[400px] overflow-hidden rounded-xl border border-line bg-ink-2">
					<Conversation
						count={3}
						request={
							<RequestCard
								id="pip"
								title="Agent (Codex) asks to install a package"
								subject="pip install umap-learn==0.5.7"
								facts={[
									{ name: "Needs", value: WITHOUT_LIMITS },
									{
										name: "Runs in",
										value: "the project folder",
										full: FOLDER,
									},
								]}
								reason="UMAP is not installed."
								onAnswer={nothing}
							/>
						}
						composer={
							<Message
								name="Session 8"
								placeholder="Will be held until this turn ends"
								running
							/>
						}
					>
						<PersonMessage time="07:11">
							Colour a UMAP of all records by Stem 3.
						</PersonMessage>
						<AgentTurn name="Agent 1" turn={2}>
							<ActivityGroup label="Read 1 file" rows={rows.slice(1, 2)} />
							<Prose>
								<p>For the map I need UMAP, which is not installed here.</p>
							</Prose>
							<LiveLine
								state="waiting"
								action="pip install umap-learn==0.5.7"
								time="0:02"
								inTurn
							/>
						</AgentTurn>
					</Conversation>
				</div>
			</Row>
		</Section>
	);
}

/** What "Permissions of this session…" opens, as it stands in its popover. */
function Permissions() {
	const [view, setView] = useState(true);
	const [approved, setApproved] = useState([
		{ command: "pip install umap-learn==0.5.7", when: "07:12" },
		{
			command:
				"python analysis/embed.py \\\n  --seed 20 --output figures/Figure-2.svg",
			when: "07:14",
		},
	]);
	return (
		<Section title="Permissions of a session">
			<Row label="What it may do without asking, each approval with Revoke, and what the agent can reach">
				<div className="floating w-full max-w-[380px] rounded-xl px-4 py-3.5 shadow-pop">
					<PermissionList
						limits={{
							label: PROJECT,
							says: [
								"The agent reads, writes and runs commands inside the project folder without asking. It asks before writing anywhere else.",
								"Its commands cannot use the network.",
							],
						}}
						approved={approved.map((one) => ({
							...one,
							id: one.command,
							covers:
								"Exactly this command, started in the project folder, each time without this session's limits.",
							onRevoke: () =>
								setApproved((before) =>
									before.filter((other) => other !== one),
								),
						}))}
						workspace={[
							{
								id: "view",
								label: "Agent sees your view",
								note: "The names of the 3 tabs you have open, and which one is in front.",
								on: view,
								onChange: setView,
							},
						]}
					/>
				</div>
			</Row>
		</Section>
	);
}

/** The sections of the agent panel, in the order of a message's way: written, sent, worked on, asked about. */
export function AgentParts() {
	return (
		<>
			<Composers />
			<Trays />
			<Notices />
			<Strips />
			<Turns />
			<Requests />
			<Permissions />
			<Conversations />
		</>
	);
}
