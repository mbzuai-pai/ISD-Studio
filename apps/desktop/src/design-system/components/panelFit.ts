// How a card in the agent panel tells the panel that it needs more room or less (`Conversation.tsx` measures and gives it).
import { createContext } from "react";

export const PanelFit = createContext<() => void>(() => {});
