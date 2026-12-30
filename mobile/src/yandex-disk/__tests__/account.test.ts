import * as SecureStore from "expo-secure-store";
import { clearDisk, diskToken, finishDiskSignIn, inspectDisk, rejectDiskToken, startDiskSignIn, validateClientId } from "../account";
import { DiskError } from "../errors";
jest.mock("expo-secure-store", () => ({ WHEN_UNLOCKED_THIS_DEVICE_ONLY: "device-only",
  getItemAsync: jest.fn(), setItemAsync: jest.fn(), deleteItemAsync: jest.fn() }));
jest.mock("expo-crypto", () => {
  const { createHash } = require("crypto"); let n = 0;
  return { CryptoDigestAlgorithm: { SHA256: "SHA-256" }, CryptoEncoding: { BASE64: "base64" },
    randomUUID: () => "00000000-0000-4000-8000-" + String(++n).padStart(12, "0"),
    digestStringAsync: async (_: string, text: string) => createHash("sha256").update(text).digest("base64") };
});
const data = new Map<string, string>(), client = "a".repeat(32), other = "b".repeat(32), day = 86_400_000;
const post = jest.fn();
const answer = (body: object, ok = true) => post.mockResolvedValueOnce({ ok, json: async () => body });
const token = (extra = {}) => ({ access_token: "access-1", refresh_token: "refresh-1", expires_in: 365 * 86400, token_type: "bearer", ...extra });
const sent = (call = 0) => new URLSearchParams(post.mock.calls[call][1].body);
let now = 1_800_000_000_000;
beforeEach(() => {
  data.clear(); post.mockReset(); (global as any).fetch = post;
  now = 1_800_000_000_000; jest.spyOn(Date, "now").mockImplementation(() => now);
  (SecureStore.getItemAsync as jest.Mock).mockImplementation(async k => data.get(k) ?? null);
  (SecureStore.setItemAsync as jest.Mock).mockImplementation(async (k, v) => { data.set(k, v); });
  (SecureStore.deleteItemAsync as jest.Mock).mockImplementation(async k => { data.delete(k); });
});
async function connect() { await startDiskSignIn("guest", client); answer(token()); await finishDiskSignIn("guest", "123 4567"); }

test("sign-in asks only for reading and the app folder and proves itself without a secret", async () => {
  const url = new URL(await startDiskSignIn("guest", " " + client.toUpperCase() + " "));
  const q = url.searchParams;
  expect(url.origin + url.pathname).toBe("https://oauth.yandex.ru/authorize");
  expect(q.get("scope")).toBe("cloud_api:disk.read cloud_api:disk.app_folder");
  expect(q.get("code_challenge")).toMatch(/^[\w-]{43}$/);
  expect(await inspectDisk("guest")).toMatchObject({ connected: false, waitingForCode: true });
  answer(token());
  await finishDiskSignIn("guest", "  aB37cD92eF58gH  ");
  const body = sent();
  expect(body.get("code")).toBe("aB37cD92eF58gH");
  const { createHash } = require("crypto");
  expect(createHash("sha256").update(body.get("code_verifier")!).digest("base64url")).toBe(q.get("code_challenge"));
  expect(body.get("device_id")).toBe(q.get("device_id"));
  expect(body.has("client_secret")).toBe(false);
  expect(await inspectDisk("guest")).toEqual({ clientId: client, connected: true, waitingForCode: false, signInAgain: false });
  expect(await diskToken("guest")).toBe("access-1");
  expect((SecureStore.setItemAsync as jest.Mock).mock.calls.every(c => c[2].keychainAccessible === "device-only")).toBe(true);
});
test("bad input, a late or refused code and missing rights never connect", async () => {
  expect(() => validateClientId("not an id")).toThrow("ClientID");
  await startDiskSignIn("guest", client);
  await expect(finishDiskSignIn("guest", "  ")).rejects.toThrow("Введите код");
  expect(post).not.toHaveBeenCalled();
  answer({ error: "invalid_grant", error_description: "PRIVATE" }, false);
  await expect(finishDiskSignIn("guest", "123")).rejects.toThrow(/^Код не подошёл/);
  expect(sent().get("code")).toBe("123");
  answer(token({ scope: "cloud_api:disk.read" }));
  await expect(finishDiskSignIn("guest", "1234567")).rejects.toThrow("не все права");
  post.mockRejectedValueOnce(new Error("secret url"));
  await expect(finishDiskSignIn("guest", "1234567")).rejects.toThrow("Яндекс не ответил");
  now += 10 * 60_000;
  await expect(finishDiskSignIn("guest", "1234567")).rejects.toThrow("Время на ввод");
  expect(post).toHaveBeenCalledTimes(3);
  expect((await inspectDisk("guest")).connected).toBe(false);
});
test("another ClientID drops the old sign-in, the same one keeps it until the new code works", async () => {
  await connect();
  await startDiskSignIn("guest", client);
  expect(await diskToken("guest")).toBe("access-1");
  await startDiskSignIn("guest", other);
  await expect(diskToken("guest")).rejects.toMatchObject({ code: "sign_in_again" });
});
test("a sign-in finished after a disconnect saves nothing", async () => {
  await startDiskSignIn("guest", client);
  post.mockImplementationOnce(async () => { await clearDisk("guest"); return { ok: true, json: async () => token() }; });
  await expect(finishDiskSignIn("guest", "1234567")).rejects.toThrow("Вход изменился");
  expect(data.size).toBe(0);
});
test("renewal happens once for parallel calls; a refusal keeps the token until its end", async () => {
  await connect(); post.mockClear();
  now += 91 * day;
  answer({ error: "invalid_client" }, false);
  expect(await Promise.all([diskToken("guest"), diskToken("guest")])).toEqual(["access-1", "access-1"]);
  expect(await diskToken("guest")).toBe("access-1");
  expect(post).toHaveBeenCalledTimes(1);
  now += 91 * day;
  answer(token({ access_token: "access-2", refresh_token: undefined }));
  expect(await diskToken("guest")).toBe("access-2");
  now += 366 * day;
  await expect(diskToken("guest")).rejects.toBeInstanceOf(DiskError);
  expect(await inspectDisk("guest")).toMatchObject({ connected: false, signInAgain: true });
});
test("only the refused token is marked; damaged storage and other profiles are not connected", async () => {
  await connect();
  await rejectDiskToken("guest", "older");
  expect((await inspectDisk("guest")).connected).toBe(true);
  await rejectDiskToken("guest", "access-1");
  expect(await inspectDisk("guest")).toMatchObject({ connected: false, signInAgain: true });
  expect((await inspectDisk("user-2")).connected).toBe(false);
  data.set("pia.yandex-disk.v1.guest", "{broken");
  expect((await inspectDisk("guest")).clientId).toBeNull();
  await expect(inspectDisk("../x")).rejects.toThrow("invalid_local_profile");
});
