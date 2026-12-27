import type { RecentDialogueLine } from "./recentDialogue.js";

// A personal anecdote is not a request to deliver whatever object it mentions.
// These cues can only narrow an idle turn to speech. An independent game request,
// a choice after an offer, or a message about game state needs the full router.
const gameContext =
  /耐久|物资|周围|附近|身边有|原地|饥饿|状态|手里|你.{0,4}(?:多少血|身上|在哪|位置|多远|有没)|离我|几步|武器|游戏|方块|背包|物品栏|手持|手上|盔甲|装备|合成|工作台|炉子|熔炉|箱子|木桶|农田|小麦|村民|僵尸|苦力怕|怪物|血量|饱食|掉落|捡到|传送|坐标|几格|钓鱼|鱼竿|种子|煤炭|矿石|原木|木板|火把|圆石|熟鳕鱼|末影|下界|营地|任务|权限|指令|口令|命令|工具|存档|联机|天气|下雨|晴天|雷雨/iu;
const directive =
  /(?:想|要|得|需要)让你|陪我(?:去)?(?:钓|走|跑|挖|看|去|找|采)|绕着?我|跟着我|跟我走|跟上|带我|过来|看着我|跳一|给我|帮忙|赶紧|拿出|弄点|吃的|往.{0,5}走|停下|停止|取消|别再|别动|先别|不要再|(?<![一二两三四五六七八九十\d])(?:把|将)[^，,。！？]{1,20}(?:放|扔|丢|存|拿|交|烧|挖|拆|做成)|(?:放|丢|扔|交|递|送|拿)(?:给|到|进|入)/u;
// Requests often follow an unrelated social clause ("我下班了，…").
// Check every clause, including polite requests and directions.
const physicalRequest =
  /跟随|钓鱼|钓点|钓条|跟在|带个?路(?!的人)|守着|保护我|转身|面朝|面向|朝我|清点|收集|采集|挖矿|砍树|建造|巡逻|攻击|打怪|吃点东西|吃一[个份块条]|开采|捡起|穿上|脱下|[往朝向].{0,6}(?:走|跑|转|看|移动)|走.{1,3}步|慢一?点走|[你请帮替].{0,10}(?:跳|跑|站|走|砍|挖|钓|建|搭|修|烤|煮|吃|杀|捉|照明|关上|开门|拿|放|扔|捡|整理|装备|回来|守|跟|移动|远离|靠近|后退|上前|拐弯)/u;
const directAction =
  /^(?:白百合|WhiteLily)?(?:你|帮我|替我|麻烦|请|能不能|能|可不可以|可以|不如|顺手|顺便|现在|然后|再|先|接着|继续|快|一起|咱们|我们|去|来|就|也|还|想让你|让你|给|帮|不|别){0,6}(?:把|将|跟|走|跑|回(?!想|忆|答|顾|复)|动|看|望|盯|转|面向|跳|蹲|站|停|靠近|找|采|挖|拿|交|取|丢|给|放|收|存|带|扔|拾|砍|杀|打(?!算)|钓|吃|喝|做|用|烧|煮|穿|建|搭|种|浇|睡|去|查|清|装|开(?!头)|关|过来|攻击|前进|后退)/iu;
const composition =
  /拟(?:条|一条|一段)|该写|再念一遍|(?:把|将).{1,28}(?:写进|写成|写在|编成|缩成|改写|写到|说成)|用.{1,4}句话|(?:写|拟|编|讲|说|润色).{0,4}(?:句|段|信|文案|标题|短诗|短信|台词)/u;
export function asksForAction(text: string) {
  return (
    directive.test(text) ||
    physicalRequest.test(text) ||
    text
      .replace(/\s+/gu, "")
      .split(/[，,。！？!？?；;：:、]/u)
      .some(
        (part) =>
          !/^(?:(?:带路|拿东西|开车|工作|带队)的[人是]|带上.{0,12}(?:名字|称呼|标题)|拿回来.{1,10}是|不用发|用.{1,4}句话|(?:就|只).{1,6}记(?:录)?.{0,8}有没有)/u.test(
            part,
          ) &&
          !composition.test(part) &&
          directAction.test(part),
      )
  );
}
const advice =
  /(?:有没|想|什么|别的).{0,20}(?:办法|方法|主意|建议|窍门)|哪[个种样].{0,6}(?:方便|合适|好|省事)|归[你我她他]|什么颜色|哪种颜色|怎么(?:办|说|写|回复|回他|回她|想|解释|表达|开口|安慰|道歉|安排|形容)|如何(?:说|写|回复|表达)|你(?:觉得|认为|会选)|怎么回事|怎么理解|怎么评价|是不是.{0,10}(?:意思|问题|太|有点)/u;
