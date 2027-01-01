// Generated from src/isd_agent_bridge/schema/bridge.schema.json by
// packaging/generate_agent_bridge_types.py. Do not edit: change the bridge's models, write the
// schema (python -m isd_agent_bridge.schema_export --write) and run that script. A test fails
// when this file is out of date.

import type { ResourceRef, WorkspaceView } from "../workspace-protocol/types";

/** Why an `/agent/*` route did not do what it was asked. */
export type AgentError = {
	code: "denied" | "unknown_session" | "unknown_approval" | "session_closed" | "message_id_reused" | "request_id_reused" | "delivery_unknown" | "approval_refused" | "not_held" | "broken_text" | "settings_changed" | "model_not_listed" | "refused";
	detail: string;
	record?: RequestRecord | null;
};

/**
 * The sign of a hidden part (`redact.REMOVED`) as an agent wrote it itself, in one
 * text of what a person decides on. Studio does not change it: a command runs with it.
 */
export type AgentSigns = {
	at: (string | number)[];
	count: number;
};

/**
 * An answer as it was given, written before whoever asked gets it: the record of
 * what was allowed. It does not say that they have it; `approval.resolved` does.
 */
export type ApprovalAnsweredData = {
	answers?: { [key: string]: unknown } | null;
	approval_id: string;
	granted?: { [key: string]: unknown } | null;
	message?: string | null;
	option: string;
	secret_answers?: string[] | null;
	session_approval_id?: string | null;
	source: "person" | "session-approval";
	updated_input?: { [key: string]: unknown } | null;
};

export type ApprovalOption = {
	id: string;
	label: string;
};

export type ApprovalReply = {
	answers?: { [key: string]: unknown } | null;
	approval_id: string;
	granted?: { [key: string]: unknown } | null;
	message?: string | null;
	option: string;
	scope?: "turn" | "session" | null;
	updated_input?: { [key: string]: unknown } | null;
};

/** What `detail` holds for each kind of `ApprovalRequest`. */
export type ApprovalRequestDetail = {
	command: CommandDetail;
	"file-change": FileChangeDetail;
	"mcp-elicitation": McpElicitationDetail;
	permissions: PermissionsDetail;
	tool: ToolDetail;
	"user-input": UserInputDetail;
	workspace: WorkspaceDetail;
};

export type ApprovalRequest = {
	[K in keyof ApprovalRequestDetail]: {
		approval_id: string;
		detail: ApprovalRequestDetail[K];
		item_id: string | null;
		kind: K;
		options: ApprovalOption[];
		raw: { [key: string]: unknown };
		session_id: string;
		session_scope?: SessionScope | null;
		title: string;
		turn_id: string | null;
	};
}[keyof ApprovalRequestDetail];

/**
 * A request is over. With `source` "person" or "session-approval" and `reason`
 * "answered", whoever asked has the answer. With such a source and another `reason`,
 * an answer was given and it is not known whether they got it.
 */
export type ApprovalResolvedData = {
	approval_id: string;
	option?: string | null;
	reason: "answered" | "covered" | "withdrawn" | "turn-ended" | "stopped" | "session-closed" | "service-restarted";
	session_approval_id?: string | null;
	source: "person" | "session-approval" | "policy" | "void" | "runtime";
};

export type AuthStatus = {
	error: string | null;
	how_to_sign_in: string | null;
	method: string | null;
	plan: string | null;
	raw: { [key: string]: unknown };
	sign_in_pending: string | null;
	state: "signed-in" | "signed-out" | "unknown";
	subscription: boolean | null;
};

/** What `data` holds for each kind of `BridgeEvent`. */
export type BridgeEventData = {
	"approval.answered": ApprovalAnsweredData;
	"approval.requested": ApprovalRequest;
	"approval.resolved": ApprovalResolvedData;
	"command.ended": CommandEndedData;
	"command.output": CommandOutputData;
	"command.started": CommandStartedData;
	error: ErrorData;
	"file.changed": FileChangedData;
	"input.held": InputHeldData;
	"input.refused": InputRefusedData;
	"input.sending": InputSendingData;
	"input.sent": InputSentData;
	"input.withdrawn": InputWithdrawnData;
	"message.completed": MessageCompletedData;
	"message.delta": MessageDeltaData;
	notice: NoticeData;
	"plan.updated": PlanUpdatedData;
	provider: ProviderData;
	"reasoning.completed": ReasoningCompletedData;
	"reasoning.delta": ReasoningDeltaData;
	"session.configured": SessionConfiguredData;
	"session.state": SessionStateData;
	"tool.ended": ToolEndedData;
	"tool.started": ToolStartedData;
	"tool.updated": ToolUpdatedData;
	"turn.ended": TurnEndedData;
	"turn.started": TurnStartedData;
	usage: UsageData;
};

