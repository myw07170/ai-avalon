import type { AiDecisionKind, AiDecisionRequest as BaseRequest, AiDecisionResult as BaseResult } from "../game/types";
import type { MemoryUpdate } from "./harness/belief";
import type { MemoryContext } from "./harness/memory-context";
import type { HarnessOverrides } from "./harness/config";

/** 引擎提供基础请求，只有 AI 层认识可选的上下文配置。 */
export type AiDecisionRequest<K extends AiDecisionKind> = BaseRequest<K> & {
  experience?: import("./harness/experience/selection").Item[];
  harness?: HarnessOverrides;
  memory?: MemoryContext;
};

export type AiDecisionResult<K extends AiDecisionKind> = BaseResult<K> & {
  usedExperienceIds?: string[];
  invalidExperienceIds?: boolean;
  memoryUpdate?: MemoryUpdate;
  memoryUpdateValidationFailed?: boolean;
};

export interface AiClient {
  decide<K extends AiDecisionKind>(req: AiDecisionRequest<K>): Promise<AiDecisionResult<K>>;
}