const socialResolution =
  /^(?:这下|这次|现在|终于|总算|已经)?(?:说清楚|讲清楚|搞清楚|想明白|弄明白|我懂|我明白)了[啦吧啊呢呀]?[。!！~～]?$/u;
// A textual edit may use the same verbs as moving an item. Remove only
// the editorial clause before looking for any independent physical request.
const edit =
  /(?:帮我|请你|麻烦你)?(?:带上|用)(?:它|这个名字|上面的话|这个称呼)(?:来)?(?:写|拟|编|想)(?:一?个|一[条句段])?[^，,。！？]{0,12}(?:标题|题目|开头|结尾|文案)|(?:请)?给我(?:一[个份版])?[^，,。！？]{0,10}(?:开头|结尾|稿子|短文|段落)|给[^，,。！？]{1,12}写[^，,。！？]{0,10}(?:标签|标语|寄语|说明)|(?:把|将)[^，。！？,]{0,10}(?:署名|标点|标题|落款|句子|台词|段落)[^，。！？,]{0,6}(?:放在|放到|移到)[^，。！？,]{0,8}(?:末尾|结尾|开头|行首|最后)|(?:只)?给我(?:一[个份版])?(?:版本|落款|成稿|文案|台词|标题)|给[^，。！？,]{1,8}加[一]?条[^，。！？,]{0,16}(?:规定|规则)|把顺序(?:倒过来|反过来)/u;
const personalChoice =
  /我(?:重新)?(?:选了|看中|挑中|挑了|选中)|当参考|拿来参考|我想拿.{0,5}拍|我有(?:一|二|两|几|个|些)|好不好|哪[个种]更|我有.{0,6}和|我在想|想买|我要买|买回|[得该要应]付多少|多少钱|多少[元钱]|选(?:退款|退货|补发|换货)/u;
const creativeContext =
  /方案|想法|选项|候选|图案|设计|点子|装饰|打算画|两种|题目|创意|主题|台词|署名|构思|纠结/u;
const choice =
  /^(?:算了[，,]?)?(?:要不|还是|那就|决定|干脆|我想)(?:改用|用|换成|改成|选|挑)[^，,。！？?!]{1,14}[吧啊呀]?[。！!]?$/u;
const personal =
  /上班|下班|加班|工作|同事|同学|同桌|室友|邻居|朋友|家里|家人|房东|合租|学校|老师|考试|作业|出差|地铁|高铁|公交|飞机|车站|旅行|演出|比赛|演唱会|面试|约会|生日|礼物|快递|外卖|手机|微信|短信|消息|照片|笔记本|日记|手账|标题|开头|结尾|取名|名字|尴尬|心情|难过|失望|紧张|害怕|担心|委屈|开心|生气|高兴|兴奋|心里|喜欢|我(?:妈|爸|姐|哥|弟|妹|表|姨|姑|家|俩|们俩)|表[兄弟姐妹]|姐姐|哥哥|弟弟|妹妹|昨天|前天|去年|小时候|我今天|我刚才|我这次|我第一次/u;
const narrative =
  /^(?:我(?:读|念|写|跟|和|的|决定|自己|用|走到|最|本来|原来|以前|还是|想起|不知|准备|打算|其实|刚|昨|今天|明天)|[他她它]们?|说回|说到|后来|原来|结果|刚才|刚刚|等等|其实|对了|等下|这下|今天|明天|今晚|本来|如果|假如|要是|换成|当时|还有|这回)|(?:^|[，,])我得|(?:^|[，,])打算|(?:量|算|写|念|买|听|看|想|拿)错了|靠谱|可行|同意这个办法|说反了|记错了|说错了|怎么(?:说|写|办)|你觉得|你认为|你会.{1,8}还是|为什么|什么意思|怎么办|怎么样|有没有道理|够不够|合适吗|建议|安慰|吐槽|聊聊|怎么开口/u;

