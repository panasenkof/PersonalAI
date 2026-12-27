import { noteWithoutFile, replaceFileText, combinedRecognitionText } from "../batch-recognition";

test("single file stays backward compatible and total note length is checked", () => {
  expect(combinedRecognitionText([{ index: 0, name: "x.jpg", status: "success", text: "Текст" }], 1)).toBe("Текст");
  expect(() => combinedRecognitionText([
    { index: 0, name: "a", status: "success", text: "x".repeat(40000) },
    { index: 1, name: "b", status: "success", text: "y".repeat(40000) },
  ], 2)).toThrow("60 000");
});

test("repeat updates only the selected file and preserves neighbouring manual edits", () => {
  const original = "Файл 1: a.pdf\nМоя правка\n\nФайл 2: b.txt\nСтарый текст";
  expect(replaceFileText(original, ["a.pdf", "b.txt"], 1, "Новый")).toBe(original.replace("Старый текст", "Новый"));
  expect(() => replaceFileText(original.replace("Файл 2:", "Источник:"), ["a.pdf", "b.txt"], 0, "Новый")).toThrow();
});

describe("a note without one of its files", () => {
  const files = [["1", "a.jpg", "image/jpeg"], ["2", "b.pdf", "application/pdf"], ["3", "c.m4a", "audio/mp4"]]
    .map(([id, name, mime]) => ({ id, name, mime }));
  const payload = { body: "Моё", source_file: "a.jpg", source_media: "image", source_files: files.map(f => f.name),
    source_attachment_ids: ["1", "2", "3"], source_media_types: ["image", "document", "audio"], source_unread_files: [],
    source_pdf_coverage: [{ index: 1, missing_pages: [2] }],
    extracted_text: "Файл 1: a.jpg\nФото\n\nФайл 2: b.pdf\nСкан\n\nФайл 3: c.m4a\nГолос" };
  const without = (id: string, change = {}, title = "Т", all = files) =>
    noteWithoutFile({ title, payload: { ...payload, ...change } }, all, all.find(f => f.id === id)!);

  test("its text goes, the others are numbered anew and can still be read again", () => {
    const middle = without("2");
    expect(middle).toMatchObject({ text: "removed", payload: { body: "Моё", source_files: ["a.jpg", "c.m4a"],
      source_attachment_ids: ["1", "3"], source_media_types: ["image", "audio"], source_pdf_coverage: [],
      extracted_text: "Файл 1: a.jpg\nФото\n\nФайл 2: c.m4a\nГолос" } });
    expect(replaceFileText(String(middle.payload.extracted_text), ["a.jpg", "c.m4a"], 1, "Новое")).toContain("Файл 2: c.m4a\nНовое");
    expect(without("1").payload).toMatchObject({ source_file: "b.pdf", source_media: "document",
      source_pdf_coverage: [{ index: 0, missing_pages: [2] }], extracted_text: "Файл 1: b.pdf\nСкан\n\nФайл 2: c.m4a\nГолос" });
    expect(without("3").payload.extracted_text).toBe("Файл 1: a.jpg\nФото\n\nФайл 2: b.pdf\nСкан");
  });

  test("a file without text leaves the text alone, edited borders keep it whole", () => {
    expect(without("2", { source_unread_files: [1], extracted_text: "Файл 1: a.jpg\nФото\n\nФайл 3: c.m4a\nГолос" }))
      .toMatchObject({ text: "none", payload: { source_unread_files: [], extracted_text: "Файл 1: a.jpg\nФото\n\nФайл 2: c.m4a\nГолос" } });
    const edited = payload.extracted_text.replace("Файл 3: c.m4a\n", "");
    expect(without("2", { extracted_text: edited })).toMatchObject({ text: "kept", payload: { extracted_text: edited } });
  });

  test("the first file read alone has no header, yet its text is told apart", () => {
    const two = files.slice(0, 2), change = { source_files: ["a.jpg", "b.pdf"], source_attachment_ids: ["1", "2"],
      source_media_types: ["image", "document"], extracted_text: "Фото\n\nФайл 2: b.pdf\nСкан" };
    expect(without("1", change, "Т", two)).toMatchObject({ text: "removed", payload: { extracted_text: "Скан" } });
    expect(without("2", change, "Т", two).payload.extracted_text).toBe("Фото");
    expect(replaceFileText(change.extracted_text, change.source_files, 0, "Чётче")).toBe("Файл 1: a.jpg\nЧётче\n\nФайл 2: b.pdf\nСкан");
  });

  test("the last file takes its marks and its name with it", () => {
    const one = files.slice(0, 1);
    expect(noteWithoutFile({ title: "a.jpg", payload: { body: "Моё", source_file: "a.jpg", source_media: "image", extracted_text: "Фото" } }, one, one[0]))
      .toEqual({ text: "removed", payload: { title: "Моё", body: "Моё", extracted_text: "" } });
  });

  test("a file that came with a merged note leaves the list of the first note as it is", () => {
    const change = { source_files: ["a.jpg"], source_attachment_ids: ["1"], source_media_types: ["image"], extracted_text: "" };
    expect(without("3", change)).toMatchObject({ text: "none", payload: { ...change, source_file: "a.jpg" } });
  });
});
