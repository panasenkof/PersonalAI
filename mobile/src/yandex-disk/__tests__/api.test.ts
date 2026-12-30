import { fetch as nativeFetch } from "expo/fetch";
import { downloadFromDisk, listDisk, type DiskItem } from "../api";
import { rejectDiskToken } from "../account";
jest.mock("expo/fetch", () => ({ fetch: jest.fn() }));
jest.mock("expo-file-system", () => ({ File: class {}, FileMode: { WriteOnly: "w" } }));
jest.mock("../account", () => ({ diskToken: jest.fn(async () => "TOKEN"), rejectDiskToken: jest.fn(async () => {}) }));
const http = nativeFetch as unknown as jest.Mock;
const json = (body: object, status = 200) => ({ ok: status < 400, status, json: async () => body });
const raw = (n: number, extra = {}) => ({ name: "f" + n, path: "disk:/f" + n, type: "file", size: 3, ...extra });
const bytes = (chunks: number[][], status = 200, headers = {}) => {
  const queue = chunks.map(c => new Uint8Array(c));
  return { ok: status < 300, status, headers: new Map(Object.entries(headers)), body: { cancel: async () => {},
    getReader: () => ({ read: async () => queue.length ? { done: false, value: queue.shift() } : { done: true }, cancel: async () => {} }) } };
};
function target(md5 = "aa") {
  const file = { size: 0, md5, create: jest.fn(), open: () => ({ writeBytes: (b: Uint8Array) => { file.size += b.length; }, close: jest.fn() }) };
  return file as any;
}
const file: DiskItem = { path: "disk:/Отчёт 1.pdf", name: "Отчёт 1.pdf", type: "file", size: 3, md5: "aa" };
beforeEach(() => { http.mockReset(); (rejectDiskToken as jest.Mock).mockClear(); });

test("a folder is read page by page until its total, with an encoded path", async () => {
  http.mockResolvedValueOnce(json({ _embedded: { total: 3, limit: 2, items: [raw(1), raw(2, { type: "dir" })] } }))
    .mockResolvedValueOnce(json({ _embedded: { total: 3, limit: 2, items: [raw(3), { name: "bad" }] } }));
  const found = await listDisk("guest", "disk:/Мои файлы");
  expect(found.complete).toBe(true);
  expect(found.items.map(i => [i.path, i.type])).toEqual([["disk:/f1", "file"], ["disk:/f2", "folder"], ["disk:/f3", "file"]]);
  const [url, init] = http.mock.calls[0];
  expect(new URL(url).searchParams.get("path")).toBe("disk:/Мои файлы");
  expect(url).not.toContain("TOKEN");
  expect(init.headers.Authorization).toBe("OAuth TOKEN");
  expect(new URL(http.mock.calls[1][0]).searchParams.get("offset")).toBe("2");
});
test("a smaller service page does not end the list, 10 000 files do and say so", async () => {
  http.mockImplementation(async (url: string) => {
    const offset = Number(new URL(url).searchParams.get("offset"));
    return json({ limit: 500, items: Array.from({ length: 500 }, (_, i) => raw(offset + i)) });
  });
  const found = await listDisk("guest", null);
  expect(found).toMatchObject({ complete: false });
  expect(found.items).toHaveLength(10_000);
});
test("statuses become fixed codes; 401 marks the token; 429 is repeated once", async () => {
  jest.useFakeTimers();
  try {
    http.mockResolvedValueOnce(json({}, 401));
    await expect(listDisk("guest", null)).rejects.toMatchObject({ code: "sign_in_again" });
    expect(rejectDiskToken).toHaveBeenCalledWith("guest", "TOKEN");
    http.mockResolvedValueOnce(json({ message: "PRIVATE" }, 410));
    await expect(listDisk("guest", null)).rejects.toMatchObject({ code: "disk_unavailable" });
    http.mockRejectedValueOnce(new Error("https://private"));
    await expect(listDisk("guest", null)).rejects.toMatchObject({ code: "offline" });
    http.mockResolvedValueOnce(json({}, 429)).mockResolvedValueOnce(json({ limit: 1000, items: [] }));
    const again = listDisk("guest", null);
    await jest.advanceTimersByTimeAsync(1500);
    expect((await again).items).toEqual([]);
  } finally { jest.useRealTimers(); }
});
test("the token stays with the first address and never follows a redirect", async () => {
  http.mockResolvedValueOnce(json({ href: "https://downloader.disk.yandex.ru/x" }))
    .mockResolvedValueOnce(bytes([], 302, { location: "https://s1.storage.yandex.net/y" }))
    .mockResolvedValueOnce(bytes([[1, 2], [3]]));
  await downloadFromDisk("guest", file, target(), 10);
  expect(http.mock.calls[1][1].headers.Authorization).toBe("OAuth TOKEN");
  expect(http.mock.calls[2][0]).toBe("https://s1.storage.yandex.net/y");
  expect(http.mock.calls[2][1].headers).toBeUndefined();
});
test.each(["https://evil.example/x", "http://disk.yandex.ru/x", "https://yandex.ru.evil.example/x", "https://notyandex.ru/x"])(
  "a foreign address %s gets no request", async href => {
    http.mockResolvedValueOnce(json({ href }));
    await expect(downloadFromDisk("guest", file, target(), 10)).rejects.toMatchObject({ code: "disk_unavailable" });
    expect(http).toHaveBeenCalledTimes(1);
  });
test("an oversized, shortened or changed file is refused", async () => {
  const link = json({ href: "https://downloader.disk.yandex.ru/x" });
  http.mockResolvedValueOnce(link).mockResolvedValueOnce(bytes([[1, 2, 3]]));
  await expect(downloadFromDisk("guest", file, target(), 2)).rejects.toMatchObject({ code: "too_large" });
  http.mockResolvedValueOnce(link).mockResolvedValueOnce(bytes([[1]]));
  await expect(downloadFromDisk("guest", file, target(), 9)).rejects.toMatchObject({ code: "file_changed" });
  http.mockResolvedValueOnce(link).mockResolvedValueOnce(bytes([[1, 2, 3]]));
  await expect(downloadFromDisk("guest", file, target("bb"), 9)).rejects.toMatchObject({ code: "file_changed" });
});
test("a cancelled request is a cancel, not a network failure", async () => {
  const stop = new AbortController(); stop.abort();
  await expect(listDisk("guest", null, stop.signal)).rejects.toThrow("aborted");
  expect(http).not.toHaveBeenCalled();
});
