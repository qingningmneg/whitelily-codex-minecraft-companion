import { z } from "zod";

// Only these values may cross the desktop boundary. Never retain a provider response,
// URL, proxy configuration, error message or credential in the diagnostic.
export const modelIssueSchema = z
  .object({
    provider: z.enum(["deepseek", "local", "openai"]),
    reason: z.enum([
      "refused",
      "disconnected",
      "dns",
      "timeout",
      "certificate",
      "auth",
      "access",
      "quota",
      "rate",
      "busy",
      "service",
      "request",
      "invalid",
      "local_order",
      "local_limit",
      "stopped",
      "unavailable",
    ]),
    seconds: z.number().int().min(0).max(86400).optional(),
  })
  .strict();
export type ModelIssue = z.infer<typeof modelIssueSchema>;
export type ModelReason = ModelIssue["reason"];

export class ModelTransportError extends Error {
  constructor(readonly reason: ModelReason) {
    super(
      reason === "auth" || reason === "access"
        ? "authentication required"
        : "model transport rejected",
    );
  }
}

export function networkReason(error: unknown): ModelReason | undefined {
  // Node fetch wraps socket errors in TypeError.cause. Never inspect arbitrary text.
  let current = error;
  for (let depth = 0; depth < 3 && current && typeof current === "object"; depth++) {
    if (current instanceof Error && current.name === "TimeoutError") return "timeout";
    const code = "code" in current ? current.code : undefined;
    switch (code) {
      case "ECONNREFUSED":
        return "refused";
      case "ECONNRESET":
      case "EPIPE":
      case "ENETUNREACH":
      case "EHOSTUNREACH":
      case "UND_ERR_SOCKET":
        return "disconnected";
      case "ENOTFOUND":
      case "EAI_AGAIN":
        return "dns";
      case "ETIMEDOUT":
      case "UND_ERR_CONNECT_TIMEOUT":
      case "UND_ERR_HEADERS_TIMEOUT":
      case "UND_ERR_BODY_TIMEOUT":
        return "timeout";
      case "CERT_HAS_EXPIRED":
      case "CERT_NOT_YET_VALID":
      case "UNABLE_TO_VERIFY_LEAF_SIGNATURE":
      case "ERR_TLS_CERT_ALTNAME_INVALID":
      case "UNABLE_TO_GET_ISSUER_CERT_LOCALLY":
      case "DEPTH_ZERO_SELF_SIGNED_CERT":
      case "SELF_SIGNED_CERT_IN_CHAIN":
        return "certificate";
    }
    current = "cause" in current ? current.cause : undefined;
  }
  return undefined;
}

export function apiReason(status: number): ModelReason {
  switch (status) {
    case 401:
      return "auth";
    case 403:
      return "access";
    case 402:
      return "quota";
    case 408:
    case 504:
      return "timeout";
    case 429:
      return "rate";
    case 503:
      return "busy";
    default:
      if (status >= 500) return "service";
      if (status >= 400) return "request";
      return "invalid";
  }
}

export function modelProvider(model: string | undefined): ModelIssue["provider"] {
  if (model === "deepseek-chat" || model === "deepseek-reasoner") return "deepseek";
  if (model === "qwen3:8b") return "local";
  return "openai";
}
export function gameModelNotice(issue: ModelIssue, paused: boolean): string {
  const local = issue.provider === "local";
  const provider = local
    ? "本机 Qwen3"
    : issue.provider === "deepseek"
      ? "DeepSeek API"
      : "ChatGPT";
  const reasons: Record<ModelReason, string> = {
    refused: " 连接被拒绝，请检查网络和代理是否正常运行。",
    disconnected: " 连接中断，请检查网络后重试。",
    dns: " 域名解析失败，请检查网络或 DNS。",
    timeout:
      (issue.seconds !== undefined ? " 累计等待 " + issue.seconds + " 秒后超时" : " 响应超时") +
      (local ? "，请检查本机负载后重试。" : "，可能是网络较慢或服务繁忙。"),
    certificate: " 证书验证失败，请检查系统时间和代理设置。",
    auth: " 认证失败，请在软件的 AI 模型设置里检查密钥。",
    access: " 拒绝访问，请检查账号和模型权限。",
    quota: " 返回额度不足提示，请在软件里检查余额或可用额度。",
    rate: " 请求过于频繁，请稍后再试。",
    busy: " 服务繁忙，请稍后重试。",
    service: " 服务端出错，请稍后重试。",
    request: " 未接受这次请求，请检查模型设置。",
    invalid: " 回复格式异常，请重试。",
    local_order: " 的请求顺序有误，白百合已停止处理这条指令。请重新发送。",
    local_limit: " 的本轮请求次数已达上限。请把剩余任务分步发送。",
    stopped: local
      ? " 推理进程已停止，请检查本机资源并重启白百合。"
      : " 服务已断开，请检查登录状态。",
    unavailable: local
      ? " 暂不可用，请检查模型文件和本机负载。"
      : " 暂不可用，请检查网络和模型设置。",
  };
  return provider + reasons[issue.reason] + (paused ? "我已安全暂停，排查后可点“恢复对话”。" : "");
}