export function everydayExchange(message: string, recent: readonly RecentDialogueLine[]): boolean {
  const s = message.trim();
  // Social division of work and personification are not commands to the avatar.
  if (
    !gameContext.test(s) &&
    ((/^(?:那|还是)?(?:就|先)?各(?:管|做|写|负责|用|选)一(?:边|半|份|个|块|盏|张|部分)(?:好了|吧|算了)?[。！!]?$/u.test(
      s,
    ) &&
      recent.some(
        (r) =>
          r.role === "owner" &&
          !gameContext.test(r.text) &&
          /归我|归她|归他|分工|同事|我和|我跟|各自|我俩|我们俩/u.test(r.text),
      )) ||
      (/^(?:[开例班组]会|聚会|上课|排练|演出)(?:时|的时候|上)?(?:请|让|叫)[它他她].{0,10}(?:报告|发言|演讲|介绍|主持|表演)(?:怎么样|好吗|合适吗)[?？]?$/u.test(
        s,
      ) &&
        !directive.test(s)))
  )
    return true;
  if (
    edit.test(s) &&
    !gameContext.test(s) &&
    !asksForAction(s.replace(new RegExp(edit, "gu"), "文字"))
  )
    return true;
  if (
    !/\p{Script=Han}/u.test(s) ||
    s.length < 5 ||
    asksForAction(s) ||
    /陪我聊|故事|笑话|接龙|原话|转述|叫我|称呼|代替|之前说过|你上次|我要吃|饿了|有点饿|我想吃|你更想|选择第|第[一二三四两\d]种/u.test(
      s,
    )
  )
    return false;
  // Stating the contents of one's own bag or listing notes is different
  // from asking the companion to inspect the world.
  if (
    /^我(?:的)?背包里(?:就|有|只有|装着)[^?？吗呢你帮请]*[一二两三四五六七八九十\d][件把条本份个][^?？吗呢你帮请]*[。！]$/u.test(
      s,
    ) ||
    /^(?:只记|只写|只记录|只需要写)[^？?你请帮]+[、][^？?你请帮]+[。！]$/u.test(s)
  )
    return true;
  if (/^我(?:决定|打算|准备|还是)[^你，,。！？?]{0,16}(?:看风景|拍照|散步|观光)[。！]?$/u.test(s))
    return true;
  if (gameContext.test(s)) return false;
  if (
    /^[\p{Script=Han}]{2,7}(?:[、，,][\p{Script=Han}]{2,7}){2,5}[。！]?$/u.test(s) &&
    recent
      .slice(-4)
      .some(
        (r) =>
          r.role === "owner" &&
          /(?:[三四五六几\d]样|列举|举例|说说|列出|看到的)/u.test(r.text) &&
          !gameContext.test(r.text),
      )
  )
    return true;
  if (composition.test(s) || advice.test(s)) return true;
  if (
    /你.{0,4}(?:能|可以|愿意|在|去哪)|请你|麻烦你|希望你|帮我|替我|给点|捡|扔|丢|来点|继续|照做|前进|后退|归还|移动|你自己|你去|回来吧|回家吧/u.test(
      s,
    )
  )
    return false;
  // A complete statement without a game subject, request, or selection is
  // speech. Keep terse fragments and implicit proposals on the normal route.
  if (
    s.length >= 9 &&
    /[。！]$/u.test(s) &&
    !/白百合|你|主人|咱们|我们|可以|帮|请|麻烦|让|能否|需要|想要|来一|那个|这个吧|前者|后者|第.{1,2}个|上次|再来|还是要|停|拿着|食物|生命|方向|吃点|睡觉|面前|造个|弄个|跳|进度|位置|回去|回家|多少|有没|记忆/u.test(
      s,
    ) &&
    !/^(?:嗯|就|好的|要|行|行吧|同意|确认|随便|对呀|好呀|算了)[，,]/u.test(s)
  )
    return true;
  if (personalChoice.test(s)) return true;
  if (personal.test(s) || (s.length >= 7 && narrative.test(s))) return true;
  const owners = recent.filter((x) => x.role === "owner").slice(-3);
  if (
    choice.test(s) &&
    owners.some(({ text }) => creativeContext.test(text) && !gameContext.test(text))
  )
    return true;
  return (
    owners.some(({ text }) => !gameContext.test(text) && personal.test(text)) &&
    (narrative.test(s) ||
      /时间|几点|几分|说|写|计划|[长宽高]度|分钟|小时|厘米|公斤|颜色|怎么|后来|语气|帮.{0,6}想/u.test(
        s,
      ))
  );
}

// A clarification is not necessarily about a game task. Require evidence
// from the owner's words, never the model's previous interpretation.
const realWorld =
  /末班|一班车|最后一班|赶车|车票|换票|退票|坐车|客栈|邮局|退房|酒店|旅馆|行李|明信片|观景台|拍照|潮水|涨潮|地下.{0,3}层|琴盒|音乐会|开场白|每首|情书|手写|试握|花枝|花瓶|瓶高|咖啡店|烤箱|上下火|原味|馄饨|喝汤|口味|打包寄|寄件|颜色|配色|绘画|露营/u;
