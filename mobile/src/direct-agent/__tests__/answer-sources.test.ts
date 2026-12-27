import { withoutSourceLabels } from "../answer-sources";

test("a hidden source label leaves no space before punctuation or at the end of a line", () => {
  expect(withoutSourceLabels("Любит рыбалку [[M1]]. Купил лодку [[M2]] [[H3]], новую.")).toBe("Любит рыбалку. Купил лодку, новую.");
  expect(withoutSourceLabels("Первое [[M1]]\nВторое [[M2]] и третье")).toBe("Первое\nВторое  и третье");
});
