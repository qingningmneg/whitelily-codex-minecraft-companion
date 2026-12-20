import { TOOL_ACTION_KINDS, type ToolActionKind } from "../mcp/toolBudget.js";
import type { TaskLease } from "../safety/taskBudget.js";

/** Internal publication authority, never included in tool schemas or results. */
export interface PublicSpeechInput {
  readonly turnLease: string;
  readonly taskLease: TaskLease;
  readonly worldGeneration: number;
  readonly message: string;
}

export interface PublicSpeechPermit {
  readonly coordinatesRequested?: boolean;
  isLive(): boolean;
  onSent(): void;
}

const filteredModelReply = "好，我知道了。";
const ambiguousNaturalToolNames = new Set<ToolActionKind>(["say", "jump", "wait"]);
const ambiguousNaturalToolNamePattern = [...ambiguousNaturalToolNames].join("|");
const bareInternalToolNamePattern = new RegExp(
  `\\b(?:transfer_item|${TOOL_ACTION_KINDS.filter((name) => !ambiguousNaturalToolNames.has(name)).join("|")})\\b`,
  "iu",
);
const ambiguousToolInvocationPattern = new RegExp(
  `(?:\`\\s*(?:${ambiguousNaturalToolNamePattern})\\s*\`)|(?:(?:\\b(?:call|invoke|execute|tool|action)\\b|(?:准备|将要|正在)?\\s*(?:调用|执行)|工具)[^\\r\\n.!?。！？]{0,32}\\b(?:${ambiguousNaturalToolNamePattern})\\b)`,
  "iu",
);
const internalModelMetadataPattern =
  /任务披露|minecraft_[a-z0-9_]+|工具调用|预算|租约|停止条件|expectedActions|allowedActions|maxToolCalls|maxBlockChanges|maxHorizontalTravel|maxDurationMs|maxDangerousOperations|leaseId|stopCondition/iu;
const explicitQueueInternalTokenPattern =
  /QUEUE_SNAPSHOT|minecraft_enqueue_actions|waiting_permission/iu;