export type BridgeEvent = {
	[K in keyof BridgeEventData]: {
		at: string;
		data: BridgeEventData[K];
		item_id: string | null;
		kind: K;
		provider: string;
		raw: { [key: string]: unknown }[];
		seq: number;
		session_id: string;
		turn_id: string | null;
	};
}[keyof BridgeEventData];

export type Capabilities = {
	approval_kinds: string[];
	cost_reported: boolean;
	features: { [key: string]: { [key: string]: unknown } };
	fork: boolean;
	full_preset: boolean;
	mid_turn_input: "steer" | "queue" | "none";
	model_listing: "runtime" | "static";
	network_allowlist: boolean;
	plan_events: boolean;
	project_preset: boolean;
	reasoning: "summary" | "full" | "none";
	sandbox: "commands-and-edits" | "commands-only" | "none";
	sign_in_methods: string[];
	studio_config_only: "full" | "partial";
	turn_diff: boolean;
};

export type CommandDetail = {
	about?: "start" | "rerun" | "input" | "sub-command" | "connection";
	actions?: unknown[] | null;
	agent_signs?: AgentSigns[] | null;
	command?: string | null;
	cwd?: string | null;
	environment?: string | null;
	network?: NetworkHost | null;
	permissions?: unknown;
	reason?: string | null;
};

export type CommandEndedData = {
	codex_process_id?: string | null;
	duration_ms?: number | null;
	ended_by?: "studio" | null;
	exit_code?: number | null;
	left_out?: number | null;
	left_out_at?: number | null;
	output?: string | null;
	partial?: boolean;
	status: string;
};

export type CommandOutputData = {
	terminal?: boolean;
	text: string;
};

export type CommandStartedData = {
	actions?: unknown[] | null;
	codex_process_id?: string | null;
	command?: string | null;
	cwd?: string | null;
	source?: string | null;
};

export type ConfigureSession = {
	model?: string | null;
	network?: "off" | "allowlist" | "on" | null;
	preset?: "read-only" | "ask" | "project" | "full" | null;
	reasoning_effort?: string | null;
};

/** This command line, in this folder, asked about in this way, and no other. */
export type CoveredCommand = {
	about: string;
	command?: string | null;
	cwd?: string | null;
	environment?: string | null;
	host?: string | null;
	permissions?: unknown;
	protocol?: string | null;
};

export type CoveredFile = {
	change: "add" | "update";
	move_to?: string | null;
	path: string;
};

/** This tool of this server, whatever its arguments. */
export type CoveredTool = {
	server: string;
	tool: string;
};

export type ErrorData = {
	code?: string | null;
	info?: unknown;
	message?: string | null;
	returncode?: number | null;
	will_retry?: boolean | null;
};

/** Studio's permission setting for a session; F02 to F04 own the UI; `project` is the default (section 7). */
export type ExecutionPolicy = {
	allowed_domains?: string[];
	extra_writable?: string[];
	network: "off" | "allowlist" | "on";
	preset: "read-only" | "ask" | "project" | "full";
};

export type FileChange = {
	diff?: string | null;
	kind?: string | null;
	move_to?: string | null;
	path?: string | null;
};

export type FileChangeDetail = {
	agent_signs?: AgentSigns[] | null;
	changes?: FileChange[] | null;
	grant_root?: string | null;
	reason?: string | null;
};

export type FileChangedData = {
	agent_signs?: AgentSigns[] | null;
	changes?: FileChange[] | null;
	diff?: string | null;
	status?: string | null;
};

export type ForkSession = {
	request_id: string;
};

/**
 * A message that waits for a turn to end, whole: what was added to it is in its
 * text and attachments, and it keeps the first message's ID.
 */
