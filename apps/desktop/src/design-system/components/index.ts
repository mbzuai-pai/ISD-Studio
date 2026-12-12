// The shared components of version 2.0 (docs/design/design-system.md, section 6). Piece 2 of B01: references, peeks, tabs,
// menus, the confirm dialog, the marks, and the list row. Colours come from tokens only; the shell, the conversation
// components and the viewers come with their own work.

export {
	ActorGlyph,
	ActorLabel,
	actorLabel,
	actorTextClass,
	isAgentTone,
	type ShownActor,
} from "./actors";
export {
	type ConfirmContent,
	ConfirmDialog,
	type ConfirmDialogProps,
	ConfirmPanel,
} from "./ConfirmDialog";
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
	PeekCard,
	PeekCardBody,
	type PeekCardProps,
	type PeekContent,
} from "./PeekCard";
export { PortalContainerContext, usePortalContainer } from "./portal";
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
	type TabCloseRequest,
	type TabItem,
	TabStrip,
	type TabStripProps,
	tabFocusAfterClose,
	tabStripOwner,
} from "./TabStrip";
export { useDelayedFlag } from "./useDelayedFlag";