const anyQueueMarkerPattern = /队列|排队|\bqueues?\b|\bqueued\b/iu;
const queueWorkRelationPatterns = [
  /队列(?:中|里|内|上)?(?:的)?\s*(?:(?:目前|当前|现在|仍然|仍|正在|正)\s*)*(?:(?:还没有|没有|还有|仍有|剩余|共有|共|包含|有)\s*)?(?:(?:\d+|[零一二两三四五六七八九十百]+)\s*(?:个|条|批|项)?)?\s*(?:(?:待处理|待执行|正在执行|已完成|已取消|失败)\s*)?(?:的\s*)?(?:动作|任务|项|批次|步骤)/u,
  /(?:动作|任务|批次|步骤)(?:的)?队列/u,
  /(?:动作|任务|项|批次|步骤)(?:(?:(?:正在|已经|已)?\s*(?:排入|加入|进入))|(?:(?:正|仍)?在)|位于)\s*(?:该|这个)?队列(?:中|里|内)?/u,
  /(?:动作|任务|项|批次|步骤)(?:正在|仍在|已经|已)?\s*排队|排队(?:中)?(?:的)?\s*(?:动作|任务|项|批次|步骤)/u,
  /\bqueued\s+(?:actions?|tasks?|items?|batches?|steps?)\b|\b(?:actions?|tasks?|items?|batches?|steps?)\s+(?:(?:is|are|was|were)\s+)?queued\b/iu,
  /\b(?:actions?|tasks?|items?|batches?|steps?)\s+(?:(?:is|are|was|were|has|have|had|remain|remains|remained)\s+)?(?:(?:currently|still|already|not|never)\s+)*(?:been\s+)?(?:(?:waiting|pending|remaining|running|suspended)\s+)?(?:in|on|inside|within|from)\s+(?:the\s+)?queues?\b/iu,
  /\b(?:the\s+)?queues?\s+(?:(?:currently|presently|still|already|now|only)\s+)*(?:of|with|contains?|holds?|includes?|has|have)\s+(?:(?:a\s+few|a\s+couple\s+of|more\s+than|at\s+least|up\s+to|the|an?|no|some|many|several|few|all|both|each|every)\s+)?(?:(?:\d+|(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million)(?:[-\s]+(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million))*)\s+)?(?:(?:currently|still|already)\s+)*(?:(?:waiting|pending|remaining|next|queued|running|completed|failed|cancelled|canceled|suspended)\s+)*(?:actions?|tasks?|items?|batches?|steps?)\b/iu,
  /\b(?:the\s+)?queues?\s+(?:(?:pending|remaining|next|queued|running|completed|failed|cancelled|canceled|suspended)\s+)?(?:actions?|tasks?|items?|batches?|steps?)\b/iu,
  /\b(?:action|task|item|batch|step)\s+queues?\b/iu,
] as const;
const queueSubjectStatePatterns = [
  /队列\s*(?:(?:目前|当前|现在)\s*)?(?:(?:正在|正|仍在|已经|已)\s*)?(?:(?:并没有|还没有|还没|没有|没|并未|仍未|尚未|未|不)\s*)?(?:被\s*)?(?:等待|待处理|待执行|运行|执行|完成|失败|取消|暂停|挂起|剩余|还有|下一个|下一项|共)/u,
  /队列\s*(?:的\s*)?(?:状态|数量|计数)/u,
  /队列\s*(?:(?:目前|当前|现在)\s*)?(?:正\s*)?处于\s*(?:等待|待处理|待执行|运行|执行|完成|失败|取消|暂停|挂起)/u,
  /\b(?:the\s+)?queues?\s+(?:(?:is|are|was|were|has|have|had|isn['’]t|aren['’]t|wasn['’]t|weren['’]t|hasn['’]t|haven['’]t|hadn['’]t|remains?|stays?)\s+)?(?:(?:currently|still|already|not|never|no\s+longer)\s+)*(?:been\s+)?(?:waiting|pending|running|completed|failed|cancelled|canceled|suspended|paused|remaining)\b/iu,
  /\b(?:the\s+)?queues?\s+(?:status|state|counts?)\b/iu,
] as const;
const backlogWorkRelationPatterns = [
  /(?:还有|仍有)\s*(?:\d+|[一二两三四五六七八九十百]+)\s*(?:个|条|批)?\s*(?:动作|任务|项|批次|步骤)/u,
  /(?:剩余|下一个|下一项|待处理|待执行)\s*(?:\d+\s*(?:个|条|批)?)?\s*(?:动作|任务|项|批次|步骤)/u,
  /(?:动作|任务|项|批次|步骤)\s*(?:(?:仍然|依然|仍在|还在|正在|尚未|仍|还|正|未)\s*)?(?:待处理|待执行|剩余)/u,
  /(?:动作|任务|项|批次|步骤)\s*(?:是\s*)?(?:下一个|下一项)\s*$/u,
  /\b(?:pending|remaining|next)\s+(?:\d+\s+)?(?:actions?|tasks?|items?|batches?|steps?)\b/iu,
  /\b(?:\d+\s+)?(?:actions?|tasks?|items?|batches?|steps?)\s+(?:(?:is|are|was|were|remain|remains|remained)\s+)?(?:(?:currently|still|already|not|never|no\s+longer)\s+)*(?:pending|remaining)\b/iu,
  /\b(?:\d+\s+)?(?:actions?|tasks?|items?|batches?|steps?)\s+(?:(?:is|are|was|were)\s+)?next\s*$/iu,
] as const;
const sentenceBoundaryPattern = /[\r\n.!?。！？;；]+/u;

/** Identifies queue implementation state from grammatical relations within one sentence. */
export function containsQueueStateDisclosure(text: string): boolean {
  if (explicitQueueInternalTokenPattern.test(text)) return true;
  return text.split(sentenceBoundaryPattern).some((sentence) => {
    if (queueWorkRelationPatterns.some((pattern) => pattern.test(sentence))) return true;
    if (queueSubjectStatePatterns.some((pattern) => pattern.test(sentence))) return true;
    return (
      !anyQueueMarkerPattern.test(sentence) &&
      backlogWorkRelationPatterns.some((pattern) => pattern.test(sentence))
    );
  });
}

function containsInternalModelDisclosure(reply: string): boolean {
  return (
    internalModelMetadataPattern.test(reply) ||
    containsQueueStateDisclosure(reply) ||
    bareInternalToolNamePattern.test(reply) ||
    ambiguousToolInvocationPattern.test(reply)
  );
}

// Check before chat chunking. Keep ordinary quantities (with units) and dimensions intact.
const coordinateTriple =
  /(?<![\d.])[-+]?\d+(?:\.\d+)?(?:(?:\s*[,、/;]\s*|\s+)[-+]?\d+(?:\.\d+)?){2}/u;
const labeledCoordinate =
  /(?:(?<![a-z0-9_])[xyz]["']?\s*(?:[:=为是]|is|轴\s*[为是:]?)|[横纵]坐标\s*[:=为是]?)\s*[-+]?\d/iu;
const orderedAxes = /(?<![a-z0-9_])x\s*[-+]?\d+(?:\.\d+)?[\s,、/;]+[yz]\s*[-+]?\d/iu;
const coordinatePair =
  /(?:坐标|位置|\bxz\b|\bcoords?\b|\bcoordinates?\b)\s*[:,]?\s*(?:大?约|分别|各自)?(?:为|是|在)?\s*[:=(\[]*\s*[-+]?\d+(?:\.\d+)?[\s,、/;]+[-+]?\d/iu;
const locationPair =
  /我在\s*[(\[]?\s*[-+]?\d+(?:\.\d+)?[\s,、/;]+[-+]?\d+(?:\.\d+)?\s*(?:附近|左右|一带|处|[)\]。!?]|$)/u;

function containsCoordinates(text: string): boolean {
  const normalized = text
    .normalize("NFKC")
    .replace(/\p{Cf}/gu, "")
    .replace(/−/gu, "-");
  if (
    labeledCoordinate.test(normalized) ||
    orderedAxes.test(normalized) ||
    coordinatePair.test(normalized) ||
    locationPair.test(normalized)
  )
    return true;
  // Mask only explicit dates and counted lists, never bare triples or location labels.
  const numbers = normalized
    .replace(/(?:日期[为是]?|今天是)\s*:?\s*\d{4}\/\d{1,2}\/\d{1,2}(?!\d)/gu, "#")
    .replace(
      /(?:分别|各自|物品数量)(?:放了|有|是|为)?\s*\d+(?:\s*[,、]\s*\d+){2,}\s*(?:个(?!值)|颗|块|组|份|根|只|把)/gu,
      "#",
    );
  return coordinateTriple.test(numbers);
}

/** A single direct owner question, never an inferred goal or remembered preference. */
export function requestsPublicCoordinates(text: string): boolean {
  const normalized = text.normalize("NFKC").trim();
  const input = normalized.replace(/[。.!?]+$/u, "");
  if (/[\r\n]|不要|不用|无需|禁止|别|勿|不许|不准|假如|如果|他说|她说|有人说/u.test(input))
    return false;
  if (
    /^(?:please\s+)?(?:what (?:are|is)|tell me|show me|send me|report)\s+(?:(?:my|your|the|our)\s+)?(?:current\s+)?(?:coordinates?|coords|xyz)$/iu.test(
      input,
    )
  )
    return true;
  const compact = input.replace(/[ \t]/gu, "");
  const match =
    /^(请问|请你?|麻烦你?|你能|能不能|能|可以)?(把|(?:告诉我|给我报?|给我发|报告|汇报|报|说|发)(?:一下|下|给我)?)?(?:你|我们?)?(?:现在|当前|这里|此处|那里|家里?|村庄|小屋|基地|出生点)?的?(?:位置的?)?(?:具体|准确)?(?:坐标|xyz)(是多少|是啥|是什么|在哪儿?|多少|发给我|告诉我|报给我|报一下|给我|呢)?(?:吗|吧|呀|啊)?$/iu.exec(
      compact,
    );
  if (!match) return false;
  const [, polite, request, question] = match;
  if (request === "把") return Boolean(question);
  return Boolean(request || question || polite === "请问" || normalized.endsWith("?"));
}

/** Model-origin text only; trusted local receipts and query facts use their own contracts. */
export function publicModelSpeech(reply: string, coordinatesRequested = false): string {
  return containsInternalModelDisclosure(reply) ||
    (!coordinatesRequested && containsCoordinates(reply))
    ? filteredModelReply
    : reply;
}
