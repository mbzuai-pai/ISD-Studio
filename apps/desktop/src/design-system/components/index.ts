// The shared components of version 2.0 (docs/design/design-system.md, section 6). Piece 2 of B01: references, peeks, tabs,
// menus, the confirm dialog, the marks, and the list row. Colours come from tokens only; the shell, the conversation
// components and the viewers come with their own work.

export {
	AgentText,
	agentWords,
	firstLine,
	hiddenIn,
	inOneParagraph,
	mayHideAPart,
	signsOfRequest,
} from "./AgentText";
export { useAnnouncer } from "./Announcer";
export { AnswerRecord, type AnswerRecordProps } from "./AnswerRecord";
export {
	ActorGlyph,
	ActorLabel,
	actorLabel,
	actorTextClass,
	agentName,
	isAgentTone,
	type ShownActor,
	type ShownSession,
} from "./actors";
export { SETTLES } from "./answerGuard";
export { WITH_AFTER, WITH_BEFORE } from "./beside";
export {
	type LooksUp,
	LooksUpContext,
	looksUpWith,
	Referred,
} from "./Cited";
export {
	Composer,
	type ComposerLine,
	type ComposerPreset,
	type ComposerProps,
	ComposerStrip,
	type ComposerStripProps,
	FirstMessageNotice,
	type FirstMessageNoticeProps,
	MessageField,
	type MessageFieldProps,
	MissingNotice,
	type MissingNoticeProps,
	type SendKey,
	sends,
	WRITE_FIRST,
} from "./Composer";
export {
	type ConfirmContent,
	ConfirmDialog,
	type ConfirmDialogProps,
	ConfirmPanel,
} from "./ConfirmDialog";
export {
	ContextTray,
	type ContextTrayProps,
	type Offer,
	type Offered,
	ViewChip,
	type ViewChipProps,
} from "./ContextTray";
export { Conversation, type ConversationProps } from "./Conversation";
export type { Cited } from "./citing";
export {
	KindIcon,
	kindInfo,
	kindWord,
	type ResourceKind,
	resourceKinds,
	type ShownKind,
	shownKind,
} from "./kinds";
export {
	ListRow,
	type ListRowProps,
	ListRows,
	type ListRowsProps,
} from "./ListRow";
export {
	approvalsEnd,
	approvalsEnded,
	type Exceptions,
	type LimitsId,
	type LimitsInForce,
	limitsInForce,
} from "./limitsInForce";
export {
	ContextMenu,
	type ContextMenuProps,
	DropdownMenu,
	type DropdownMenuProps,
	type MenuEntry,
	type MenuStateProps,
	type MenuStatus,
} from "./Menu";
export {
	type ChangeVerb,
	changedTitle,
	changeName,
	ErrorLine,
	HighlightBadge,
	hasUnseenMark,
	LoadingWord,
	pointsHere,
	UnseenMark,
	unseenName,
	unseenWord,
} from "./marks";
export {
<<<<<<< origin/main
=======
	isNameOf,
>>>>>>> 93b63ef216ccdb0a2df269357e820b505a03b378
	labelOf,
	type Mention,
	mentionsIn,
	type Referable,
	spokenOf,
} from "./mentions";
export type { MessageEdit } from "./messageEdit";
export {
	PeekCard,
	PeekCardBody,
	type PeekCardProps,
	type PeekContent,
} from "./PeekCard";
export {
	PermissionList,
	type PermissionListProps,
	PermissionPopover,
	type SessionApproval,
} from "./Permissions";
export {
	controlOf,
	PortalContainerContext,
	usePortalContainer,
} from "./portal";
export {
	pairText,
	RefChip,
	type RefChipProps,
	RefChipTray,
	type RefChipTrayProps,
	type RefState,
	rangeText,
	refConsequence,
	refLabel,
	refPeekNote,
	refStateText,
	refUnreadable,
} from "./RefChip";
export {
	type FileChange,
	linesIn,
	type RequestAnswer,
	RequestCard,
	type RequestCardProps,
} from "./RequestCard";
export { Switch, type SwitchProps } from "./Switch";
export { allSaid, sourceSaid } from "./saying";
export {
	type TabCloseRequest,
	type TabItem,
	TabStrip,
	type TabStripProps,
	tabFocusAfterClose,
	tabStripOwner,
} from "./TabStrip";
export {
	ActivityGroup,
	type ActivityGroupProps,
	ActivityRow,
	type ActivityRowProps,
	type ActivityState,
	AgentTurn,
	type AgentTurnProps,
	ArtifactCard,
	type ArtifactCardProps,
	EmptyConversation,
	LiveLine,
	type LiveLineProps,
	lastWrong,
	MessageFromRecord,
	type MessageFromRecordProps,
	PersonMessage,
	type PersonMessageProps,
	Prose,
	TurnNote,
	TurnSummary,
	type TurnSummaryProps,
	WithdrawnMessage,
	withinLimits,
} from "./Turns";
export {
	namedOf,
	type ToldBefore,
	type TurnRecord,
	turnLines,
	turnTime,
} from "./turnLines";
export { useDelayedFlag } from "./useDelayedFlag";
export type { Found, Refers } from "./useReferring";
