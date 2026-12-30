import { createToolCatalog } from "../tool-catalog";
import type { DirectAgentOptions } from "../engine";
import type { DiskItem } from "../../yandex-disk/api";
import { DiskError } from "../../yandex-disk/errors";
import { diagnosticToolArguments, diagnosticToolResultContent } from "../tool-diagnostics";

const settings: DirectAgentOptions["settings"] = { provider: "openai-compatible", model: "m", baseUrl: "https://model.example/v1", apiKey: "k", webSearchKey: "" };
const item = (path: string, extra: Partial<DiskItem> = {}): DiskItem => ({ path: "disk:/" + path, name: path.split("/").pop()!, type: "file", size: 9, media: "document", ...extra });
const files = [item("Договор Ёлка.pdf", { modified: "2026-01-02T00:00:00Z" }), item("Архив.zip", { media: "compressed" }),
  item("Фото.jpg", { media: "image", modified: "2026-05-02T00:00:00Z" }), item("Дом", { type: "folder", media: undefined })];
const text = "А".repeat(24_000) + "конец";
function setup(open?: any) {
  const disk = { list: jest.fn(async (_: string | null) => ({ items: files, complete: true })), readable: (f: DiskItem) => !f.name.endsWith(".zip"),
    open: jest.fn<Promise<any>, [DiskItem]>(open ?? (async (f: DiskItem) => ({ allowed: () => true, file: f.media === "image" ? { id: "i", name: f.name, kind: "image", mime: "image/jpeg", data: "AA", size: 1 }
      : { id: "t", name: f.name, kind: "text", mime: "text/plain", data: text, size: 9 } }))) };
  const catalog = createToolCatalog({ settings, prompt: "Найди на диске", history: [], lookup: jest.fn(async () => []), disk } as any, []);
  const list = (args = {}) => catalog.run("list_disk_files", { folder: null, nameContains: null, kind: null, order: "name", cursor: null, ...args }) as Promise<any>;
  const read = (path: string, offset: number | null = null) => catalog.run("open_disk_file", { path: "disk:/" + path, offset }) as Promise<any>;
  return { disk, catalog, list, read };
}
test("without a connection the model has no Disk tools", () => {
  const names = createToolCatalog({ settings, prompt: "x", history: [], lookup: jest.fn(async () => []) } as any, []).definitions.map(d => d.name);
  expect(names).not.toContain("list_disk_files"); expect(names).not.toContain("open_disk_file");
});
test("names are filtered by the model's own word, case and ё aside, over one loaded list", async () => {
  const { list, disk } = setup();
  expect((await list({ nameContains: "елка" })).items).toEqual([{ path: "disk:/Договор Ёлка.pdf", name: "Договор Ёлка.pdf", type: "file", size: 9, modified: "2026-01-02T00:00:00Z", readable: true }]);
  expect((await list()).items.map((i: any) => i.name)).toEqual(["Дом", "Архив.zip", "Договор Ёлка.pdf", "Фото.jpg"]);
  expect((await list({ kind: "image" })).matched).toBe(1);
  expect((await list({ order: "newest" })).items[0].name).toBe("Фото.jpg");
  expect(disk.list).toHaveBeenCalledTimes(1);
  expect(await list({ nameContains: "паспорт" })).toMatchObject({ items: [], hint: expect.stringContaining("другое слово") });
});
test("only listed folders and files open; a partial view is named", async () => {
  const { list, read, disk } = setup();
  expect(await list({ folder: "disk:/Дом" })).toMatchObject({ error: "unknown_folder" });
  expect(await read("Договор Ёлка.pdf")).toMatchObject({ error: "unknown_file" });
  disk.list.mockResolvedValueOnce({ items: files, complete: false });
  expect(await list()).toMatchObject({ complete: false, hint: expect.stringContaining("не доказывает") });
  await list({ folder: "disk:/Дом" });
  expect(disk.list).toHaveBeenLastCalledWith("disk:/Дом");
  expect(await read("Архив.zip")).toMatchObject({ error: "unsupported_format" });
  expect(disk.open).not.toHaveBeenCalled();
});
test("a long text continues from the same copy", async () => {
  const { list, read, disk } = setup(); await list();
  expect(await read("Договор Ёлка.pdf")).toMatchObject({ hasMore: true, nextOffset: 24_000, totalChars: 24_005 });
  expect(await read("Договор Ёлка.pdf", 24_000)).toMatchObject({ content: "конец", hasMore: false });
  expect(await read("Договор Ёлка.pdf", 30_000)).toMatchObject({ error: "invalid_offset" });
  expect(disk.open).toHaveBeenCalledTimes(1);
});
test("a picture goes to the model once, with the next step, and only while allowed", async () => {
  const { list, read, catalog } = setup(); await list();
  expect(await read("Фото.jpg")).toMatchObject({ image: "next_step" });
  expect(catalog.takePhotos()).toHaveLength(1);
  expect(catalog.takePhotos()).toHaveLength(0);
  const locked = setup(async () => ({ allowed: () => false, file: { kind: "image", data: "AA" } })); await locked.list();
  await locked.read("Фото.jpg");
  expect(locked.catalog.takePhotos()).toHaveLength(0);
});
test("a refusal, an unreadable file and a lost Disk are different facts", async () => {
  const answers = [undefined, { unreadable: "В PDF нет текста." }];
  const { list, read, disk } = setup(async () => answers.shift()); await list();
  expect(await read("Договор Ёлка.pdf")).toMatchObject({ error: "permission_not_given" });
  expect(await read("Договор Ёлка.pdf")).toMatchObject({ error: "not_readable", hint: expect.stringContaining("нет текста") });
  disk.open.mockRejectedValueOnce(new DiskError("sign_in_again"));
  expect(await read("Фото.jpg")).toMatchObject({ error: "sign_in_again" });
});
test("file names, paths and text stay out of the diagnostic log", () => {
  const secret = "ТАЙНА";
  const shown = JSON.stringify([diagnosticToolArguments("list_disk_files", { folder: secret, nameContains: secret }), diagnosticToolArguments("open_disk_file", { path: secret }),
    diagnosticToolResultContent("list_disk_files", { items: [{ name: secret }], matched: 1 } as any), diagnosticToolResultContent("open_disk_file", { content: secret, name: secret } as any)]);
  expect(shown).not.toContain(secret);
});