const personalPlan =
  /^(?:(?:背包|行李|东西|包裹|琴盒|箱子)(?:归我|我(?:自己)?来(?:拿|背|提|搬))|我(?:自己)?来负责[^，,。！？你]{1,12}|我(?:打算|想|准备)给.{1,6}带[^，,。！？你]{1,8}|(?:我要是|要是|如果).{0,6}(?:退房|赶车).{0,10}背包.{0,4})[。！!]?$/u;
const socialDetail =
  /^(?:(?:先|再|然后|接着|就|然后再)?去?(?:坐车|搭车|换票|回酒店|投明信片|退房|取行李)|送给.{0,10}(?:朋友|同学|同事|家人)|给[他她]留.{0,8}(?:味|口味)|先不剪|拿在旁边比一?下|拿哪个颜色的|哪[个件样]要跟着我走)[？?！!。]?$/u;

export function socialContinuation(message: string, recent: readonly RecentDialogueLine[]) {
  const s = message.trim();
  if (
    /你|白百合|帮我|给我|让我|替我|请问|继续|照做|授权|允许|记住|记下|记忆|称呼|叫我|原话|转述|[“”「」"]|前者|后者|第.{1,2}[个种]|我饿|我想吃|吃点东西/u.test(
      s,
    )
  )
    return false;
  if (personalPlan.test(s) && !asksForAction(s)) return true;
  if (
    /^(?:我们|我)(?:决定|打算|准备)走.{1,6}的[。！!]?$/u.test(s) ||
    /^走.{1,4}了(?:怕|担心|可能|就会)[^，,。！你]{2,12}[。！!]?$/u.test(s)
  )
    return !gameContext.test(s);
  if (gameContext.test(s)) return false;
  const context = recent.filter((r) => r.role === "owner").slice(-3);
  const onTopic =
    realWorld.test(s) || context.some((r) => realWorld.test(r.text) && !gameContext.test(r.text));
  if (onTopic) {
    const clauses = s.split(/[，,；;。]/u).filter(Boolean);
    if (clauses.some((c) => !socialDetail.test(c) && asksForAction(c))) return false;
    if (clauses.some((c) => socialDetail.test(c))) return true;
    if (
      /^(?:那就|要不|干脆|我们|我也|来接我|只在|能不能换|行[，,])|(?:提早|提前|改成|换成|缩[短小]?一点|摆放位置|试握|坐车|馋了)/u.test(
        s,
      )
    )
      return true;
  }
  return (
    everydayExchange(s, recent) &&
    (onTopic || creativeContext.test(s) || /[、，,].+[、，,]/u.test(s))
  );
}

// Keep the provider-independent restriction narrow. A model proposing a physical
// step here must not override a statement about the speaker's own plans.
export const personalSpeech =
  "主人在聊自己的事或请求文字表达。按主人给出的情况直接回应，不要在游戏内替他行动、查询或改变记忆。";
export function isPersonalSpeech(message: string) {
  if (socialResolution.test(message)) return true;
  return (
    (composition.test(message) ||
      edit.test(message) ||
      /(?:^|[，,])我(?:重新选了|看中的是|刚才说反|得想办法|自己会|决定自己|打算自己|想自己|自己去)/u.test(
        message,
      )) &&
    !/记住|记忆|以后叫|叫我|记下|偏好/u.test(message) &&
    everydayExchange(message, [])
  );
}

// A local receipt can be a bad example for a small model to imitate. Keep
// normal speech with its speaker, omitting only completed mechanical exchanges.
// This view is used after deciding the turn is speech-only, never for routing.
const mechanical =
  /^(?:我先核对 \d+ |你捡到了 \d+ |刚才我确认你捡到了 |已把 \d+ .+存入|(?:最近|面前)的(?:熔炉|箱子|木桶)在（|我看向你了。$|好，已停止，不再转移物品。$|要我把 \d+ .+丢给你吗？$)/u;
export function conversationalLines(recent: readonly RecentDialogueLine[]) {
  const remove = new Set<number>();
  for (const [i, r] of recent.entries()) {
    if (r.role !== "companion" || !mechanical.test(r.text)) continue;
    remove.add(i);
    if (i > 0 && recent[i - 1]?.role === "owner") remove.add(i - 1);
  }
  return recent.filter((_, i) => !remove.has(i));
}
