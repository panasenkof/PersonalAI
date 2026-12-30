import * as Crypto from "expo-crypto";
import * as SecureStore from "expo-secure-store";
import { DiskError } from "./errors";

/** The owner's own Yandex OAuth app. Tokens stay in SecureStore: never in the
 * backup, the log or a model request. An app for API access cannot choose its
 * return address, so Yandex shows a code and the owner types it here. */
const AUTHORIZE = "https://oauth.yandex.ru/authorize", TOKEN = "https://oauth.yandex.ru/token";
const RETURN_PAGE = "https://oauth.yandex.ru/verification_code";
export const DISK_SCOPES = ["cloud_api:disk.read", "cloud_api:disk.app_folder"] as const;
/** Yandex keeps the code for ten minutes. */
export const CODE_LIFETIME_MS = 10 * 60_000;
/** Yandex advises to renew long-lived tokens about every three months. */
const RENEW_AFTER_MS = 90 * 24 * 60 * 60_000;
const TIMEOUT_MS = 20_000;

type Account = {
  clientId: string; deviceId: string;
  pending?: { verifier: string; startedAt: number };
  token?: { access: string; refresh?: string; obtainedAt: number; expiresAt: number; renewTriedAt?: number };
  /** Yandex refused the saved token. */
  rejected?: true;
};
export type DiskAccountState = {
  clientId: string | null; connected: boolean; waitingForCode: boolean; signInAgain: boolean;
};

const key = (profile: string) => {
  if (!/^[a-zA-Z0-9_-]{1,120}$/.test(profile)) throw new Error("invalid_local_profile");
  return "pia.yandex-disk.v1." + profile;
};
const options = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
const secret = (value: unknown): value is string => typeof value === "string" && /^[\x21-\x7e]{1,4096}$/.test(value);
const time = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0;

export function validateClientId(value: string): string {
  const clean = value.trim();
  if (!/^[a-f0-9]{32}$/i.test(clean)) throw new Error("ClientID состоит из 32 цифр и латинских букв. Скопируйте его со страницы приложения в Яндексе.");
  return clean.toLowerCase();
}
async function load(profile: string): Promise<Account | null> {
  const raw = await SecureStore.getItemAsync(key(profile));
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<Account>;
    if (!secret(v.clientId) || !secret(v.deviceId)) return null;
    const { pending, token } = v;
    return { clientId: v.clientId, deviceId: v.deviceId,
      ...(pending && secret(pending.verifier) && time(pending.startedAt) ? { pending } : {}),
      ...(token && secret(token.access) && time(token.obtainedAt) && time(token.expiresAt) ? { token } : {}),
      ...(v.rejected ? { rejected: true as const } : {}) };
  } catch { return null; }
}
const save = (profile: string, account: Account) => SecureStore.setItemAsync(key(profile), JSON.stringify(account), options);
const usable = (account: Account | null) => Boolean(account?.token && !account.rejected && account.token.expiresAt > Date.now());

export async function inspectDisk(profile: string): Promise<DiskAccountState> {
  const account = await load(profile);
  return { clientId: account?.clientId ?? null, connected: usable(account),
    waitingForCode: Boolean(account?.pending && Date.now() - account.pending.startedAt < CODE_LIFETIME_MS),
    signInAgain: Boolean(account?.token) && !usable(account) };
}

const urlSafe = (base64: string) => base64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** Returns the Yandex page to open. Another ClientID drops the earlier sign-in. */
export async function startDiskSignIn(profile: string, rawClientId: string): Promise<string> {
  const clientId = validateClientId(rawClientId);
  const known = await load(profile);
  const same = known?.clientId === clientId ? known : undefined;
  const verifier = (Crypto.randomUUID() + Crypto.randomUUID()).replace(/-/g, "");
  const challenge = urlSafe(await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, verifier,
    { encoding: Crypto.CryptoEncoding.BASE64 }));
  const account: Account = { ...(same ?? { clientId, deviceId: Crypto.randomUUID() }), pending: { verifier, startedAt: Date.now() } };
  await save(profile, account);
  return AUTHORIZE + "?" + form({ response_type: "code", client_id: clientId, redirect_uri: RETURN_PAGE,
    scope: DISK_SCOPES.join(" "), code_challenge: challenge, code_challenge_method: "S256",
    device_id: account.deviceId, device_name: "PersAI", force_confirm: "yes" });
}
const form = (fields: Record<string, string>) =>
  Object.entries(fields).map(([name, value]) => name + "=" + encodeURIComponent(value)).join("&");