export type InputHeldData = {
	added?: string[];
	attachments?: (ReferenceAttachment | WorkspaceViewAttachment)[];
	digests?: { [key: string]: string };
	message_id: string;
	text: string;
};

/**
 * A noted message did not reach the runtime: its ID is free. Who sent it gets the
 * error, and there is nothing else to do.
 */
export type InputRefusedData = {
	message_id: string;
};

/**
 * A message that is about to be handed to the runtime, noted so that a service
 * that stops here does not send it twice (ADR 0020). What becomes of it follows:
 * `input.sent`, `input.withdrawn` or `input.refused`.
 */
export type InputSendingData = {
	added?: string[];
	attachments?: (ReferenceAttachment | WorkspaceViewAttachment)[];
	digests?: { [key: string]: string };
	message_id: string;
	text: string;
};

/** The person's message, as the runtime got it. */
export type InputSentData = {
	added?: string[];
	attachments?: (ReferenceAttachment | WorkspaceViewAttachment)[];
	digests?: { [key: string]: string };
	how: "new-turn" | "steer" | "queue";
	message_id: string;
	text: string;
};

/**
 * A message that is not known to be sent: it goes back to the composer. A held one
 * (ADR 0007), or one sent straight away whose arrival is not known (ADR 0018).
 */
export type InputWithdrawnData = {
	added?: string[];
	attachments?: (ReferenceAttachment | WorkspaceViewAttachment)[];
	digests?: { [key: string]: string };
	may_have_arrived?: boolean;
	message_id: string;
	reason: "person" | "turn-interrupted" | "turn-failed" | "send-failed" | "session-closed" | "service-restarted";
	record?: "altered" | "unchecked" | null;
	text: string;
};

/**
 * One session as the list shows it: what it was, as it was last applied. Its model
 * may be one chosen since, which no turn has had yet, and a resume after a restart
 * gives it to the runtime where the runtime lists it.
 */
export type ListedSession = {
	created_at: string;
	grants?: string[];
	mcp_servers?: { [key: string]: unknown }[];
	model?: string | null;
	named?: boolean;
	native_id: string;
	policy: { [key: string]: unknown };
	provider: string;
	run_id: string;
	runtime_version?: string | null;
	session_approvals?: { [key: string]: unknown }[];
	session_id: string;
	state: string;
	title?: string | null;
	title_without_name?: string | null;
	unused?: boolean;
	updated_at: string;
	use_runtime_config?: boolean;
};

export type McpElicitationDetail = {
	agent_signs?: AgentSigns[] | null;
	message?: string | null;
	meta?: unknown;
	mode?: string | null;
	requested_schema?: unknown;
	server?: string | null;
	tool?: string | null;
	url?: string | null;
};

export type McpServer = {
	args?: string[];
	command?: string | null;
	env?: { [key: string]: string };
	name: string;
	origin: "studio" | "user-authorised";
	required?: boolean;
	secret_env?: string[];
	transport: "stdio" | "http";
	url?: string | null;
};

export type MessageCompletedData = {
	left_out?: number | null;
	left_out_at?: number | null;
	partial?: boolean;
	phase?: string | null;
	text: string;
};

export type MessageDeltaData = {
	text: string;
};

/**
 * A message to send. `message_id` is taken once (ADR 0018): a request that got no
 * answer is safely made again as it was.
 */
export type MessageRequest = {
	after_turn?: boolean;
	attachments?: (ReferenceAttachment | WorkspaceViewAttachment)[];
	message_id: string;
	/** What the person saw that this message is worked on with. Of a message that begins a turn or is held, that is what the next turn gets; of one that joins the running turn, what that turn runs with, and where the person has stopped that turn, also what the next turn gets. A held message goes with what is chosen for the next turn by the time it goes. A field that is null is not compared, nor is one that the service does not know, such as a model that nobody named. Where one differs, the message is refused with `settings_changed`: nothing is sent, held or recorded, and the same `message_id` may be sent again. A message asked again under an ID that has gone out or is held is not compared. */
	runs_with?: RunSettings | null;
	text: string;
};

export type ModelOption = {
	default: boolean;
	id: string;
	label: string;
	raw: { [key: string]: unknown };
	reasoning_efforts: string[];
};

