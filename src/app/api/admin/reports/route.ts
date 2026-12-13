import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin as supabase } from "@/lib/supabase/admin";
import { supabaseErrorResponse } from "@/lib/supabase/error";
import { isAdminAuthedRequest } from "@/lib/admin/pin";

import { loadModerationTargets, MODERATION_TYPES } from "@/lib/moderation/admin-content";

// 운영자 신고 조회 (2026-07-25) — reports 테이블은 그간 조회 UI가 없어 조용히 누적됐다.
// ticket 웃돈 신고는 auto_blind 트리거(post/comment/chat 전용) 대상이 아니라 여기서만 확인 가능.
export async function GET(req: NextRequest) {
  if (!(await isAdminAuthedRequest(req))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const targetType = req.nextUrl.searchParams.get("targetType");

  // query-guard: bounded -- 운영 조회 전용, created_at desc 정렬 + 고정 200건 상한(페이지네이션 없음).
  let query = supabase
    .from("reports")
    .select("id, reporter_id, target_type, target_id, reason, detail, created_at")
    .order("created_at", { ascending: false })
    .limit(200);

  if (targetType) query = query.eq("target_type", targetType);

  const { data, error } = await query;
  if (error) return supabaseErrorResponse(error);

  const rows = data ?? [];

  // 신고자 닉네임 보강
  const reporterIds = [
    ...new Set(
      rows
        .map((r) => r.reporter_id)
        .filter((id): id is string => id !== null),
    ),
  ];
  // query-guard: bounded -- rows≤200의 distinct reporter_id(≤200) unique-key(id) 조회.
  const { data: profiles } = reporterIds.length > 0
    ? await supabase.from("profiles").select("id, nickname").in("id", reporterIds)
    : { data: [] };
  const nicknameMap = new Map(
    (profiles ?? []).map((p: { id: string; nickname: string }) => [p.id, p.nickname]),
  );

  // ticket 신고는 양도글 요약(좌석/작성자) 보강
  const ticketIds = [
    ...new Set(rows.filter((r) => r.target_type === "ticket").map((r) => r.target_id)),
  ];
  // query-guard: bounded -- rows≤200의 distinct ticket target_id(≤200) unique-key(id) 조회.
  const { data: tickets } = ticketIds.length > 0
    ? await supabase
        .from("ticket_transfers")
        .select("id, author_id, seat_area, price, status")
        .in("id", ticketIds)
    : { data: [] };
  const ticketMap = new Map(
    (tickets ?? []).map((t: { id: number; author_id: string; seat_area: string; price: number; status: string }) => [t.id, t]),
  );

  const reviewIds = [...new Set(rows.filter(r => r.target_type === "game_review").map(r => r.target_id))];
  const commentIds = [...new Set(rows.filter(r => r.target_type === "game_review_comment").map(r => r.target_id))];
  // query-guard: bounded -- each ID list is derived from the <=200 report rows.
  const [reviewResult, commentResult] = await Promise.all([
    reviewIds.length ? supabase.from("game_reviews").select("id,game_id,author_id,content,is_hidden,deleted_at").in("id", reviewIds) : Promise.resolve({ data: [], error: null }),
    commentIds.length ? supabase.from("game_review_comments").select("id,review_id,author_id,content,is_hidden,deleted_at").in("id", commentIds) : Promise.resolve({ data: [], error: null }),
  ]);
  if (reviewResult.error) return supabaseErrorResponse(reviewResult.error);
  if (commentResult.error) return supabaseErrorResponse(commentResult.error);
  const reviewMap = new Map((reviewResult.data ?? []).map(r => [r.id, r]));
  const commentMap = new Map((commentResult.data ?? []).map(r => [r.id, r]));
  let moderationAvailable = true;
  const moderationMap = new Map();
  try {
    if (!rows.some(row => MODERATION_TYPES.some(type => type === row.target_type))) {
      // query-guard: bounded -- schema availability probe, one ID at most.
      const { error } = await supabase.from("content_moderation_state").select("target_id").limit(1);
      if (error) throw new Error(["PGRST205", "42P01"].includes(error.code) ? "moderation_schema_missing" : "moderation_lookup_failed");
    }
    const groups = await Promise.all(MODERATION_TYPES.map(type => loadModerationTargets(type,
      [...new Set(rows.filter(row => row.target_type === type).map(row => row.target_id))])));
    for (const targets of groups) for (const target of targets) moderationMap.set(`${target.target_type}:${target.id}`, target);
  } catch (error) {
    if (!(error instanceof Error) || error.message !== "moderation_schema_missing") return NextResponse.json({ error: "운영 처리 상태 조회에 실패했습니다." }, { status: 503 });
    moderationAvailable = false;
  }
  // Optional while the migration is held. Never infer an all-clear from missing data.
  const idsFor = (kind: string) => [...new Set(rows.filter(r => r.target_type === kind).map(r => r.target_id))];
  const postIds = idsFor("post");
  const communityCommentIds = idsFor("comment");
  const signals = new Map<string, { suspended: boolean; linked_ban: boolean | null; reported_targets: number }>();
  if (postIds.length || communityCommentIds.length) {
    // query-guard: bounded -- admin-only, at most 200 distinct content targets, no raw identifiers.
    const { data: reviews, error: reviewError } = await supabase.rpc("community_review_signals", {
      post_ids: postIds, comment_ids: communityCommentIds,
    });
    if (!reviewError && Array.isArray(reviews)) {
      for (const row of reviews) signals.set(`${row.kind}:${row.target}`, row);
    }
  }
  const enriched = rows.map((r) => {
    const t = r.target_type === "ticket" ? ticketMap.get(r.target_id) ?? null : null;
    return {
      ...r,
      review: signals.get(`${r.target_type}:${r.target_id}`) ?? null,
      moderation: moderationMap.get(`${r.target_type}:${r.target_id}`) ?? null,
      reporter_nickname: nicknameMap.get(r.reporter_id) ?? null,
      ticket: t,
      game_review: r.target_type === "game_review" ? reviewMap.get(r.target_id) ?? null : r.target_type === "game_review_comment" ? commentMap.get(r.target_id) ?? null : null,
    };
  });

  return NextResponse.json({ data: enriched, moderationAvailable }, { headers: { "Cache-Control": "no-store" } });
}
