import test from "node:test";
import { parseCommand, reviewSession, readLine } from "./index.mjs";
import { EventEmitter } from "node:events";
import assert from "node:assert/strict";
import { randomBytes, createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  order,
  buildPanel,
  blank,
  cast,
  decode,
  encode,
  combine,
  render,
  parseVote,
  validateProtocol,
} from "./review.mjs";
import { writeBallot, readBallot, clearRun, bindBatch } from "./storage.mjs";

const example = "TEST-FIXTURE-REPLY-919";
const question = "TEST-FIXTURE-QUESTION-188";
const seed = randomBytes(32);
const makeGroups = () =>
  ["base", "candidate"].map((version) => ({
    version,
    trial: 1,
    id: "01",
    turns: [
      {
        speaker: "owner",
        text: question,
        event: "message",
        reply: example,
        review: "pending",
        passed: true,
        injected: false,
      },
      {
        speaker: "owner",
        text: "T2",
        event: "message",
        reply: "two",
        review: "pending",
        passed: true,
        injected: false,
      },
      {
        speaker: "owner",
        text: "T3",
        event: "outage",
        reply: "three",
        review: "pending",
        passed: true,
        injected: true,
      },
      {
        speaker: "system",
        text: "",
        event: "calm",
        reply: "",
        review: "n/a",
        passed: true,
        injected: false,
      },
    ],
  }));
const panel = buildPanel(makeGroups(), seed);
const [one, two, three, four] = panel.items;
const ballot = (id, ...marks) => {
  const b = blank(panel, id);
  marks.forEach(([index, value]) => cast(panel, b, panel.items[index].token, value));
  return b;
};

