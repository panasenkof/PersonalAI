import { noteText, splitNoteText } from "../note-text";

type Note = Parameters<typeof noteText>[0];
const note = (title: string | null, body: string, extra: Partial<Note> = {}): Note => ({ title, payload: { body }, kind: "note", ...extra });
const edit = (n: Note, keeps: boolean, change: (text: string) => string) => {
  const shown = noteText(n, keeps);
  return { shown: shown.text, ...splitNoteText(change(shown.text), n, shown, keeps) };
};

test("the model keeps a separate title: the person sees only the text, an edit asks to check the title", () => {
  expect(edit(note("Ремонт в марте", "Стоил 8 000 ₽"), true, t => t.replace("8 000", "9 000")))
    .toEqual({ shown: "Стоил 8 000 ₽", title: "Ремонт в марте", body: "Стоил 9 000 ₽", check: true });
});

test("without the model an old separate title is the first line and nothing is lost", () => {
  const result = edit(note("Ремонт в марте", "Стоил 8 000 ₽"), false, t => t + "\nГарантия год");
  expect(result).toEqual({ shown: "Ремонт в марте\nСтоил 8 000 ₽", title: "Ремонт в марте",
    body: "Ремонт в марте\nСтоил 8 000 ₽\nГарантия год", check: false });
  // The saved note opens the same way, the line is not added twice.
  expect(noteText(note(result.title, result.body), false).text).toBe(result.body);
});

test.each([true, false])("a title that repeats the first line follows the text (model keeps titles: %s)", keeps => {
  expect(edit(note("Купить лампу", "Купить лампу\nE27"), keeps, t => t.replace("лампу", "плафон")))
    .toMatchObject({ title: "Купить плафон", body: "Купить плафон\nE27", check: false });
});

test("a person's name is always the first line, the model never renames it", () => {
  const person = note("Александр", "Любит рыбалку", { kind: "person" });
  expect(edit(person, true, t => t + " и чай"))
    .toEqual({ shown: "Александр\nЛюбит рыбалку", title: "Александр", body: "Любит рыбалку и чай", check: false });
  expect(edit(person, true, t => t.replace("Александр", "Алексей"))).toMatchObject({ title: "Алексей", body: "Любит рыбалку" });
  // Clearing the text does not erase the name relatives are found by.
  expect(edit(note("Анна", "Анна\nСестра", { kind: "person" }), true, () => "")).toMatchObject({ title: "Анна", body: "" });
  // A longer first line is a sentence about the person, not the name.
  expect(noteText(note("Анна", "Анна звонила вчера", { kind: "person" }), true).text).toBe("Анна\nАнна звонила вчера");
});

test("a file name is not shown as text, the only words of a note are", () => {
  const photo = note("IMG_1.jpg", "", { payload: { body: "", source_file: "IMG_1.jpg" } });
  expect(edit(photo, false, () => "Чек из аптеки")).toEqual({ shown: "", title: "Чек из аптеки", body: "Чек из аптеки", check: false });
  expect(splitNoteText("", { ...photo, title: "Чек" }, { text: "Чек", titleShown: true }, false))
    .toEqual({ title: "IMG_1.jpg", body: "", check: false });
  expect(noteText(note("Позвонить врачу", ""), true)).toEqual({ text: "Позвонить врачу", titleShown: true });
});