/** The person's name for a session; an empty one takes it back. */
export type NameSession = {
	name: string;
};

/** A host that a command tries to reach. */
export type NetworkHost = {
	host: string;
	protocol?: string | null;
};

/** `code` says which notice, and which of the other fields it has. */
export type NoticeData = {
	approval_id?: string | null;
	code: string;
	commands?: number[] | null;
	count?: number | null;
	earlier_turn?: boolean | null;
	files?: TurnFile[] | null;
	from_approval?: string | null;
	helpers?: number[] | null;
	layers?: unknown[] | null;
	left_out?: number | null;
	left_out_at?: number | null;
	left_out_events?: number | null;
	looked?: "all" | "part" | "none" | null;
	may_have_arrived?: boolean | null;
	mcp_loaded?: unknown;
	mcp_servers?: unknown;
	message?: string | null;
	model?: string | null;
	more_files?: number | null;
	native_id?: string | null;
	not_ended?: number[] | null;
	nothing_lost?: boolean | null;
	other_sessions?: boolean | null;
	output?: string | null;
	partial?: boolean;
	previous_native_id?: string | null;
	server?: string | null;
	session_approval_id?: string | null;
	status?: string | null;
	studio_config_only?: string | null;
	text?: string | null;
	unconfirmed?: string[] | null;
	withheld?: unknown;
};

export type PermissionsDetail = {
	agent_signs?: AgentSigns[] | null;
	cwd?: string | null;
	permissions?: unknown;
	reason?: string | null;
};

export type PlanStep = {
	status: "pending" | "in-progress" | "completed";
	step: string;
};

export type PlanUpdatedData = {
	explanation?: string | null;
	steps?: PlanStep[] | null;
	text?: string | null;
};

/** :class:`~isd_agent_bridge.interface.AuthStatus` without the runtime's answer. */
export type ProviderAuth = {
	error: string | null;
	how_to_sign_in: string | null;
	method: string | null;
	plan: string | null;
	sign_in_pending: string | null;
	state: "signed-in" | "signed-out" | "unknown";
	subscription: boolean | null;
};

export type ProviderData = {
	item_type?: string | null;
	method?: string | null;
};

/** A model that a session can be started with. */
export type ProviderModel = {
	default: boolean;
	id: string;
	label: string;
	reasoning_efforts: string[];
};

/**
 * What one runtime offers before there is a session of it. A part that cannot be had
 * is None, and `problems` says why, under the part's name.
 */
export type ProviderOffer = {
	auth: ProviderAuth | null;
	capabilities: Capabilities | null;
	models: ProviderModel[] | null;
	problems: { [key: string]: string };
	provider: string;
	status: RuntimeStatus | null;
	/** The version of the runtime to install: the newest that Studio was tested with. None where Studio holds it to no range. */
	tested_version: string | null;
};

export type RateLimit = {
	resets_at?: string | null;
	used_percent?: number | null;
	window: string;
	window_minutes?: number | null;
};

export type ReasoningCompletedData = {
	content?: string[];
	content_left_out_at?: number | null;
	left_out?: number | null;
	left_out_at?: number | null;
	partial?: boolean;
	summary?: string[];
	summary_left_out_at?: number | null;
};

export type ReasoningDeltaData = {
	index?: number | null;
	part?: "summary" | "content" | null;
	text: string;
};

export type ReferenceAttachment = {
	ref: ResourceRef;
	span?: [number, number] | null;
	type: "reference";
};

/** `ApprovalReply` without the request's ID, which the path names. */
export type ReplyRequest = {
	answers?: { [key: string]: unknown } | null;
	granted?: { [key: string]: unknown } | null;
	message?: string | null;
	option: string;
	scope?: "turn" | "session" | null;
	updated_input?: { [key: string]: unknown } | null;
};

/** A request and where it stands: what an answer to it gets back. */
export type RequestRecord = {
	ended_at?: string | null;
	option?: string | null;
	reason?: "answered" | "covered" | "withdrawn" | "turn-ended" | "stopped" | "session-closed" | "service-restarted" | null;
	request: ApprovalRequest;
	state: "waiting" | "sending" | "ended";
};

