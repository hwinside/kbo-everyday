import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { isAdminAuthedRequest } from "@/lib/admin/pin";
import { verifyDraftTarget } from "@/lib/cs/verify-draft-target";
import { parseCsDraftKind, validateStoreDraftBody } from "@/lib/cs/store-review-draft";
import { NextRequest, NextResponse } from "next/server";
import { randomBytes } from "crypto";

export const runtime = "nodejs";

// CS 회신 초안을 저장하고, 하린아빠가 확인/발송할 1회용 링크를 발급한다.
// 호출 주체: cs-relay cron(삼식이). x-admin-pin 필요.
export async function POST(request: NextRequest) {
  if (!(await isAdminAuthedRequest(request))) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const systemUserId = process.env.SYSTEM_USER_ID;
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY || !systemUserId) {
    return NextResponse.json({ error: "missing_config" }, { status: 500 });
  }

  const body = await request.json().catch(() => null);
  const csId = typeof body?.csId === "string" ? body.csId.trim() : "";
  const kind = parseCsDraftKind(body?.kind);
  const userId = typeof body?.userId === "string" ? body.userId.trim() : "";
  const content = typeof body?.body === "string" ? body.body.trimEnd() : "";
  const conversationId = typeof body?.conversationId === "string" ? body.conversationId : null;
  // feedback.id 는 uuid(text). 숫자 아님.
  const feedbackId =
    typeof body?.feedbackId === "string" && body.feedbackId.trim()
      ? body.feedbackId.trim()
      : null;
  // 이관(escalate)용: #cs 톱레벨 제목 + 스레드에 붙일 CS 원문. 둘 다 옵셔널(없으면 이관 불가).
  // 빈 문자열은 null 로 정규화 — 이관 POST가 not-null만 보므로 빈값이 통과하면 안 됨.
  const titleTrimmed = typeof body?.title === "string" ? body.title.trim().slice(0, 200) : "";
  const title = titleTrimmed || null;
  const csContentTrimmed = typeof body?.csContent === "string" ? body.csContent.trimEnd() : "";
  const csContent = csContentTrimmed.trim() ? csContentTrimmed : null;

  const isStoreReview = kind === "store_review";
  const hasValidTargetShape = isStoreReview
    ? !userId && conversationId == null && feedbackId == null
    : !!userId;
  const hasValidContent = isStoreReview
    ? validateStoreDraftBody(csId, content)
    : !!content.trim();

  if (!csId || !kind || !hasValidTargetShape || !hasValidContent) {
    return NextResponse.json({ error: "missing_params" }, { status: 400 });
  }

  const admin = getSupabaseAdmin();

  // 원본 CS 건(feedback 소유자 / dm 대화 참여자)과 userId가 실제로 일치하는지 검증.
  // 이게 없으면 잘못된 payload 하나로 "A 유저에게 발송 + B feedback resolved" 상태가 생길 수 있다.
  if (!isStoreReview) {
    const isValidTarget = await verifyDraftTarget(admin, kind, userId, conversationId, feedbackId, systemUserId);
    if (!isValidTarget) {
      return NextResponse.json({ error: "target_mismatch" }, { status: 400 });
    }
  }

  const token = randomBytes(24).toString("base64url");

  // query-guard: bounded -- create_cs_reply_draft returns one scalar jsonb result, never a row set.
  const { data, error } = await admin.rpc("create_cs_reply_draft", {
    p_draft: {
      token, cs_id: csId, kind, user_id: userId || null,
      conversation_id: conversationId, feedback_id: feedbackId,
      body: content, title, cs_content: csContent,
    },
  });
  if (!error && data?.outcome === "sent") {
    return NextResponse.json({ error: "draft_already_sent", csId }, { status: 409 });
  }
  if (!error && data?.outcome === "target_mismatch") {
    return NextResponse.json({ error: "target_mismatch" }, { status: 409 });
  }

  if (error || !data?.id || !data?.token) {
    return NextResponse.json({ error: "insert_failed", detail: error?.message }, { status: 500 });
  }

  // CS 운영 링크는 앱이 Universal Link로 안 잡는 호스트여야 iOS에서 브라우저로 열린다.
  // keubo.fan은 앱이 잡아(applinks:keubo.fan) Apple CDN AASA 전파 전까지 앱으로 열림 → 별도 호스트 사용.
  // 기본값=프로덕션 vercel.app(앱이 미클레임). 추후 cs.keubo.fan 등으로 CS_LINK_BASE 오버라이드 가능.
  const base = (process.env.CS_LINK_BASE || "https://kbo-everyday.vercel.app").replace(/\/$/, "");
  return NextResponse.json({
    ok: true,
    reused: data.outcome === "reused",
    draftId: data.id,
    token: data.token,
    url: `${base}/api/cs/approve/${data.token}`,
    escalateUrl: `${base}/api/cs/escalate/${data.token}`,
  });
}
