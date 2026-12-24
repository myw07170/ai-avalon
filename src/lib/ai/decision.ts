import type { AiDecisionKind, AiDecisionRequest as BaseRequest, AiDecisionResult } from "../game/types";
import type { HarnessOverrides } from "./harness/config";

/** 引擎提供基础请求，只有 AI 层认识可选的上下文配置。 */
export type AiDecisionRequest<K extends AiDecisionKind> = BaseRequest<K> & {
  harness?: HarnessOverrides;
};

export interface AiClient {
  decide<K extends AiDecisionKind>(req: AiDecisionRequest<K>): Promise<AiDecisionResult<K>>;
}
