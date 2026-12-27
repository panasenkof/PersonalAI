import { limited } from "./helpers";
import { validateContextCandidate } from "../conversation-context";
import { TASK_STATE_TOOL, updateTaskInterpretation } from "../task-state";
import type { ToolSpec, TurnState } from "./types";

/** One per-turn state machine for dialogue metadata and the current goal. */
export function conversationTools(turn:TurnState):{contextTool:ToolSpec;taskTool:ToolSpec}{
  const contextTool:ToolSpec = { definition:{name:"set_conversation_context",
      description:"Предложить короткую тему диалога при первом содержательном сообщении или смене темы. Не изменяет память.",
      parameters:{type:"object",properties:{
        topic:{type:"string",minLength:2,maxLength:80,description:"Короткое содержательное название темы на языке пользователя."},
        reason:{type:"string",minLength:2,maxLength:180,description:"Основание по сообщению или реально прочитанному вложению."},
      },required:["topic","reason"],additionalProperties:false},
    },effect:"conversation",
    ...limited(()=>Boolean(turn.contextCandidate),"conversation_context_already_proposed_this_turn"),
    execute:async args=>{
      if ("sectionSlug" in args) return {error:"invalid_conversation_context"};
      const checked=validateContextCandidate({...args,sectionSlug:null},[]);
      if("error" in checked)return {error:checked.error};
      turn.contextCandidate=checked.candidate;
      return {status:"pending_conversation_commit",saved:false,topic:checked.candidate.topic,memoryRecordChanged:false};
    },verify:r=>r.status==="pending_conversation_commit"&&r.saved===false?"state_updated":"failed" };
  const taskTool:ToolSpec = { definition: TASK_STATE_TOOL, effect: "conversation", execute: async args => {
        turn.state = updateTaskInterpretation(turn.state, args);
        turn.emit();
        return { status: "state_updated", ...(turn.protectedTurn()?{scope:"current_turn"}:{}), personalMemorySaved: false };
      }, verify: r => r.status === "state_updated" ? "state_updated" : "failed" };
  return {contextTool,taskTool};
}
