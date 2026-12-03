import { createContext, useContext } from "react";
export const ChatTaskNumber = createContext<number | null>(null);
export function useTaskLabel(role: string, orchestrator = false) {
  const number = useContext(ChatTaskNumber);
  if (number === null) return null;
  return orchestrator ? `#Tarea ${number}` : `@Tarea ${number} · ${role}`;
}
