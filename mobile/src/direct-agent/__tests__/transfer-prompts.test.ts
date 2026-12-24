import * as SecureStore from "expo-secure-store";

const mockVault = new Map<string, string>();
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async (key: string) => mockVault.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => { mockVault.set(key, value); }),
}));
const KEY = "pia.agent.transfer-prompts.v1.guest";
let api: typeof import("../transfer-prompts");
beforeEach(() => { jest.clearAllMocks(); mockVault.clear(); jest.isolateModules(() => { api = require("../transfer-prompts"); }); });

test("asks before everything until another choice is saved, separately per profile", async () => {
  expect(api.needsTransferPrompt("guest", "web")).toBe(true);
  expect(await api.loadTransferPrompts("guest")).toBe("all");
  await api.saveTransferPrompts("guest", "sensitive");
  expect([api.needsTransferPrompt("guest", "photo"), api.needsTransferPrompt("guest", "web")]).toEqual([true, false]);
  await api.saveTransferPrompts("guest", "none");
  expect([api.needsTransferPrompt("guest", "photo"), api.needsTransferPrompt("guest", "web")]).toEqual([false, false]);
  expect(await api.loadTransferPrompts("other")).toBe("all");
  expect(api.needsTransferPrompt("other", "web")).toBe(true);
});
test("the sensitive mode asks before originals, documents and the inbox, not before excerpts or local reading", async () => {
  await api.saveTransferPrompts("guest", "sensitive");
  const asks = (["photo", "audio", "document", "original", "inbox", "web", "section", "reading"] as const)
    .filter(kind => api.needsTransferPrompt("guest", kind));
  expect(asks).toEqual(["photo", "audio", "document", "original", "inbox"]);
});
test("reads the saved choice after a restart", async () => {
  mockVault.set(KEY, "none");
  expect(api.needsTransferPrompt("guest", "photo")).toBe(true);
  expect(await api.loadTransferPrompts("guest")).toBe("none");
  expect(api.needsTransferPrompt("guest", "photo")).toBe(false);
});
test("an unknown or unreadable value asks, and a read failure is retried", async () => {
  mockVault.set(KEY, "everything");
  expect(await api.loadTransferPrompts("guest")).toBe("all");
  mockVault.set("pia.agent.transfer-prompts.v1.other", "none");
  (SecureStore.getItemAsync as jest.Mock).mockRejectedValueOnce(new Error("keystore"));
  expect(await api.loadTransferPrompts("other")).toBe("all");
  expect(await api.loadTransferPrompts("other")).toBe("none");
});
test("a failed write keeps asking for the rest of the session", async () => {
  await api.saveTransferPrompts("guest", "none");
  (SecureStore.setItemAsync as jest.Mock).mockRejectedValueOnce(new Error("full"));
  await expect(api.saveTransferPrompts("guest", "sensitive")).rejects.toThrow("full");
  expect(await api.loadTransferPrompts("guest")).toBe("all");
});
