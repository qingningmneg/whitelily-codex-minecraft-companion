import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import {
  buildPanel,
  validateProtocol,
  protocol,
  combine,
  blank,
  cast,
  encode,
  decode,
  order,
} from "./review.mjs";
import { replay } from "./replay.mjs";

test(
  "repeat a real offline pair twice, never mixing revisions or responses",
  { timeout: 180000 },
  async () => {
    const key = randomBytes(32),
      groups = await replay();
    assert.equal(groups.length, 360);
    assert.equal(groups.flatMap((g) => g.turns).length, 1200);
    for (const [field, value] of [
      ["base", "HEAD"],
      ["candidate", "008ff13"],
      ["repeat", 2],
      ["seed", 0],
      ["fixture", "wrong"],
      ["evaluator", "wrong"],
      ["live", true],
    ])
      assert.throws(() => validateProtocol({ ...protocol, [field]: value }, groups));
    assert.throws(() => validateProtocol(protocol, groups.slice(1)));
    const duplicate = [...groups];
    duplicate[1] = duplicate[0];
    assert.throws(() => validateProtocol(protocol, duplicate));
    const p = buildPanel(groups, key);
    assert.equal(p.items.length, 744);
    const left = order(p, 1),
      right = order(p, 2);
    assert.ok(left.some((item, i) => item.token !== right[i].token));
    assert.equal(new Set(right.map((item) => item.token)).size, 744);
    const b = blank(p, 1);
    for (const entry of left.slice(0, 10)) cast(p, b, entry.token, 1);
    const data = encode(p, b);
    const q = buildPanel(await replay(), key);
    assert.ok(p.seal === q.seal, "The actual replies varied. Refuse to resume.");
    const b2 = decode(q, 1, data);
    assert.equal(b2.votes.size, 10);
    const report = combine(q, b2, blank(q, 2));
    assert.equal(report.base.normal.unrated, 375);
    assert.equal(report.candidate.normal.unrated, 363);
    assert.equal(report.base.faults.unrated, 3);
    assert.equal(report.candidate.faults.unrated, 3);
    assert.equal(report.base.groups.withoutSpeech, 12);
    assert.equal(report.candidate.groups.withoutSpeech, 12);
    assert.equal(report.base.groups.mechanicalFailures, 42);
    assert.equal(report.candidate.groups.mechanicalFailures, 0);
    assert.equal(report.candidate.groups.accepted, 0);
    assert.equal(report.complete, false);
  },
);
