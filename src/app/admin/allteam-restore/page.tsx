"use client";

import { useEffect, useRef, useState } from "react";

type Item = { id: number; title?: string; content: string; reason: string; at: string };
const signature = () => window.location.hash.slice(1);
function statusText(status: unknown) {
  if (status === "expired") return "7일이 지나 원복 링크가 만료됐습니다.";
  if (status === "restored") return "이미 원복된 기록입니다. 다시 처리하지 않습니다.";
  return "";
}
const endpoint = () => `/api/admin/allteam-restore${window.location.search}`;

export default function AllTeamRestore() {
  const [item, setItem] = useState<Item | null>(null);
  const [message, setMessage] = useState("숨김 기록을 확인하고 있습니다.");
  const sent = useRef(false);
  const previewUrl = useRef("");
  useEffect(() => {
    let active = true;
    previewUrl.current = endpoint();
    async function preview() {
      try {
        const res = await fetch(previewUrl.current, { method: "GET", headers: { "x-review-signature": signature() }, cache: "no-store" });
        if (!res.ok) throw new Error();
        const data = await res.json();
        if (active && data.status) return setMessage(statusText(data.status) || "처리할 수 없는 기록입니다.");
        if (active) { setItem(data); setMessage(""); }
      } catch {
        if (active) setMessage("현재 복구할 수 없는 기록입니다. 관리자 로그인과 최신 처리 상태를 확인해 주세요.");
      }
    }
    void preview();
    return () => { active = false; };
  }, []);

  async function restore() {
    if (!item || sent.current || previewUrl.current !== endpoint()) return;
    sent.current = true;
    setMessage("복구 중입니다.");
    try {
      const res = await fetch(previewUrl.current, { method: "POST", headers: { "x-restore-action": "restore", "x-review-signature": signature() }, cache: "no-store" });
      if (res.status === 409) return setMessage("이미 처리됐거나 상태가 바뀌었습니다. 이 링크로는 복구할 수 없습니다.");
      if (!res.ok) throw new Error();
      const data = await res.json();
      if (data.status) return setMessage(statusText(data.status) || "처리할 수 없는 기록입니다.");
      if (data.restored !== true || data.id !== item.id) throw new Error();
      setMessage(`게시글 #${item.id}을 복구했습니다.`);
    } catch {
      setMessage("복구 결과를 확인할 수 없습니다. 관리자 신고 화면에서 현재 상태를 확인해 주세요.");
    }
  }
  return <section className="mx-auto max-w-xl space-y-4 break-words">
    <h1 className="text-xl font-bold">전체 팀 공개 글 · 자동 숨김 검토</h1>
    {item && <>
      <p>#{item.id} · {new Date(item.at).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" })} KST</p>
      <p>숨김 사유: {item.reason}</p>
      <article className="whitespace-pre-wrap rounded-xl bg-white/10 p-4"><strong>{item.title}</strong>{item.title && <br />}{item.content}</article>
      {!message && <button type="button" className="min-h-12 w-full rounded-xl bg-blue-700 px-4 text-white" onClick={() => void restore()}>원복 · 게시글 다시 공개</button>}
    </>}
    <p role="status">{message}</p>
  </section>;
}
