import { limited } from "./helpers";
import type { DirectAgentOptions } from "../engine";
import { validateContextCandidate } from "../conversation-context";
import { TASK_STATE_TOOL, updateTaskInterpretation } from "../task-state";
import type { ToolSpec, TurnState } from "./types";

/** One per-turn state machine for dialogue metadata and the current goal. */
export function conversationTools(options:DirectAgentOptions,turn:TurnState):{contextTool:ToolSpec;taskTool:ToolSpec}{
  // The separately consented import can classify material. A normal chat
  // only names the conversation. Even an old pin stays on the device.
  const importOnly = Boolean(options.contextOnly);
  const contextTool:ToolSpec = { definition:{name:"set_conversation_context",
      description:importOnly ? "Определить тему и существующий раздел импортируемой заметки." :
        "Предложить короткую тему диалога при первом содержательном сообщении или смене темы. Не изменяет память.",
      parameters:{type:"object",properties:{
        topic:{type:"string",minLength:2,maxLength:80,description:"Короткое содержательное название темы на языке пользователя."},
        ...(importOnly ? {sectionSlug:{type:["string","null"],description:"Разрешённый slug или null. "+
          (options.sections||[]).map(s=>s.slug+"="+(s.path||s.name)).join("; ")}} : {}),
        reason:{type:"string",minLength:2,maxLength:180,description:"Основание по сообщению или реально прочитанному вложению."},
      },required:importOnly ? ["topic","sectionSlug","reason"] : ["topic","reason"],additionalProperties:false},
    },effect:"conversation",
    ...limited(()=>Boolean(turn.contextCandidate),"conversation_context_already_proposed_this_turn"),
    execute:async args=>{
      if (!importOnly && "sectionSlug" in args) return {error:"invalid_conversation_context"};
      const checked=importOnly
        ? validateContextCandidate(args,options.sections||[],options.context)
        : validateContextCandidate({...args,sectionSlug:null},[]);
      if("error" in checked)return {error:checked.error};
      turn.contextCandidate=checked.candidate;
      return {status:"pending_conversation_commit",saved:false,topic:checked.candidate.topic,
        ...(importOnly ? {sectionSlug:checked.candidate.sectionSlug} : {}),memoryRecordChanged:false};
    },verify:r=>r.status==="pending_conversation_commit"&&r.saved===false?"state_updated":"failed" };
  const taskTool:ToolSpec = { definition: TASK_STATE_TOOL, effect: "conversation", execute: async args => {
        turn.state = { ...updateTaskInterpretation(turn.state, args), webPreference: turn.state.webPreference };
        // A question left in an older saved TaskState cannot retain a new file.
        turn.askedForClarification = turn.state.openQuestions.some(Boolean);
        turn.emit();
        return { status: "state_updated", ...(turn.protectedTurn()?{scope:"current_turn"}:{}), personalMemorySaved: false };
      }, verify: r => r.status === "state_updated" ? "state_updated" : "failed" };
  return {contextTool,taskTool};
}
