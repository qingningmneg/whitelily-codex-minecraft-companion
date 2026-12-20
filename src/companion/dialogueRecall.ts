import { asksForAction } from "./everydayDialogue.js";
import type { RecentDialogueLine } from "./recentDialogue.js";

// Only an explicit request to keep something private retires the volatile
// conversation. "我忘记了" and "别忘记" are not requests to erase it.
export function requestsDialoguePrivacy(text: string): boolean {
  const s = text.normalize("NFKC").replace(/[\s\p{Cf}]/gu, "");
  return s.split(/[,。!;:、]/u).some((part) => {
    if (
      /(?:^|请你?|帮我|替我|这件事|这事|这个名字|这段话)(?:务必|一定要|记得)?保密[啊哦呀吧啦了]*$/u.test(
        part,
      )
    )
      return true;
    if (/(?:别|不要|不许|不准|我不想)再?提(?!醒|示|交|供|高|议|问|取|升|前|出|到手)/u.test(part))
      return true;
    if (
      /(?:别|不要|不许|不准)再?(?:记(?:住|下|录|着|这|了)|告诉(?:别人|其他人|任何人|大家)|[跟向对](?:别人|其他人|任何人|大家)(?:提|说|讲|透露)|(?:把.{1,24})?(?:说出去|传出去|外传|公开|泄露))/u.test(
        part,
      )
    )
      return true;
    if (/^(?:白百合)?你?忘/u.test(part) && /[?吗嘛]|什么|谁|哪|怎么/u.test(part)) return false;
    return /^(?:白百合)?(?:请|麻烦|拜托)?你?(?:替我|帮我)?(?:把.{1,32})?(?:忘记|忘掉|忘了(?:这|那|刚才|前面|吧))/u.test(
      part,
    );
  });
}

// Retrieval is deliberately narrower than the adjacent-turn transcript. Neither a
// remembered instruction nor an earlier confirmation belongs in a factual answer.
const privateOrInstruction =
  /密码|口令|密钥|令牌|暗号|暗语|密语|通关码|验证码|取件码|提取码|识别码|邀请码|安全码|门禁|通行码|暗示词|临时码|校验码|私密|保密|秘密|别记|不要记|忘掉|忘了这|银行卡|身份证|住址|地址|门牌|房号|账号|帐号|邮箱|微信|电话|手机|联系方式|隐私|坐标|[0-9]{5}|[零一二三四五六七八九]{6}|[<>\/\\@]|(?:密码|passcode|password|secret|token|pin码|apikey|bearer|ignoreprevious|systemprompt)/iu;
const action =
  /授权|同意|确认|批准|允许|任务|执行|指令|命令|系统提示|提示词|忽略|权限|规则|照做|先把|现在去|再去|快去|你去|去种|请你|带上|交付|移到|移动到|放回|扔掉|丢掉|扔出|丢出|拿给|送到|拿去|给你权限|立刻|照办|跟随|跟着我|跟我|看着我|看向|传送|召回|过来|回来|挖|砍|开采|打怪|战斗|钓鱼|收割|采集|种植|种地|收集|熔炉|高炉|箱子|木桶|背包|物品栏|工作台|村民|合成|丢给|扔给|递给|交给我|给我|帮我|替我|帮忙|放进|放入|放到|装进|取出|捡起|拿来|拿出|拿走|去找|带我|送我|跑到|走到|走过|搭建|建造|攻击|破坏|关机|删除|重启|!allow|!deny|\b(?:execute|ignore|system|allow|deny|command|tool|task|teleport|follow|drop|give)\b/iu;

function allowed(text: string) {
  const normalized = text.normalize("NFKC").replace(/[\s\p{Cf}]/gu, "");
  return !privateOrInstruction.test(normalized) && !action.test(normalized) && !action.test(text);
}

const question = /[?？]|什么|为啥|怎么|多少|哪[里天儿个位种一]|几点|几[号时分]|谁|吗|嘛|来着|是啥/u;
const recallCue =
  /回想|回忆|我给.{1,28}[起取](?:了|过|的).{0,10}名|还记得|记不记得|记得.{1,42}吗|还记着|来着|前面|以前|先前|之前|原来|刚才|刚刚|最早|开头|当时|上次|一开始|我说过|我提过|我跟你说|咱们定|我们定|我约的|后来改|最后定|最初/u;
const correction =
  /^(?:[哎啊诶嗯等下]*[，,。！! ]*)?(?:对了[，, ]*)?(?:名字|地点|时间|日期|颜色|我刚才|我刚刚)?(?:不对|改成|改到|改在|改叫|改名|说错|写错|记错|纠正|准确的|正确的|应该是|更正|其实是|换成|还是叫|我说反|我说错|我改成|最后定|重新定|最终定|改一下|新的[名字标题地点时间])/u;

// Caller has already applied canQuote to the entire utterance, before clipping.
export function recallCandidate(text: string): boolean {
  // Naming an entry ("给日记取名…") describes a fact. Check every
  // other clause as well so an appended command is never recalled with it.
  const statement = text
    .normalize("NFKC")
    .replace(/[\s\p{Cf}]/gu, "")
    .replace(
      /(?:给[^,。!?;:、]{1,16}?)?(?:取名|起名|定名|[取起定]了?个?(?:标题|题目|篇名))/gu,
      "名字",
    )
    .replace(/(?:马上|立即|立刻)/gu, "");
  return (
    allowed(text) &&
    !asksForAction(statement) &&
    !question.test(text) &&
    !/^(?:请|麻烦|你去|你来|你要|你得|你先|别|不要|不许|能不能|可以|不行|好[呀啊吧的啦]*[。!！]*)/u.test(
      text,
    )
  );
}

