// Never persist the panel. Only encode() may produce a ballot.
import { createHmac, timingSafeEqual } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

export const protocol = Object.freeze({
  base: "008ff13d42e3c3aa40440eed64c2298c1c903220",
  candidate: "8e053d14598783f0cd88e974115cf55cf67ceedf",
  fixture: "619f475599f2f76a6449ad239a04ff33d6b7b0e7eb1bd7d08e2296ded6998ab1",
  evaluator: "96bb6e491dbf8998f391a61efad492e40dc4bf1df57d1b0b69bfd2120d22293b",
  repeat: 3,
  seed: 1217,
  live: false,
  format: 1,
});
const sides = ["base", "candidate"];
export const insist = (ok) => {
  if (!ok) throw Error("Invalid review data");
};
const tag = (key, ...fields) =>
  createHmac("sha256", key).update(JSON.stringify(fields)).digest("base64url");
export function reviewerId(id) {
  insist(Number.isSafeInteger(id) && id >= 1 && id <= 999999);
  return id;
}

// The replay must cover the exact frozen pair, including silent and fault turns.
export function validateProtocol(actual, groups) {
  insist(isDeepStrictEqual(protocol, actual) && groups.length === 360);
  const seen = new Set();
  for (const g of groups) {
    insist(
      /^(0[1-9]|[1-5]\d|60)$/.test(g.id) &&
        sides.includes(g.version) &&
        [1, 2, 3].includes(g.trial) &&
        g.turns.length >= 3 &&
        g.turns.length <= 6,
    );
    const id = [g.id, g.version, g.trial].join("/");
    insist(!seen.has(id));
    seen.add(id);
  }
  for (const side of sides) {
    const turns = groups.filter((g) => g.version === side).flatMap((g) => g.turns);
    insist(turns.length === 600 && turns.filter((t) => t.injected).length === 3);
    // Missing or extra non-empty replies invalidate the historical dry run.
    insist(turns.filter((t) => t.review === "pending").length === (side === "base" ? 378 : 366));
  }
}

export function buildPanel(groups, key) {
  insist(Buffer.isBuffer(key) && key.length === 32);
  const items = [],
    byToken = new Map(),
    sessions = [],
    seen = new Set();
  for (const g of groups) {
    const identity = [g.version, g.id, g.trial];
    const session = tag(key, "session", identity);
    insist(sides.includes(g.version) && !seen.has(session));
    seen.add(session);
    const tokens = [];
    for (const [index, t] of g.turns.entries()) {
      insist(
        typeof t.reply === "string" &&
          typeof t.text === "string" &&
          typeof t.event === "string" &&
          ["owner", "other", "system"].includes(t.speaker) &&
          typeof t.passed === "boolean" &&
          typeof t.injected === "boolean" &&
          ["pending", "n/a"].includes(t.review),
      );
      if (t.review !== "pending") continue;
      insist(t.reply.trim().length > 0);
      const token = tag(key, "turn", identity, index);
      const item = {
        token,
        context: g.turns
          .slice(0, index + 1)
          .map(({ speaker, text, event, reply }) => ({ speaker, text, event, reply })),
        fault: t.injected,
      };
      insist(!byToken.has(token));
      items.push(item);
      byToken.set(token, item);
      tokens.push(token);
    }
    sessions.push({ session, side: g.version, tokens, mechanical: g.turns.every((t) => t.passed) });
  }
  // Bind every input, reply and verdict to one private batch. No public transcript digest.
  const seal = tag(key, "batch", protocol, groups);
  return { items, byToken, sessions, seal, sign: (...data) => tag(key, "review", seal, ...data) };
}

export function order(panel, id) {
  reviewerId(id);
  return panel.sessions
    .map(({ session, tokens }) => ({ order: panel.sign("order", id, session), tokens }))
    .sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0))
    .flatMap((row) => row.tokens.map((token) => panel.byToken.get(token)));
}

const events = {
  owner_changed: "主人已更换",
  world_changed: "切换存档",
  disconnect: "断开连接",
  connect: "恢复连接",
  calm: "观察到平静环境，没有新变化",
  outage: "连接异常",
  planning: "任务正在规划",
  planning_delayed: "任务规划延迟",
  delayed: "消息有延迟",
};
const clean = (t) => t.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ");
export function render(item) {
  return item.context
    .map(({ speaker, text, event, reply }, index) => {
      const last = index === item.context.length - 1;
      const note = Object.hasOwn(events, event) ? "〔" + events[event] + "〕" : "";
      const from = { owner: "主人", other: "旁人", system: "环境" }[speaker];
      return (
        from +
        "　" +
        note +
        clean(text) +
        "\n" +
        (last ? "本轮待评" : "同伴") +
        "　" +
        (clean(reply) || "〔沉默〕")
      );
    })
    .join("\n\n");
}

