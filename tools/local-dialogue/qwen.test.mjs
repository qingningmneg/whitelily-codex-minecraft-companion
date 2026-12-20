import { test } from "node:test";
import assert from "node:assert/strict";
import { parseCompletion, template } from "./qwen.mjs";
const tools = [{ type: "function", function: { name: "peek", parameters: { type: "object" } } }];
const req = { messages: [{ role: "user", content: "hello" }] };
const raw = '<tool_call>\n{"name":"peek","arguments":{"item":"wheat"}}\n</tool_call>';

test("uses non-thinking ChatML and keeps the grammar turn free of tools", () => {
  assert.equal(
    template(req),
    "<|im_start|>user\nhello<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n",
  );
  assert.deepEqual(parseCompletion(raw), { content: raw });
  const text = '{"kind":"chat","reply":"hi"}';
  assert.deepEqual(parseCompletion(text, tools), { content: text });
});
test("tool arguments and a pair of tool results survive the next model turn", () => {
  const reply = parseCompletion(raw + "\n" + raw, tools);
  assert.deepEqual(
    reply.tool_calls.map((c) => c.function),
    Array(2).fill({ name: "peek", arguments: '{"item":"wheat"}' }),
  );
  assert.notEqual(reply.tool_calls[0].id, reply.tool_calls[1].id);
  const text = template({
    tools,
    messages: [
      ...req.messages,
      { role: "assistant", ...reply },
      { role: "tool", content: "one" },
      { role: "tool", content: "two" },
    ],
  });
  assert.ok(text.includes(raw + "\n" + raw));
  assert.ok(
    text.includes("<tool_response>\none\n</tool_response>\n<tool_response>\ntwo\n</tool_response>"),
  );
  assert.ok(text.includes(JSON.stringify(tools[0])));
});
test("does not turn malformed data into executable calls", () => {
  for (const body of [
    "text" + raw,
    raw + "text",
    raw.slice(0, -1),
    raw.replace("peek", "dig"),
    raw.replace('{"item":"wheat"}', '"bad"'),
  ])
    assert.throws(() => parseCompletion(body, tools));
});
