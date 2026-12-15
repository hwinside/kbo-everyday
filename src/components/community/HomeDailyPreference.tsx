"use client";

import { useState, useSyncExternalStore } from "react";

const change = "community-preference";
function subscribe(refresh: () => void) {
  window.addEventListener(change, refresh);
  window.addEventListener("storage", refresh);
  return () => {
    window.removeEventListener(change, refresh);
    window.removeEventListener("storage", refresh);
  };
}

// Preserve the previous explicit choice on this device, never the old board filter.
export function useHomeDailyPreference(userId?: string) {
  const key = `community:v1:${userId ?? "guest"}:home`;
  const [failed, setFailed] = useState<string | null>(null);
  const hidden = useSyncExternalStore(subscribe, () => {
    try { return localStorage.getItem(key) === "hide"; } catch { return false; }
  }, () => false);
  function save(value: boolean) {
    try {
      localStorage.setItem(key, value ? "hide" : "show");
      setFailed(null);
      window.dispatchEvent(new Event(change));
    } catch { setFailed(key); }
  }
  return { hidden, save, failed: failed === key };
}

export function HomeDailyPreference({ userId }: { userId?: string }) {
  const { hidden, save, failed } = useHomeDailyPreference(userId);
  return <div>
    <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm text-text-primary">
      <input type="checkbox" className="h-4 w-4 accent-accent" checked={hidden} onChange={e => save(e.target.checked)} />
      <span className="py-2">홈에서 비야구 게시글 숨기기
        <span className="mt-1 block text-xs text-text-secondary">홈 최신글과 인기글에서 숨깁니다. 이 기기에만 적용됩니다. 앱과 웹은 따로 설정해 주세요.</span>
      </span>
    </label>
    {failed && <p role="alert" className="text-sm text-text-secondary">저장하지 못했어요. 기기 저장 설정을 확인해 주세요.</p>}
  </div>;
}
