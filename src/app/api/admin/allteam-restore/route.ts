import { createHmac, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { isAdminAuthedRequest } from "@/lib/admin/pin";
import { getSupabaseAdmin } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

async function review(req: Request, restore: boolean) {
  if (!(await isAdminAuthedRequest(req))) return reply({}, 401);
  const url = new URL(req.url);
  if (restore && (req.headers.get("origin") !== url.origin || req.headers.get("x-restore-action") !== "restore")) {
    return reply({}, 403);
  }
  const ids = url.searchParams.getAll("event");
  if (ids.length !== 1 || !/^[1-9]\d*$/.test(ids[0]) || !Number.isSafeInteger(Number(ids[0]))) return reply({}, 400);
  const key = process.env.ALLTEAM_RESTORE_SIGNING_KEY;
  if (!key || key.length < 32) return reply({}, 503);
  const signature = req.headers.get("x-review-signature") || "";
  const expected = createHmac("sha256", key).update(`allteam:v1:${ids[0]}`).digest();
  if (!/^[0-9a-f]{64}$/.test(signature) || !timingSafeEqual(expected, Buffer.from(signature, "hex"))) return reply({}, 403);
  try {
    // query-guard: bounded -- one moderation log primary key, single JSON object.
    const { data, error } = await getSupabaseAdmin().rpc("review_allteam_hide", { p_event: Number(ids[0]), p_restore: restore });
    if (error || !data) return reply({}, error?.code === "PT409" ? 409 : 503);
    return reply(data);
  } catch { return reply({}, 503); }
}
export const GET = (req: Request) => review(req, false);
export const POST = (req: Request) => review(req, true);
