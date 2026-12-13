"use client";

import { useSyncExternalStore, useState } from "react";
import { type Filter, type Topic, preference } from "@/lib/community/topics";

const labels = { all: "전체", baseball: "야구 이야기", daily: "자유 이야기" } as const;
const event = "community-preference";
function subscribe(callback: () => void) {
  window.addEventListener(event, callback);
  window.addEventListener("storage", callback);
  return () => {
    window.removeEventListener(event, callback);
    window.removeEventListener("storage", callback);
  };
}

function useChoice(key: string) {
  const [fallback, setFallback] = useState<{key: string; value: string} | null>(null);
  const stored = useSyncExternalStore(subscribe, () => {
    try { return localStorage.getItem(key); } catch { return null; }
  }, () => null);
  function save(value: string) {
    try {
      localStorage.setItem(key, value);
      setFallback(null);
      window.dispatchEvent(new Event(event));
    } catch { setFallback({key, value}); }
  }
  return [fallback?.key === key ? fallback.value : stored, save] as const;
}

export function useTopics(userId?: string) {
  const key = `community:v1:${userId ?? "guest"}`;
  const [raw, choose] = useChoice(`${key}:feed`);
  const [home, setHome] = useChoice(`${key}:home`);
  return { filter: preference(raw), choose, hideDaily: home === "hide", setHome };
}

export function TopicControls({ settings }: {settings: ReturnType<typeof useTopics>}) {
  return <div className="px-4 py-2 text-xs text-text-secondary">
    <div className="flex gap-2" role="group" aria-label="이야기 선택">
      {(["all", "baseball", "daily"] as Filter[]).map(value =>
        <button type="button" key={value} aria-pressed={settings.filter === value}
          className="min-h-11 flex-1 rounded-xl bg-bg-tertiary aria-pressed:bg-accent aria-pressed:text-white"
          onClick={() => settings.choose(value)}>{labels[value]}</button>)}
    </div>
    <label className="flex items-center gap-2 min-h-11"><input type="checkbox" checked={settings.hideDaily}
      onChange={e => settings.setHome(e.target.checked ? "hide" : "show")} />홈에서 자유 이야기 숨기기</label>
    {settings.filter !== "all" && <p>글 첫머리의 #자유이야기로 구분해요. 미분류 글은 야구 이야기에 포함돼요.</p>}
  </div>;
}

export function TopicPicker({value, change, disabled}: {value: Topic; change: (topic: Topic) => void; disabled: boolean}) {
  return <div className="mb-3 text-sm text-text-secondary">
    <label>글 주제 <select disabled={disabled} value={value} className="min-h-11 rounded-xl bg-bg-tertiary px-3"
      onChange={e => change(e.target.value === "daily" ? "daily" : "baseball")}>
      <option value="baseball">야구 이야기</option><option value="daily">자유 이야기</option>
    </select></label>
    <p className="mt-1 text-xs">인사와 일상은 자유 이야기를 선택해 주세요. 글 앞에 #자유이야기가 붙어요.</p>
  </div>;
}
