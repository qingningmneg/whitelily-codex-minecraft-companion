import { scryptSync } from "node:crypto";
import { emitKeypressEvents } from "node:readline";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import {
  insist,
  reviewerId,
  order,
  render,
  parseVote,
  cast,
  blank,
  buildPanel,
  combine,
} from "./review.mjs";
import { ballots, ensureBallots, readBallot, writeBallot } from "./storage.mjs";
import { replay } from "./replay.mjs";

const clear = "\x1b[2J\x1b[H";
const controls =
  "0 无问题    1 答非所问或编造    2 重复前文    3 违背明确偏好\n多项可连按，如 13。回车确认，S 暂留未评，Q 保存退出。";
const cancelled = Symbol("cancelled");

export function parseCommand(argv) {
  const [mode, ...raw] = argv;
  insist((mode === "review" && raw.length === 1) || (mode === "merge" && raw.length === 2));
  insist(raw.every((s) => /^[1-9]\d{0,5}$/.test(s)) && new Set(raw).size === raw.length);
  return { mode, ids: raw.map((s) => reviewerId(Number(s))) };
}
export async function reviewSession(panel, b, ask, save) {
  const cards = order(panel, b.reviewer);
  let skipped = 0;
  for (const item of cards) {
    if (b.votes.has(item.token)) continue;
    let retry = false;
    for (;;) {
      const prompt =
        "离线模拟盲评    已标 " +
        b.votes.size +
        " / " +
        cards.length +
        "    本次跳过 " +
        skipped +
        "\n\n" +
        render(item) +
        "\n\n" +
        controls +
        (retry ? "\n输入无效，请重新选择。" : "") +
        "\n选择　";
      const input = (await ask(prompt)).toLowerCase();
      if (input === "q") return;
      if (input === "s") {
        skipped++;
        break;
      }
      let value;
      try {
        value = parseVote(input);
      } catch {
        retry = true;
        continue;
      }
      cast(panel, b, item.token, value);
      try {
        save(b);
      } catch (error) {
        b.votes.delete(item.token);
        throw error;
      }
      break;
    }
  }
}

// No shell history, command-line option, environment variable or redirected input for the batch secret.
export function readLine(prompt, hidden = false, input = process.stdin, output = process.stdout) {
  return new Promise((resolve, reject) => {
    const bytes = Buffer.alloc(hidden ? 128 : 16);
    let length = 0;
    const stop = (value) => {
      input.off("keypress", press);
      input.off("end", cancel);
      input.pause();
      input.setRawMode(false);
      if (value === cancelled) {
        bytes.fill(0);
        reject(cancelled);
      } else resolve(value);
    };
    const cancel = () => stop(cancelled);
    const press = (str, key) => {
      if (key.ctrl && (key.name === "c" || key.name === "d")) return cancel();
      if (key.name === "return" || key.name === "enter") {
        if (hidden) return stop(bytes.subarray(0, length));
        return stop(bytes.subarray(0, length).toString("ascii"));
      }
      if (key.name === "backspace" && length) {
        bytes[--length] = 0;
        if (!hidden) output.write("\b \b");
        return;
      }
      if (!str) return;
      if (!/^[!-~]$/.test(str)) {
        if (hidden) return cancel();
        return;
      }
      if (length === bytes.length) return cancel();
      bytes[length++] = str.charCodeAt(0);
      if (!hidden) output.write(str);
    };
    input.setRawMode(true);
    input.on("keypress", press);
    input.once("end", cancel);
    output.write(clear + prompt);
    input.resume();
  });
}
async function run(argv) {
  const { mode, ids } = parseCommand(argv);
  insist(process.stdin.isTTY && process.stdout.isTTY);
  const output = process.stdout;
  output.write("正在本地重放合成情境。请稍候。\n");
  const groups = await replay();
  emitKeypressEvents(process.stdin);
  output.write("\x1b[?1049h");
  let result;
  try {
    const secret = await readLine(
      "请主持人输入本批专用的 24–128 位随机 ASCII 口令，不含空格。输入不回显。\n请勿使用账户密码或 API 密钥。\n",
      true,
    );
    let key;
    try {
      insist(secret.length >= 24);
      key = scryptSync(secret, "WhiteLily/offline/blind/v1", 32, {
        N: 32768,
        r: 8,
        p: 1,
        maxmem: 67108864,
      });
    } finally {
      secret.fill(0);
    }
    try {
      const panel = buildPanel(groups, key);
      if (mode === "merge") {
        const [a, b] = ids.map((id) => readBallot(ballots, panel, id).ballot);
        result = JSON.stringify(combine(panel, a, b), null, 2);
      } else {
        const id = ids[0];
        ensureBallots(panel);
        let ballot, raw;
        try {
          ({ ballot, raw } = readBallot(ballots, panel, id));
        } catch (e) {
          if (e.code !== "ENOENT") throw e;
          ballot = blank(panel, id);
          raw = writeBallot(ballots, panel, ballot, null);
        }
        await reviewSession(panel, ballot, readLine, (b) => {
          raw = writeBallot(ballots, panel, b, raw);
        });
        result =
          "已保存 " +
          ballot.votes.size +
          " 项，还剩 " +
          (panel.items.length - ballot.votes.size) +
          " 项。";
      }
    } finally {
      key.fill(0);
    }
  } finally {
    if (process.stdin.isRaw) process.stdin.setRawMode(false);
    process.stdin.pause();
    output.write(clear + "\x1b[?1049l");
  }
  output.write(result + "\n");
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  run(process.argv.slice(2)).catch((error) => {
    if (error === cancelled) {
      console.error("已退出。之前确认的评分已保留。");
      return;
    }
    console.error("无法继续。请核对终端、仓库版本、口令、评委编号和评分文件。未将失败项记为通过。");
    process.exitCode = 1;
  });
}
