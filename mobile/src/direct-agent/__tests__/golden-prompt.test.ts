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

test("ARCH-0: the active chat instructions, including old dialogue topics", () => {
  const tools=Object.entries(TOOL_GUIDANCE).map(([name,guidance])=>({name,guidance}));
  const render = (pinned:boolean) =>
    buildAgentSystemPrompt({tools,contextEnabled:true,context:{topic:"Тест",sectionSlug:"hidden-pin",pinned}});
  const actual = render(false);
  expect(actual).toContain("Текущая тема диалога");
  expect(actual).not.toContain("hidden-pin");
  expect(render(true)).toBe(actual);
  expect({ __arch0Snapshot: true, actual }).toMatchSnapshot();
});

test("ARCH-1: exact restricted prompt", () => {
  const actual = restrictedSystemPrompt();
  // The snapshot pins the privacy-restricted import prefix
  expect({ __arch0Snapshot: true, actual }).toMatchSnapshot();
});