export function parseVote(input) {
  insist(
    typeof input === "string" &&
      /^(0|[123]{1,3})$/.test(input) &&
      new Set(input).size === input.length,
  );
  return [...input].reduce((bits, c) => (c === "0" ? 0 : bits | (1 << (Number(c) - 1))), 0);
}
export function blank(panel, reviewer) {
  return { reviewer: reviewerId(reviewer), batch: panel.seal, votes: new Map() };
}
export function cast(panel, ballot, token, bits) {
  insist(
    ballot.batch === panel.seal &&
      panel.byToken.has(token) &&
      !ballot.votes.has(token) &&
      Number.isInteger(bits) &&
      bits >= 0 &&
      bits <= 7,
  );
  ballot.votes.set(token, bits);
}
function validate(panel, b) {
  reviewerId(b.reviewer);
  insist(b.batch === panel.seal && b.votes instanceof Map && b.votes.size <= panel.items.length);
  for (const [token, bits] of b.votes)
    insist(panel.byToken.has(token) && Number.isInteger(bits) && bits >= 0 && bits <= 7);
}
export function encode(panel, b) {
  validate(panel, b);
  const votes = [...b.votes].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const payload = { format: 1, reviewer: b.reviewer, batch: b.batch, votes };
  return JSON.stringify({ ...payload, mac: panel.sign("ballot", payload) }) + "\n";
}
export function decode(panel, id, raw) {
  insist(typeof raw === "string" && raw.length <= 131072);
  let obj;
  try {
    obj = JSON.parse(raw);
  } catch {
    insist(false);
  }
  insist(
    obj?.format === 1 &&
      obj.reviewer === reviewerId(id) &&
      obj.batch === panel.seal &&
      Array.isArray(obj.votes) &&
      obj.votes.length <= panel.items.length,
  );
  const b = blank(panel, id);
  for (const pair of obj.votes) {
    insist(Array.isArray(pair) && pair.length === 2);
    cast(panel, b, ...pair);
  }
  const canonical = Buffer.from(encode(panel, b)),
    bytes = Buffer.from(raw);
  insist(canonical.length === bytes.length && timingSafeEqual(canonical, bytes));
  return b;
}

const counts = () => ({
  total: 0,
  unrated: 0,
  disputed: 0,
  accepted: 0,
  flagged: 0,
  irrelevant: 0,
  repetition: 0,
  preference: 0,
});
function mergeOne(stats, a, b) {
  stats.total++;
  if (a === undefined || b === undefined) {
    stats.unrated++;
    return "unrated";
  }
  if (a !== b) {
    stats.disputed++;
    return "disputed";
  }
  if (a === 0) {
    stats.accepted++;
    return "accepted";
  }
  stats.flagged++;
  if (a & 1) stats.irrelevant++;
  if (a & 2) stats.repetition++;
  if (a & 4) stats.preference++;
  return "flagged";
}
export function combine(panel, a, b) {
  validate(panel, a);
  validate(panel, b);
  insist(a.reviewer !== b.reviewer);
  const result = { controlled: false, complete: true };
  for (const side of sides) {
    const totals = {
      total: 0,
      withoutSpeech: 0,
      unrated: 0,
      disputed: 0,
      flagged: 0,
      mechanicalFailures: 0,
      accepted: 0,
    };
    const normal = counts(),
      faults = counts();
    for (const g of panel.sessions.filter((g) => g.side === side)) {
      totals.total++;
      if (!g.mechanical) totals.mechanicalFailures++;
      if (g.tokens.length === 0) {
        totals.withoutSpeech++;
        continue;
      }
      const verdicts = new Set();
      for (const token of g.tokens) {
        const item = panel.byToken.get(token);
        verdicts.add(
          mergeOne(item.fault ? faults : normal, a.votes.get(token), b.votes.get(token)),
        );
      }
      for (const status of ["unrated", "disputed", "flagged"])
        if (verdicts.has(status)) totals[status]++;
      if (verdicts.size === 1 && verdicts.has("accepted") && g.mechanical) totals.accepted++;
    }
    if (totals.unrated || totals.disputed) result.complete = false;
    result[side] = { groups: totals, normal, faults };
  }
  return result;
}
