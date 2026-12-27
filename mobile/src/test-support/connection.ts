import { newDirectConnection, type DirectConnection, type DirectProvider } from "../direct-agent/settings";

/** A filled model address for tests. The app itself starts without one. */
export const testModel = { provider: "openai-compatible" as const, baseUrl: "https://model.example/v1", model: "test-model" };
export const testConnection = (provider: DirectProvider, id: string): DirectConnection => ({
  ...newDirectConnection(provider, id), model: "test-model",
  ...(provider === "openai-compatible" ? { baseUrl: testModel.baseUrl } : {}),
});
