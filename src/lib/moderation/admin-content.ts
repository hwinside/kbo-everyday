import { getSupabaseAdmin } from "@/lib/supabase/admin";

export const MODERATION_TYPES = ["post", "comment", "chat"] as const;
export type ModerationType = typeof MODERATION_TYPES[number];
export function isModerationType(value: unknown): value is ModerationType {
  return typeof value === "string" && MODERATION_TYPES.some(type => type === value);
}
export function moderationId(value: unknown): number | null {
  const id = typeof value === "string" && /^[1-9]\d*$/.test(value) ? Number(value) : value;
  return typeof id === "number" && Number.isSafeInteger(id) && id > 0 ? id : null;
}
export interface ModerationTarget {
  id: number;
  target_type: ModerationType;
  title: string | null;
  content: string;
  hidden: boolean;
  can_restore: boolean;
  supported: boolean;
  last_action: { hidden: boolean; reason: string; updated_at: string } | null;
}

/** Each request is bounded by the reports page's 200 rows or one explicit target. */
export async function loadModerationTargets(type: ModerationType, ids: number[]): Promise<ModerationTarget[]> {
  if (!ids.length) return [];
  if (ids.length > 200) throw new Error("too_many_targets");
  const admin = getSupabaseAdmin();
  const table = type === "post" ? "posts" : type === "comment" ? "comments" : "chat_messages";
  const columns = type === "post" ? "id,title,content,is_hidden,board_type" : type === "comment" ? "id,content,is_hidden" : "id,content,deleted_at,deleted_by";
  // query-guard: bounded -- explicit unique target IDs, at most 200.
  const [targets, states, originals] = await Promise.all([
    admin.from(table).select(columns).in("id", ids),
    admin.from("content_moderation_state").select("target_id,hidden,reason,updated_at").eq("target_type", type).in("target_id", ids),
    // query-guard: bounded -- at most 200 explicit message IDs, one original per ID.
    type === "chat" ? admin.from("moderated_chat_originals").select("message_id,content,hidden_at").in("message_id", ids) : Promise.resolve({ data: [], error: null }),
  ]);
  for (const result of [targets, states, originals]) if (result.error) throw new Error(["PGRST205", "42P01"].includes(result.error.code) ? "moderation_schema_missing" : "moderation_lookup_failed");
  const stateMap = new Map((states.data ?? []).map(row => [row.target_id, row]));
  const originalMap = new Map((originals.data ?? []).map(row => [row.message_id, row]));
  return (targets.data as unknown as Array<Record<string, unknown>> ?? []).map(row => {
    const id = row.id as number;
    const original = originalMap.get(id);
    const hidden = type === "chat" ? row.deleted_at != null : row.is_hidden === true;
    const supported = type !== "post" || !["announcement", "news"].includes(String(row.board_type));
    const canRestore = type !== "chat" || !!(original && row.deleted_by == null && row.content === "삭제된 메시지입니다" && new Date(original.hidden_at).getTime() === new Date(String(row.deleted_at)).getTime());
    return { id, target_type: type, title: typeof row.title === "string" ? row.title : null,
      content: original?.content ?? String(row.content ?? ""), hidden, supported,
      can_restore: supported && hidden && canRestore, last_action: stateMap.get(id) ?? null };
  });
}