export type ResumeSession = {
	request_id: string;
};

/**
 * The limits and the model of a session's turns. None: not known, which for the
 * model and the effort is also where nobody chose one and no turn has named it.
 */
export type RunSettings = {
	model?: string | null;
	network?: "off" | "allowlist" | "on" | null;
	preset?: "read-only" | "ask" | "project" | "full" | null;
	reasoning_effort?: string | null;
};

export type RuntimeStatus = {
	executable: string | null;
	installed: boolean;
	problems: string[];
	provider: string;
	supported: boolean;
	version: string | null;
};

export type Sent = {
	turn_id: string | null;
};

/** An "allow for this session" answer, kept by the bridge. Not one of ADR 0003's session grants. */
export type SessionApproval = {
	from_approval: string;
	given_at: string;
	kind: "command" | "file-change" | "permissions" | "tool" | "mcp-elicitation" | "user-input" | "workspace";
	rule: { [key: string]: unknown };
	session_approval_id: string;
	suspended_by?: string | null;
};

/** A change of model, effort or policy: requested, then in force from a turn on. */
export type SessionConfiguredData = {
	model?: string | null;
	network?: "off" | "allowlist" | "on" | null;
	preset?: "read-only" | "ask" | "project" | "full" | null;
	reasoning_effort?: string | null;
	status: "pending" | "applied";
};

export type SessionInfo = {
	created_at: string;
	native_id: string;
	project: ResourceRef;
	provider: string;
	resumable: boolean;
	run_id: string;
	session_id: string;
	state: "starting" | "idle" | "running" | "awaiting-approval" | "closed" | "failed";
	title: string | null;
	updated_at: string;
};

/** What `items` holds for each kind of `SessionScope`. */
export type SessionScopeItems = {
	command: CoveredCommand[];
	"file-change": CoveredFile[];
	tool: CoveredTool[];
};

/**
 * What "allow for this session" would cover: the data that the bridge's rule
 * matches, and nothing else is covered (ADR 0017). `payloads.SCOPE_ITEMS` says what
 * `items` holds for each `kind`; a kind that the reader does not know is not
 * applied.
 */
export type SessionScope = {
	[K in keyof SessionScopeItems]: {
		items: SessionScopeItems[K];
		kind: K;
	};
}[keyof SessionScopeItems];

/**
 * What a session runs with. A change applies from the next turn (ADR 0002,
 * section 9), so there may be two. A session that does not run has no next turn:
 * `now` is then what it goes on with when it is opened again. Its preset and network
 * are those that opening it gives. Its model and effort are those chosen last, which
 * resuming it gives to the runtime, unless the runtime does not list them. One
 * whose runtime failed and that has not ended has a next turn: its next message starts
 * the runtime again.
 */
export type SessionSettings = {
	next?: RunSettings | null;
	now: RunSettings;
};

export type SessionSpec = {
	instructions?: string | null;
	mcp_servers: McpServer[];
	model?: string | null;
	policy: ExecutionPolicy;
	project: ResourceRef;
	provider_options?: { [key: string]: unknown };
	reasoning_effort?: string | null;
	skill_folders?: string[];
	use_runtime_config?: boolean;
	working_directory: string;
};

export type SessionStateData = {
	state: "starting" | "idle" | "running" | "awaiting-approval" | "closed" | "failed";
};

/**
 * A session, what its runtime can do, which the composer asks before typing, and
 * what it runs with.
 */
export type SessionView = {
	capabilities: Capabilities;
	info: SessionInfo;
	/** Where the past ends: the number of the last event that a stream of the session had to give when this view was made, 0 where it had none. A stream from the start, opened after this answer, has told the past once it has given this number or a higher one, or has ended. The pieces of an item that has ended are not told again; its end is. An event that had its number and still waited for the disk counts as news: for a moment this number may be low, and it is never high. */
	last_seq: number;
	settings: SessionSettings;
};

export type StartSession = {
	model?: string | null;
	network?: "off" | "allowlist" | "on" | null;
	preset?: "read-only" | "ask" | "project" | "full" | null;
	provider: string;
	reasoning_effort?: string | null;
	request_id: string;
};

/**
 * The data of the stream's `end`: nothing more comes of this session, so the
 * client does not connect again.
 */
