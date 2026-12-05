import { NextRequest, NextResponse } from "next/server";
import { isAdminAuthedRequest } from "@/lib/admin/pin";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { isModerationType, loadModerationTargets, moderationId } from "@/lib/moderation/admin-content";

export const dynamic = "force-dynamic";
const reply = (data: unknown, status = 200) => NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });
export async function GET(req: NextRequest) {
  if (!(await isAdminAuthedRequest(req))) return reply({ error: "Unauthorized" }, 401);
  const type = req.nextUrl.searchParams.get("targetType");
  const id = moderationId(req.nextUrl.searchParams.get("targetId"));
  if (!isModerationType(type) || id === null) return reply({ error: "대상 유형과 번호를 확인해 주세요." }, 400);
  try {
    const [target] = await loadModerationTargets(type, [id]);
    return target ? reply({ target }) : reply({ error: "대상을 찾을 수 없습니다." }, 404);
  } catch { return reply({ error: "대상 조회에 실패했습니다." }, 503); }
}
export async function POST(req: NextRequest) {
  if (!(await isAdminAuthedRequest(req))) return reply({ error: "Unauthorized" }, 401);
  // Cookie-authenticated writes must originate from this admin UI; header clients have no Origin.
  const origin = req.headers.get("origin");
  if (origin && origin !== req.nextUrl.origin) return reply({ error: "Forbidden" }, 403);
  const input = await req.json().catch(() => null);
  const id = moderationId(input?.targetId);
  if (!input || !isModerationType(input.targetType) || id === null || typeof input.hidden !== "boolean" ||
    typeof input.expectedHidden !== "boolean" || typeof input.reason !== "string" || !input.reason.trim() || input.reason.trim().length > 500) {
    return reply({ error: "대상·상태·처리 사유(1~500자)를 확인해 주세요." }, 400);
  }
  // query-guard: bounded -- one target ID, RPC returns a single JSON result.
  const { data, error } = await getSupabaseAdmin().rpc("admin_moderate_content", {
    p_type: input.targetType, p_id: id, p_hidden: input.hidden,
    p_expected_hidden: input.expectedHidden, p_reason: input.reason.trim(),
  });
  if (error) {
    const status = (error.code === "PT409" || error.code === "40001") ? 409 : error.code === "P0002" ? 404 : error.code === "22023" ? 400 : 503;
    return reply({ error: status === 409 ? "상태가 변경됐습니다. 다시 조회해 주세요." : status === 400 ? "이 대상은 숨김·복구할 수 없습니다." : "처리에 실패했습니다. 다시 조회해 주세요." }, status);
  }
  return reply({ ok: true, ...data });
}
