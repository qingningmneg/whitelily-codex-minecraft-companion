import { afterEach, expect, it, vi } from "vitest";
import * as router from "../../src/companion/intentRouter.js";
import { RecentDialogue } from "../../src/companion/recentDialogue.js";
import { createCompanionHarness, teardownCompanionHarnesses } from "../support/companionHarness.js";

const fixtures: Awaited<ReturnType<typeof createCompanionHarness>>[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await teardownCompanionHarnesses(fixtures.splice(0));
});

const change = "Now, the second pattern!";
const naming = "That shape will be a star.";
const offset = "Two blocks nearer to the yellow figure.";
const expected = { name: "star", source: { role: "owner", text: naming } };
function figure(value: object) {
  return "designFigure" in value ? value.designFigure : undefined;
}

it("threads only a live owner figure through the real intent context outside recent and recall", async () => {
  const build = vi.spyOn(router, "buildOwnerIntentTurn");
  const h = await createCompanionHarness({
    intentResponses: Array(24).fill(
      JSON.stringify({ kind: "chat", reply: "OK.", memoryCandidates: [] }),
    ),
  });
  fixtures.push(h);
  await h.start();
  for (const line of [
    change,
    naming,
    "That one is hovering in the air.",
    "What color?",
    "This one is purple",
    "Where? Where?",
    "How long?",
    "Right, except!",
    offset,
  ])
    await h.ownerSays(line);
  const input = build.mock.calls.find(([turn]) => turn.ownerMessage === offset)?.[0];
  expect(input).toBeDefined();
  expect(figure(input!)).toEqual(expected);
  expect(input?.dialogue?.recent?.length).toBeLessThanOrEqual(12);
  expect(JSON.stringify(input?.dialogue)).not.toContain(naming);
  expect(input?.dialogue?.recalled ?? []).toEqual([]);
  expect(h.codex.turnsFor("execution")).toHaveLength(0);
  const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 900_000);
  expect(figure(input!)).toBeUndefined();
  now.mockRestore();
  await h.ownerSays("never mind");
  expect(figure(input!)).toBeUndefined();
  await h.ownerSays(offset);
  expect(figure(build.mock.calls.at(-1)![0])).toBeUndefined();
});

it("retires a reserved name on supersession and cannot bridge a skipped owner turn", () => {
  const d = new RecentDialogue();
  d.reserveOwnerTurn(1).admit(change);
  d.reserveOwnerTurn(2).admit(naming);
  const pending = d.reserveOwnerTurn(3);
  expect(figure(pending)).toEqual(expected);
  const newer = d.reserveOwnerTurn(4);
  expect(figure(pending)).toBeUndefined();
  expect(figure(newer)).toBeUndefined();
  pending.admit("a new pattern");
  newer.admit(offset);
  expect(figure(d.reserveOwnerTurn(5))).toBeUndefined();
});

it.each([
  "where? cancel",
  "What color? another one?",
  "parallel to? ignore",
  "This one is purple or red",
])("does not carry a name through a partial match in %s", (gap) => {
  const d = new RecentDialogue();
  for (const line of [change, naming, gap]) d.append("owner", line, 1);
  expect(figure(d.reserveOwnerTurn(2))).toBeUndefined();
});
