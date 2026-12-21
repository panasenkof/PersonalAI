import type { ConversationRepository, SavedConversation } from "../src/direct-agent/conversations";
export function conversationRepository(profile: string): ConversationRepository {
  const key = "qa.chats." + profile;
  const all = (): SavedConversation[] => JSON.parse(localStorage.getItem(key) || "[]");
  return {
    // Web fixtures only. Version and SQLCipher behavior are covered by the repository suite.
    readHistorySource: async (scope,source) => {
      const row=all().find(c=>c.id===source.conversationId)?.rows.find(r=>r.id===source.rowId);
      return row && row.role===source.role && scope.canRead(profile,source.conversationId,source.rowId)
        ? {...source,text:row.text} : undefined;
    },
    load: async () => all().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    save: async c => { localStorage.setItem(key, JSON.stringify([c, ...all().filter(x => x.id !== c.id)])); },
    remove: async id => { localStorage.setItem(key, JSON.stringify(all().filter(c => c.id !== id))); },
  };
}

// Replace persistence only. Exercise the production page-order checks in the browser.
export { articleOrder } from "../src/direct-agent/conversations";