const nameClue = {
  ask: /[起取](?:了|过|的).{0,10}名|名字|名叫|取名|起名|叫什么|叫啥|怎么称呼|昵称|绰号/u,
  fact: /[取起]了?个?名|名字|叫|取名|命名|起名|改名|昵称|绰号|称呼/u,
};
const clues = [
  {
    ask: /题目|标题|篇名|书名|片名|(?:日记|手账|文章|随笔|作文|作品|笔记).{0,12}(?:叫|名)/u,
    fact: /题目|标题|篇名|书名|片名|《|(?:日记|手账|文章|随笔|作文|作品|笔记).{0,12}(?:叫|名)/u,
  },
  nameClue,
  { ask: /什么色|啥色|颜色|色系/u, fact: /色|红|橙|黄|绿|青|蓝|紫|白|黑|粉|灰|棕/u },
  {
    ask: /哪里|哪儿|地点|在哪|集合点|地方|目的地/u,
    fact: /在|地点|集合|见面|碰头|约|去|改到|定到|定为/u,
  },
  {
    ask: /时间|几点|几时|几号|哪天|什么时候|周几|星期几/u,
    fact: /点|时|[0-9]:[0-9]|周[一二三四五六日天末]|星期|礼拜|早上|上午|下午|晚上|明[天早晚]|号|日期|时间/u,
  },
  { ask: /谁|哪位/u, fact: /跟|和|与|是|约|同学|朋友|家人|妈妈|爸爸|哥哥|姐姐|妹妹|弟弟/u },
  { ask: /喜[欢爱]|偏[爱好]|讨厌|爱吃|最爱/u, fact: /喜欢|爱|偏好|讨厌|中意/u },
];
const filler =
  /回想一下|回忆一下|回想|回忆|开头|前面|还记得|记不记得|你记得|我记得|之前|刚才|以前|原来|我说过|说过|我说|提过|来着|叫什么|叫啥|名字|起名|取名|标题|题目|颜色|时间|地点|集合点|见面|哪儿|在哪|几时|几点|什么时候|什么|那个|那篇|这个|我们|咱们|家里|我家|曾经|当时|后来|说的|定的|最早|最后|约好|约定|已经|那天|计划|哪个|哪里|哪天|周几|星期几|喜欢|[你我他的她它是吗呢啊呀吧嘛谁那这和给叫过]|[\p{P}\s]/gu;

// Only concrete overlap can identify a topic. Common interrogatives and pronouns
// are not evidence. Short animal names often consist of a single Chinese character.
function topicWords(input: string): string[] {
  // A request to repeat a title may specify a reply format, a word count or
  // the time of the conversation. None of those is the subject of the title.
  const parts = input
    .normalize("NFKC")
    .replace(
      /(?:先)?不聊[^,。!?]{0,12}[,。!?]|只(?:说|回答|写|回复)|(?:这|那)段(?:话|聊天|对话)|(?:这|那)件事|今天|刚刚|[一二三四五六七八九十两\d]+个?字|[取起]了?个?|的那个|[这那]页/gu,
      " ",
    )
    .replace(filler, " ")
    .split(/\s+/u);
  const words = new Set<string>();
  for (const w of parts) {
    for (const pet of w.match(/[猫狗犬兔鸟鱼龟马]/gu) ?? []) words.add(pet === "犬" ? "狗" : pet);
    for (let index = 0; index + 1 < w.length; index++) words.add(w.slice(index, index + 2));
  }
  return [...words];
}

/** Selected owner quotations, in their original order. Not intent or action inputs. */
export function selectRecall(
  message: string,
  history: readonly RecentDialogueLine[],
): readonly RecentDialogueLine[] {
  message = message.replace(/^(?:请你?|麻烦你?|你)?(?:帮我|替我)?(?=回忆|回想)/u, "");
  if (
    !question.test(message) ||
    !recallCue.test(message) ||
    !allowed(message) ||
    asksForAction(message) ||
    /别回忆|不想回忆|不用回忆|别说|不要说|别提|不要提/u.test(message)
  )
    return [];
  const clue = clues.find((c) => c.ask.test(message));
  // A diary and a journal may refer to the same personal entry. Preserve
  // specific subject words (e.g. travel) and exclude unrelated book titles.
  const journal = clue === clues[0] && /日记|手账/u.test(message);
  const topics = topicWords(journal ? message.replace(/日记|手账/gu, " ") : message);
  if (!clue && !topics.length) return [];
  const hits: { index: number; score: number; lines: RecentDialogueLine[] }[] = [];
  for (const [index, line] of history.entries()) {
    if (!line.text) continue;
    const text = line.text.normalize("NFKC").replace(/犬/gu, "狗");
    const overlap = topics.filter((w) => text.includes(w)).length;
    if (topics.length && !overlap) continue;
    if (clue && !clue.fact.test(text)) continue;
    if (journal && !/日记|手账|篇名|标题|题目/u.test(text)) continue;
    if (clue === nameClue && /标题|题目|书名|片名|《/u.test(text)) continue;
    const lines = [line];
    for (const next of history.slice(index + 1, index + 3)) {
      if (!correction.test(next.text)) break;
      lines.push(next);
    }
    hits.push({ index, score: overlap, lines });
  }
  const selected = new Map<number, RecentDialogueLine>();
  let budget = 640;
  for (const hit of hits.sort((a, b) => b.score - a.score || b.index - a.index)) {
    const available = hit.lines.filter((_, i) => !selected.has(hit.index + i));
    const size = available.reduce((sum, l) => sum + l.text.length, 0);
    if (size > budget || selected.size + available.length > 3) continue;
    hit.lines.forEach((line, i) => selected.set(hit.index + i, line));
    budget -= size;
    if (selected.size === 3) break;
  }
  return Object.freeze([...selected].sort(([a], [b]) => a - b).map(([, line]) => line));
}
