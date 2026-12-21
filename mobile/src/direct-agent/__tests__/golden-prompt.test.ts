import { buildAgentSystemPrompt, restrictedSystemPrompt, TOOL_GUIDANCE } from "../prompt";

// Snapshot the complete serialized values in stable JSON, without Jest's
// noisy object-wrapper formatting. No prompts, names, descriptions or schemas
// are normalized: one changed character fails the golden snapshot.
expect.addSnapshotSerializer({
  test: (value: unknown) => Boolean(value && typeof value === "object" &&
    (value as { __arch0Snapshot?: boolean }).__arch0Snapshot === true),
  print: (value: unknown) => JSON.stringify(
    (value as { actual: unknown }).actual, null, 2),
});

test("ARCH-0: both protocols render the same active chat instructions, including old dialogue topics", () => {
  const tools=Object.entries(TOOL_GUIDANCE).map(([name,guidance])=>({name,guidance}));
  const render = (protocol:"responses"|"compatible", pinned:boolean) =>
    buildAgentSystemPrompt({protocol,tools,contextEnabled:true,context:{topic:"Тест",sectionSlug:"hidden-pin",pinned}});
  const actual = render("responses", false);
  expect(actual).toContain("Текущая тема диалога");
  expect(actual).not.toContain("hidden-pin");
  for (const protocol of ["responses","compatible"] as const) {
    for (const pinned of [true,false]) expect(render(protocol,pinned)).toBe(actual);
  }
  expect({ __arch0Snapshot: true, actual }).toMatchSnapshot();
});

test("ARCH-1: exact restricted prompts in both protocols, with and without import tags", () => {
  const actual = (["responses", "compatible"] as const).flatMap(protocol =>
    [false, true].map(importTags => ({
      protocol, importTags, content: restrictedSystemPrompt(protocol, importTags),
    })));
  expect(actual).toHaveLength(4);
  // These snapshots pin the two different privacy-restricted import prefixes
  // and the optional tagging suffixes. They are not a generic chat prompt.
  expect({ __arch0Snapshot: true, actual }).toMatchSnapshot();
});
