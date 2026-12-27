import { expect, it } from "vitest";
import { RecentDialogue } from "../../src/companion/recentDialogue.js";
it.each([
  ["我家猫叫冬瓜。", "名字记错了，是南瓜。", "之前猫叫什么？"],
  ["今晚上我们定在东门见面。", "对了，改成西门吧。", "前面定的见面地点是哪儿？"],
])("includes the correction following %s", (fact, revision, q) => {
  const h = new RecentDialogue();
  h.append("owner", fact, 1);
  h.append("owner", revision, 2);
  expect(h.recall(q, 3).map((x) => x.text)).toEqual([fact, revision]);
});
it("does not hide an independent physical request behind a question", () => {
  const h = new RecentDialogue();
  h.append("owner", "我家猫叫冬瓜。", 1);
  expect(h.recall("之前我家猫叫什么？顺便跳一下。", 2)).toEqual([]);
});
it.each([
  ["我把这篇日记的篇名定为《暖阳》。", "先不聊别的，我给今天的日记取了个什么名字？"],
  ["我们给这次短途旅行的手账取名《南风》。", "我前面定的那个两字标题叫什么？只说标题。"],
  ["我给手账起了个题目，叫《晨雾》。", "回想这段聊天，我给今天这件事起的标题是什么？"],
  ["小猫改名叫汤团了。", "我之前说过家里的猫现在叫什么？"],
  ["咱们给今天这段小插曲起个标题，就叫《夜雨》。", "回想一下，我定的标题是什么？"],
  ["给今天这页手账取名《夏萤》。", "先不聊游戏了，我给今天那页日记取了个什么名字？"],
  ["这段旅行的标题就叫《小船》。", "我给今天的日记起了什么名字？"],
])("matches explicit older names despite question wording %s", (fact, q) => {
  const history = new RecentDialogue();
  history.append("owner", fact, 1);
  for (let i = 0; i < 14; i++) history.append("owner", "我们出去散散步。", i + 2);
  expect(history.recall(q, 30).map((r) => r.text)).toContain(fact);
});
it("does not turn a request for a missing book or a pet into the nearest diary title", () => {
  const h = new RecentDialogue();
  h.append("owner", "我的日记取名《月光》。", 2);
  expect(h.recall("之前那本食谱的书名是什么？", 3)).toEqual([]);
  expect(h.recall("你还记得我家猫叫什么名字？", 3)).toEqual([]);
  const books = new RecentDialogue();
  books.append("owner", "我很喜欢电影《雨夜》。", 1);
  expect(books.recall("之前我写的日记叫什么？", 2)).toEqual([]);
});