export type StreamEnd = {
	state: string;
};

/**
 * The data of the stream's `reset`: the client has a number that the session
 * never gave. It drops what it has and reads from 0.
 */
export type StreamReset = {
	after: number;
	last: number;
};

export type TokenCounts = {
	cache_write_input?: number | null;
	cached_input?: number | null;
	input?: number | null;
	output?: number | null;
	reasoning?: number | null;
	total?: number | null;
};

export type TokenUsage = {
	context_window?: number | null;
	last?: TokenCounts | null;
	total?: TokenCounts | null;
};

export type ToolDetail = {
	agent_signs?: AgentSigns[] | null;
	arguments?: unknown;
	server?: string | null;
	tool?: string | null;
};

export type ToolEndedData = {
	duration_ms?: number | null;
	error?: unknown;
	item_type?: string | null;
	left_out?: number | null;
	left_out_at?: number | null;
	output?: string | null;
	partial?: boolean;
	result?: unknown;
	server?: string | null;
	status?: string | null;
	success?: boolean | null;
	tool?: string | null;
};

export type ToolStartedData = {
	arguments?: unknown;
	item_type?: string | null;
	query?: string | null;
	server?: string | null;
	tool: string;
};

/** What a tool says while it runs: progress, which the end of the call replaces. */
export type ToolUpdatedData = {
	text?: string | null;
};

export type TurnEndedData = {
	error?: string | null;
	error_info?: unknown;
	forced_shutdown?: boolean | null;
	status: "completed" | "interrupted" | "failed";
	stopped_by?: "person" | null;
};

/** A file of the project folder that changed while a turn ran (ADR 0021). */
export type TurnFile = {
	new?: boolean | null;
	path: string;
	ref: string;
};

/** What the turn runs with. */
export type TurnStartedData = {
	model?: string | null;
	network?: "off" | "allowlist" | "on" | null;
	preset?: "read-only" | "ask" | "project" | "full" | null;
	reasoning_effort?: string | null;
};

export type UsageData = {
	cost_usd?: number | null;
	rate_limits?: RateLimit[] | null;
	tokens?: TokenUsage | null;
};

export type UserInputDetail = {
	agent_signs?: AgentSigns[] | null;
	blocking?: boolean;
	questions?: unknown[] | null;
};

export type UserTurn = {
	attachments?: (ReferenceAttachment | WorkspaceViewAttachment)[];
	message_id: string;
	text: string;
};

/** A start to take back, by the `request_id` it was asked under. */
export type WithdrawStart = {
	request_id: string;
};

/** What became of a start that was taken back. */
export type Withdrawn = {
	kept?: boolean;
	session_id?: string | null;
};

/** What the workspace service asks about (ADR 0003's `authorize`). */
export type WorkspaceDetail = {
	agent_signs?: AgentSigns[] | null;
	command?: unknown;
	reason?: string | null;
	targets?: unknown[];
};

export type WorkspaceViewAttachment = {
	type: "workspace-view";
	view: WorkspaceView;
};

/** The kinds of `BridgeEvent` that this file has; a newer service may send others. */
export const EVENT_KINDS: ReadonlySet<string> = new Set([
	"approval.answered",
	"approval.requested",
	"approval.resolved",
	"command.ended",
	"command.output",
	"command.started",
	"error",
	"file.changed",
	"input.held",
	"input.refused",
	"input.sending",
	"input.sent",
	"input.withdrawn",
	"message.completed",
	"message.delta",
	"notice",
	"plan.updated",
	"provider",
	"reasoning.completed",
	"reasoning.delta",
	"session.configured",
	"session.state",
	"tool.ended",
	"tool.started",
	"tool.updated",
	"turn.ended",
	"turn.started",
	"usage",
]);

/** The kinds of `ApprovalRequest` that this file has; a newer service may send others. */
export const REQUEST_KINDS: ReadonlySet<string> = new Set([
	"command",
	"file-change",
	"mcp-elicitation",
	"permissions",
	"tool",
	"user-input",
	"workspace",
]);

/** The kinds of `SessionScope` that this file has; a newer service may send others. */
export const SCOPE_KINDS: ReadonlySet<string> = new Set([
	"command",
	"file-change",
	"tool",
]);
