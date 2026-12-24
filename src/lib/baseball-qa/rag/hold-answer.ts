import type { ValidatedRagAnswer } from "./retrieve";
import { normalizeFollowup } from "../context";

export const RAG_NEUTRAL_HOLD = "이 내용은 지금 정확히 답변드리기 어렵습니다.";
export const RAG_DATE_HOLD = "작성한 답변을 자료와 대조해 검증하지 못해 안내를 보류했습니다.";
export const RAG_NUMBER_HOLD = "작성한 답변의 수치를 확인한 자료로 검증하지 못해 안내를 보류했습니다.";
export const RAG_RESPONSE_HOLD = "검증된 답변을 마련하지 못해 이번에는 정확히 안내하기 어렵습니다.";
const DRAFT_NUMBER_HOLD = "답변 초안에 확인되지 않은 숫자가 포함돼 있어 답변을 보류했습니다.";

// Only describe a delivered, recognized hold. Never quote a previous user's text.
export function explainDeliveredHold(question: string, delivered: string | null): string | null {
  // Ignore chat punctuation only at the edges; never drop topical words.
  const followup = normalizeFollowup(question).replace(/^[?？]+\s*/u, "").replace(/\s*[ㅠㅜㅋㅎ]+$/u, "");
  if (!/^왜(?:요|죠| ?그래(?:요)?| ?그런가요| ?안 ?돼(?:요)?| ?답(?:변)?(?:을)? ?못 ?해(?:요)?)?$/u.test(followup)) return null;
  if (delivered === RAG_NUMBER_HOLD || delivered === DRAFT_NUMBER_HOLD) return "앞선 답변에 검증하지 못한 숫자가 있어 그대로 알려드리지 않았어요. 예를 들어 기록이 궁금하면 선수·시즌·기록명을, 뜻이 궁금하면 용어를 적어 주세요.";
  if (delivered === RAG_DATE_HOLD) return "앞선 답변을 자료와 대조해 확인하지 못했어요. 예를 들어 어느 시즌의 어떤 경기나 규정인지 짚어 다시 물어보실 수 있어요.";
  if (delivered === RAG_NEUTRAL_HOLD || delivered === RAG_RESPONSE_HOLD) return "앞선 질문에는 확실한 답을 드리지 못했어요. 더 구체적인 이유는 확인되지 않아요. 예를 들어 궁금한 선수나 용어를 적고, 어떤 점이 궁금한지 한 가지씩 물어봐 주세요.";
  return null;
}

/** Render an existing validator decision, never reclassify the user's intent.
 * No claim that all official sources lack the fact; no claim that a clearer
 * question would supply missing evidence. Routes, reasons and guards stay intact. */
export function renderRagHold(value: ValidatedRagAnswer): string {
  if (value.kind !== "insufficient") return RAG_RESPONSE_HOLD;
  switch (value.reason) {
    // This validates model-produced calendar metadata, not the user's intent.
    // A non-date answer can carry spurious claims (e.g. a standings year).
    // Keep HOLD, but do not diagnose a missing schedule date from this reason.
    case "event_question_year_unverified":
    case "event_date_unverified": return RAG_DATE_HOLD;
    case "numeric_not_in_evidence": return RAG_NUMBER_HOLD;
    // These guards do not establish an evidence deficit: tier2 numbers are
    // blocked without comparison; GENERAL numbers may be absent from the
    // question even when the user never asked for a numeric answer.
    case "numeric_not_in_question": return DRAFT_NUMBER_HOLD;
    case "numeric_claim_ungrounded":
    case "model_insufficient": return RAG_NEUTRAL_HOLD;
    default: return RAG_RESPONSE_HOLD;
  }
}