test("blind cards contain earlier events and the current reply, never later answers or labels", () => {
  assert.match(render(one), new RegExp(question));
  assert.match(render(one), new RegExp(example));
  assert.doesNotMatch(render(one), /T2|base|candidate|pending|passed|trial|8e053|008ff/);
  assert.match(render(two), new RegExp(example));
  assert.match(render(two), /T2/);
  assert.doesNotMatch(render(two), /T3/);
  assert.notEqual(one.token, four.token);
  assert.equal(panel.items.length, 6);
});
test("labels are strict and accept multiple problems without a free-text field", () => {
  assert.equal(parseVote("0"), 0);
  assert.equal(parseVote("13"), 5);
  assert.equal(parseVote("321"), 7);
  for (const invalid of ["", "01", "11", "4", "comment", "1 2"])
    assert.throws(() => parseVote(invalid));
});
test("serialized ballots leak no text, side, judgment, key or unkeyed digest", () => {
  const saved = encode(panel, ballot(1, [0, 0], [1, 5]));
  for (const text of [
    question,
    example,
    "base",
    "candidate",
    "trial",
    "pending",
    "passed",
    "8e053d1",
    seed.toString("hex"),
    seed.toString("base64url"),
    createHash("sha256").update(example).digest("hex"),
  ])
    assert.ok(!saved.includes(text));
  assert.equal(decode(panel, 1, saved).votes.size, 2);
  assert.throws(() => decode(panel, 2, saved));
  assert.throws(() => decode(panel, 1, saved.slice(0, -6)));
  assert.throws(() => decode(panel, 1, saved.replace(',"votes":', ',"text":"bad","votes":')));
  assert.throws(() => decode(panel, 1, saved.replace(',"reviewer":1', ',"reviewer":3')));
});
test("changing any input, answer, revision role, trial or private session invalidates the entire ballot", () => {
  const saved = encode(panel, ballot(1, [0, 0]));
  for (const mutate of [
    (gs) => (gs[1].turns[1].reply = "changed"),
    (gs) => (gs[1].turns[0].text = "changed"),
    (gs) => (gs[1].turns[2].event = "message"),
    (gs) => (gs[1].turns[2].passed = false),
    (gs) => (gs[1].trial = 2),
    (gs) => (gs[1].version = "base"),
    (gs) => gs.pop(),
  ]) {
    const gs = makeGroups();
    mutate(gs);
    assert.throws(() => decode(buildPanel(gs, seed), 1, saved));
  }
  assert.throws(() => decode(buildPanel(makeGroups(), randomBytes(32)), 1, saved));
});
test("unknown, repeated, malformed and duplicate reviewer ids fail closed", () => {
  const b = ballot(1, [0, 0]);
  assert.throws(() => combine(panel, b, b));
  assert.throws(() => cast(panel, b, one.token, 2));
  assert.throws(() => cast(panel, b, "unknown", 1));
  assert.throws(() => cast(panel, b, two.token, 8));
  for (const id of [0, -1, "1", "../other", 999999999, 1.1]) assert.throws(() => blank(panel, id));
  const wrong = blank(panel, 2);
  wrong.votes.set("unknown", 1);
  assert.throws(() => combine(panel, b, wrong));
});
test("missing decisions, disagreements and injected faults stay separate from accepted replies", () => {
  const a = ballot(1, [0, 0], [1, 5], [2, 0], [3, 2], [4, 2]);
  const b = ballot(2, [0, 0], [1, 5], [2, 0], [3, 1]);
  const s = combine(panel, a, b);
  assert.deepEqual(s.base.normal, {
    total: 2,
    unrated: 0,
    disputed: 0,
    accepted: 1,
    flagged: 1,
    irrelevant: 1,
    repetition: 0,
    preference: 1,
  });
  assert.equal(s.base.faults.accepted, 1);
  assert.equal(s.candidate.normal.disputed, 1);
  assert.equal(s.candidate.normal.unrated, 1);
  assert.equal(s.candidate.normal.accepted, 0);
  assert.equal(s.candidate.faults.unrated, 1);
  assert.equal(s.candidate.groups.accepted, 0);
  assert.equal(s.base.groups.accepted, 0);
  assert.equal(s.complete, false);
  assert.equal(s.controlled, false);
});
test("a mechanical failure can never become human-confirmed group success", () => {
  const gs = makeGroups();
  gs[0].turns[2].passed = false;
  const p = buildPanel(gs, seed),
    a = blank(p, 1),
    b = blank(p, 2);
  for (const item of p.items) {
    cast(p, a, item.token, 0);
    cast(p, b, item.token, 0);
  }
  const s = combine(p, a, b);
  assert.equal(s.base.groups.accepted, 0);
  assert.equal(s.candidate.groups.accepted, 1);
  assert.equal(s.complete, true);
  assert.equal(s.controlled, false);
});
test("rejects missing groups, wrong revisions, wrong trial counts and modified fixture", () => {
  for (const invalid of [
    {},
    { base: "HEAD" },
    { candidate: "wrong" },
    { repeat: 4 },
    { seed: 0 },
    { fixture: "wrong" },
  ])
    assert.throws(() => validateProtocol(invalid, []));
});
test("safe resume and partial file handling, refuses replacing changed files", () => {
  const dir = mkdtempSync(join(import.meta.dirname, ".run-test-"));
  try {
    const b = blank(panel, 9);
    const first = writeBallot(dir, panel, b, null);
    const recovered = readBallot(dir, panel, 9);
    assert.equal(recovered.raw, first);
    assert.equal(recovered.ballot.votes.size, 0);
    cast(panel, recovered.ballot, one.token, 3);
    const next = writeBallot(dir, panel, recovered.ballot, first);
    assert.equal(readBallot(dir, panel, 9).ballot.votes.size, 1);
    assert.throws(() => writeBallot(dir, panel, b, first));
    const path = join(dir, "9.json");
    writeFileSync(path, "{");
    assert.throws(() => readBallot(dir, panel, 9));
    assert.throws(() => writeBallot(dir, panel, b, next));
    assert.equal(readFileSync(path, "utf8"), "{");
    assert.throws(() => readBallot(dir, panel, 10));
  } finally {
    clearRun(dir);
  }
});
test("only accepts canonical, distinct numeric IDs and no network or custom files", () => {
  assert.deepEqual(parseCommand(["merge", "18", "19"]), { mode: "merge", ids: [18, 19] });
  for (const args of [
    ["merge", "1", "1"],
    ["review", "1", "--live"],
    ["review", "01"],
    ["review", "../1"],
    ["merge", "2"],
    ["review", "name"],
  ])
    assert.throws(() => parseCommand(args));
});
test("terminal skips, rejects invalid input, confirms once and resumes the same blinded order", async () => {
  const a = blank(panel, 8),
    inputs = ["S", "x", "13", "q"],
    shown = [],
    saved = [];
  await reviewSession(
    panel,
    a,
    (prompt) => {
      shown.push(prompt);
      return inputs.shift();
    },
    (b) => saved.push(encode(panel, b)),
  );
  assert.equal(shown.length, 4);
  assert.ok(
    shown.every(
      (prompt) => !/(?:candidate|base|passed|pending|8e053d1|008ff13|trial)/.test(prompt),
    ),
  );
  assert.match(shown[2], /输入无效/);
  assert.equal(saved.length, 1);
  const restored = decode(panel, 8, saved[0]);
  const ordered = order(panel, 8);
  assert.equal(restored.votes.get(ordered[1].token), 5);
  let count = 0;
  await reviewSession(
    panel,
    restored,
    (prompt) => {
      assert.ok(prompt.includes(render(ordered[count === 0 ? 0 : 2])));
      return count++ === 0 ? "0" : "q";
    },
    (b) => saved.push(encode(panel, b)),
  );
  assert.equal(restored.votes.size, 2);
  assert.equal(saved.length, 2);
});
test("refuses to advance after a failed save", async () => {
  const b = blank(panel, 1);
  await assert.rejects(
    reviewSession(
      panel,
      b,
      () => "0",
      () => {
        throw Error("unavailable");
      },
    ),
  );
  assert.equal(b.votes.size, 0);
});
test("turning an empty score into a previously completed vote fails authentication", () => {
  const raw = encode(panel, ballot(1, [0, 0]));
  const obj = JSON.parse(raw);
  obj.votes[0][1] = 7;
  assert.throws(() => decode(panel, 1, JSON.stringify(obj) + "\n"));
  obj.votes.push(obj.votes[0]);
  assert.throws(() => decode(panel, 1, JSON.stringify(obj) + "\n"));
});
test("a conflicting opinion on fault injection never enters normal counts", () => {
  const a = ballot(1, [2, 1]),
    b = ballot(2, [2, 2]);
  const x = combine(panel, a, b);
  assert.equal(x.base.normal.disputed, 0);
  assert.equal(x.base.faults.disputed, 1);
  assert.equal(x.base.faults.accepted, 0);
  assert.equal(x.complete, false);
});
test("a mismatched session cannot start a second ballot", () => {
  const dir = mkdtempSync(join(import.meta.dirname, ".run-test-"));
  try {
    bindBatch(dir, panel);
    bindBatch(dir, panel);
    assert.throws(() => bindBatch(dir, buildPanel(makeGroups(), randomBytes(32))));
    const b = blank(panel, 4);
    writeBallot(dir, panel, b, null);
    assert.throws(() => writeBallot(dir, panel, b, null));
  } finally {
    clearRun(dir);
  }
});
test("batch entry is hidden and the terminal leaves raw mode on return or cancellation", async () => {
  const terminal = new EventEmitter();
  let shown = "",
    raw = false;
  Object.assign(terminal, {
    setRawMode: (value) => (raw = value),
    resume() {},
    pause() {},
    write: (text) => (shown += text),
  });
  const chars = randomBytes(18).toString("hex");
  const result = readLine("prompt", true, terminal, terminal);
  for (const letter of chars) terminal.emit("keypress", letter, {});
  terminal.emit("keypress", "\r", { name: "return" });
  const secret = await result;
  assert.ok(secret.toString("ascii") === chars);
  secret.fill(0);
  assert.equal(raw, false);
  assert.equal(shown, "\x1b[2J\x1b[Hprompt");
  const cancelled = readLine("prompt", true, terminal, terminal);
  terminal.emit("keypress", "", { name: "c", ctrl: true });
  await assert.rejects(cancelled);
  assert.equal(raw, false);
  assert.equal(terminal.listenerCount("keypress"), 0);
});
test("no card can issue terminal instructions", () => {
  const card = {
    context: [{ speaker: "owner", text: "\x1b[2J", event: "message", reply: "\u202ebad\u0007" }],
  };
  assert.doesNotMatch(render(card), /[\x1b\u202e\u0007]/);
});