type TokenReply = { ok: true; token: NonNullable<Account["token"]>; missing: string[] } | { ok: false; error: string };
async function requestToken(fields: Record<string, string>): Promise<TokenReply> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  let body: any;
  try {
    const response = await fetch(TOKEN, { method: "POST", signal: controller.signal,
      headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: form(fields) });
    body = await response.json();
    if (!response.ok) return { ok: false, error: typeof body?.error === "string" ? body.error : "" };
  } catch { throw new Error("Яндекс не ответил. Проверьте интернет и повторите."); }
  finally { clearTimeout(timer); }
  if (!secret(body?.access_token) || !Number.isFinite(body.expires_in) || body.expires_in <= 0) return { ok: false, error: "" };
  const now = Date.now();
  // Yandex names the scope only when it granted less than was asked for.
  const granted = typeof body.scope === "string" ? body.scope.split(/\s+/) : undefined;
  return { ok: true, missing: granted ? DISK_SCOPES.filter(name => !granted.includes(name)) : [],
    token: { access: body.access_token, ...(secret(body.refresh_token) ? { refresh: body.refresh_token } : {}),
      obtainedAt: now, expiresAt: now + Math.floor(body.expires_in * 1000) } };
}

export async function finishDiskSignIn(profile: string, rawCode: string): Promise<void> {
  const code = rawCode.replace(/\s/g, "");
  if (!/^\d{7}$/.test(code)) throw new Error("Код состоит из 7 цифр.");
  const account = await load(profile);
  if (!account?.pending || Date.now() - account.pending.startedAt >= CODE_LIFETIME_MS)
    throw new Error("Время на ввод кода вышло. Нажмите «Подключить» ещё раз.");
  const { clientId, deviceId, pending } = account;
  const reply = await requestToken({ grant_type: "authorization_code", code, client_id: clientId,
    code_verifier: pending.verifier, device_id: deviceId, device_name: "PersAI" });
  if (!reply.ok) throw new Error(
    reply.error === "invalid_grant" || reply.error === "bad_verification_code" ? "Код не подошёл или устарел. Получите новый." :
    reply.error === "invalid_client" || reply.error === "unauthorized_client" ? "Яндекс не принял ClientID. Проверьте приложение на странице oauth.yandex.ru." :
    "Яндекс не завершил вход. Нажмите «Подключить» ещё раз.");
  if (reply.missing.length) throw new Error("Яндекс выдал не все права. Добавьте в приложение на oauth.yandex.ru «Чтение всего Диска» и «Доступ к папке приложения на Диске», затем подключитесь снова.");
  // Another sign-in or a disconnect during the request wins.
  if ((await load(profile))?.pending?.verifier !== pending.verifier) throw new Error("Вход изменился. Нажмите «Подключить» ещё раз.");
  await save(profile, { clientId, deviceId, token: reply.token });
}

/** A renewal without the app's secret is not promised by Yandex. When it is
 * refused, the current token serves until its own end. */
async function renewed(profile: string, account: Account): Promise<Account> {
  const token = account.token!;
  const last = Math.max(token.obtainedAt, token.renewTriedAt ?? 0);
  if (!token.refresh || Date.now() - last < RENEW_AFTER_MS) return account;
  const reply = await requestToken({ grant_type: "refresh_token", refresh_token: token.refresh, client_id: account.clientId })
    .catch(() => undefined);
  if (!reply) return account;
  const next: Account = { ...account, token: reply.ok ? { ...reply.token, refresh: reply.token.refresh ?? token.refresh }
    : { ...token, renewTriedAt: Date.now() } };
  if ((await load(profile))?.token?.access !== token.access) throw new DiskError("sign_in_again");
  await save(profile, next);
  return next;
}
const renewing = new Map<string, Promise<Account>>();

export async function diskToken(profile: string): Promise<string> {
  const account = await load(profile);
  if (!account || !usable(account)) throw new DiskError("sign_in_again");
  let work = renewing.get(profile);
  if (!work) {
    work = renewed(profile, account).finally(() => renewing.delete(profile));
    renewing.set(profile, work);
  }
  return (await work).token!.access;
}
/** Only the token that was refused: a newer sign-in stays. */
export async function rejectDiskToken(profile: string, access: string): Promise<void> {
  const account = await load(profile);
  if (account?.token?.access === access) await save(profile, { ...account, rejected: true });
}
export async function clearDisk(profile: string): Promise<void> {
  await SecureStore.deleteItemAsync(key(profile));
}
