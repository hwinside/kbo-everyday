"use client";

const boards = [
  { daily: false, name: "야구 게시판", rule: "팀 태그 필수" },
  { daily: true, name: "비야구 게시판", rule: "팀 태그 없음" },
] as const;

export function BoardPicker({ daily, onChange }: { daily: boolean | null; onChange: (daily: boolean) => void }) {
  return (
    <div role="group" aria-label="게시판 선택" className="grid grid-cols-2 gap-2 px-5 pt-4">
      {boards.map(board => {
        const active = daily === board.daily;
        return (
          <button key={board.name} type="button" aria-pressed={active} onClick={() => onChange(board.daily)}
            className={`rounded-xl border-2 px-1 py-3 text-center ${active ? "border-accent bg-accent/10" : "border-transparent bg-bg-tertiary"}`}>
            <span className="block text-sm font-bold text-text-primary">
              {active && <span aria-hidden="true" className="mr-1 text-accent">✓</span>}{board.name}
            </span>
            <span className="mt-1 block text-xs font-medium text-text-secondary">{board.rule}</span>
          </button>
        );
      })}
    </div>
  );
}

export function BoardRule({ daily }: { daily: boolean }) {
  const board = boards[daily ? 1 : 0];
  return (
    <p className="flex flex-wrap items-center gap-2 text-sm text-text-primary">
      <strong>{board.name}</strong>
      <span className="rounded-md bg-bg-tertiary px-2 py-1 text-xs font-semibold">{board.rule}</span>
    </p>
  );
}
