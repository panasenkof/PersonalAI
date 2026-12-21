import type { ToolOutcome } from "../task-state";

export type ToolDefinition = { name: string; description: string; parameters: object };
export type ToolAvailability="available"|"consent"|"unavailable"|"forbidden"|"exhausted"|"declined";
export type ToolSpec = {
  availability?: (remaining:number)=>ToolAvailability;
  unavailable?: ()=>Record<string,unknown>;
  definition: ToolDefinition;
  /** Optional tool-specific prompt instruction; does not alter advertised JSON tool schema. */
  guidance?: string;
  effect: "read" | "proposal" | "conversation";
  execute(args: Record<string, unknown>): Promise<Record<string, unknown>>;
  verify(result: Record<string, unknown>): ToolOutcome | "state_updated";
};

/** ARCH-2: one isolated state per createToolCatalog invocation; all mutable
 * counters, proposals, source handles and model workspace live here.
 */
export type TurnState = ReturnType<typeof import("./turn-state").createTurnState>;
