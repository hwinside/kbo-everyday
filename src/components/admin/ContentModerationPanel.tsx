"use client";

import { useState } from "react";
import type { ModerationTarget } from "@/lib/moderation/admin-content";

export function ContentModerationPanel({ target, onChanged }: { target: ModerationTarget; onChanged: (target: ModerationTarget) => void }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [uncertain, setUncertain] = useState(false);
  const headers = () => ({ "Content-Type": "application/json", "x-admin-pin": sessionStorage.getItem("admin_pin") || "" });
  async function reload() {
    const response = await fetch(`/api/admin/moderation?targetType=${target.target_type}&targetId=${target.id}`, { headers: headers(), cache: "no-store" });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "다시 조회해 주세요.");
    onChanged(data.target); setUncertain(false);
  }
  async function submit() {
    if (busy || uncertain || !reason.trim()) return;
    if (!window.confirm(`${target.hidden ? "복구" : "숨김"} 처리하시겠습니까?`)) return;
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/admin/moderation", { method: "POST", headers: headers(), body: JSON.stringify({
        targetType: target.target_type, targetId: target.id, hidden: !target.hidden, expectedHidden: target.hidden, reason,
      }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "처리에 실패했습니다.");
      setUncertain(true);
      await reload(); setReason("");
    } catch (e) { setError(`${(e as Error).message} 재시도 전에 현재 상태를 다시 조회해 주세요.`); setUncertain(true); }
    finally { setBusy(false); }
  }
  return <div className="mt-3 rounded-lg border border-white/10 p-3 text-sm">
    <p className="font-medium">{target.title || `대상 #${target.id}`}</p>
    <p className="my-2 max-h-48 overflow-auto whitespace-pre-wrap break-words">{target.content}</p>
    <p>{target.hidden ? "숨김 상태" : "노출 중"}{target.last_action ? ` · 마지막 운영 처리: ${target.last_action.hidden ? "숨김" : "복구"}` : " · 운영 처리 기록 없음"}</p>
    {target.last_action && <p className="mt-1 text-xs text-[#AEAEB2]">{target.last_action.reason} · {new Date(target.last_action.updated_at).toLocaleString("ko-KR")}</p>}
    {!target.supported ? <p>연결용 공지는 이 화면에서 변경할 수 없습니다.</p> : target.hidden && !target.can_restore ? <p>원문이 보존되지 않았거나 삭제된 콘텐츠여서 복구할 수 없습니다.</p> : <>
      <label className="mt-2 block">처리 사유<input aria-label="처리 사유" value={reason} onChange={e => setReason(e.target.value)} maxLength={500} disabled={busy} className="mt-1 w-full rounded bg-white/10 p-2" /></label>
      <button type="button" className="mt-2 min-h-11 rounded bg-white/10 px-3 disabled:opacity-40" disabled={busy || uncertain || !reason.trim()} onClick={() => void submit()}>{busy ? "처리 중…" : target.hidden ? "숨김 해제" : "운영자 숨김"}</button>
    </>}
    {error && <p role="alert" className="mt-2 text-red-400">{error}</p>}
    {uncertain && <button disabled={busy} className="mt-2 min-h-11 underline" onClick={() => { setBusy(true); void reload().then(() => setError("")).catch(e => setError(e.message)).finally(() => setBusy(false)); }}>현재 상태 다시 조회</button>}
  </div>;
}

export function DirectContentModeration({ onChanged }: { onChanged: (target: ModerationTarget) => void }) {
  const [type, setType] = useState("post");
  const [id, setId] = useState("");
  const [target, setTarget] = useState<ModerationTarget | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function lookup() {
    setBusy(true); setError(""); setTarget(null);
    try {
      const response = await fetch(`/api/admin/moderation?targetType=${type}&targetId=${encodeURIComponent(id)}`, { headers: { "x-admin-pin": sessionStorage.getItem("admin_pin") || "" }, cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "조회 실패");
      setTarget(data.target);
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  return <section className="mb-5 rounded-xl border border-white/10 p-4">
    <h2 className="mb-2 font-medium">콘텐츠 직접 조회 · 숨김/복구</h2>
    <p className="mb-2 text-xs text-[#AEAEB2]">신고가 없는 콘텐츠도 유형과 번호로 조회할 수 있습니다.</p>
    <form className="flex flex-wrap gap-2" onSubmit={e => { e.preventDefault(); void lookup(); }}>
      <select aria-label="콘텐츠 유형" value={type} disabled={busy} onChange={e => { setType(e.target.value); setTarget(null); }} className="rounded bg-[#222] p-2"><option value="post">게시글</option><option value="comment">댓글</option><option value="chat">채팅</option></select>
      <input aria-label="콘텐츠 번호" value={id} disabled={busy} onChange={e => { setId(e.target.value); setTarget(null); }} inputMode="numeric" pattern="[1-9][0-9]*" required placeholder="대상 번호" className="min-w-0 rounded bg-white/10 p-2" />
      <button disabled={busy} className="min-h-11 rounded bg-white/10 px-3">{busy ? "조회 중…" : "조회"}</button>
    </form>
    {error && <p role="alert" className="mt-2 text-red-400">{error}</p>}
    {target && <ContentModerationPanel key={`${target.target_type}:${target.id}`} target={target} onChanged={next => { setTarget(next); onChanged(next); }} />}
  </section>;
}
