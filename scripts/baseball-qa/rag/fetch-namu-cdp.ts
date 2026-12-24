/**
 * 나무위키 A17 CDP fetcher — **수집 스크립트 전용** (fetch-namu-browser와 같은 위치 계약).
 *
 * ── 왜 CDP인가 (2026-08-02 실측, 2026-08-15 삼순 지적 반영) ─────────────────────────
 * 나무위키 Cloudflare 차단의 실제 변수는 브라우저 지문이 아니라 **출발 IP 대역**이었다
 * (클라우드/데이터센터 전부 403, 모바일 통신망 통과 — 2026-08-02 교차 실측).
 * 그래서 GitHub Actions 직접 수집은 부적합하고, 8/1~8/3 수집 4,336건을 완주한 경로는
 * A17 폰(SM-A175N)의 **자기 Chrome을 CDP로 조종**하는 것이었다(`a17_self_cdp`).
 *
 * ── 왜 raw CDP인가 (2026-08-16 00:08 실기기 실측 — Playwright 폐기) ─────────────────
 * 첫 구현은 Playwright `connectOverCDP`였으나 **Android Chrome의 browser-level CDP와
 * 비호환**임이 2단계 첫 실측에서 드러났다: HTTP CDP(`/json/version`)와 raw WebSocket
 * (`Browser.getVersion` 0.0초 즉답)은 정상인데, Playwright만 ws 연결 후 초기화 단계에서
 * timeout(15초, ws:// 직결로도 동일 재현). HTTP `PUT /json/new`도 Android Chrome이
 * 500 "Could not create new page"를 낸다(00:14 실측). 그래서 전송층을 **raw CDP**로
 * 교체했다. 판정(canonical/identity)은 여전히 이 모듈 밖 — 호출자가
 * `verifyCanonicalIdentity` 공용 게이트로 한다(fetch 경로가 바뀌어도 판정은 같다).
 *
 * ── §12.2(b) 우회 금지 — fetch-namu-browser와 동일 계약 ──────────────────────────
 *   - UA 위장 없음 (폰 Chrome이 보내는 UA 그대로), challenge solver 없음, 쿠키 재사용 주입 없음.
 *   - blocked(403/429/503/차단 본문)를 만나면 재시도하지 않는다. 호출자는 **전역 중단**한다.
 *   - bounded rate: `enforceInterval` 공유 — 간격은 호출자가 명시한다.
 *
 * ── 전송 결속 계약 (2026-08-16 삼순 P0 반영) ─────────────────────────────────────
 *   - `Page.navigate` 응답의 `errorText`는 즉시 실패다(net::ERR_* 등) — 조용히 넘기지 않는다.
 *   - 문서 status·로드 완료는 navigate가 돌려준 **frameId+loaderId에 exact 결속**한다:
 *     `Network.responseReceived`(type=Document)와 `Page.lifecycleEvent`를 둘 다 frameId+
 *     loaderId로 필터해, about:blank·iframe·다른 탭은 물론 **같은 main frame의 stale
 *     이전 loader**(navigate 이전 세대) 이벤트까지 차단한다 — frameId만으로는
 *     이전/현재 로드를 구분 못 해 stale/partial DOM을 수확할 수 있다(삼순 7차 P0).
 *     loaderId가 없는 navigate 응답은 결속 불가 → fail-close.
 *   - cleanup(`Target.closeTarget`) 실패는 **fail-close**다: fetch가 성공했어도 결과를
 *     blocked(`cdp_cleanup_failed`)로 바꿔 전역 중단시킨다 — 488회 탭 누적 방지.
 *
 * 전송 절차 (요청 1건):
 *   1. browser WebSocket `Target.createTarget` — 새 탭 생성
 *   2. `/devtools/page/<targetId>` page WebSocket 접속 → `Page.enable` + `Network.enable`
 *      + `Page.setLifecycleEventsEnabled(enabled:true)`
 *   3. `Page.navigate` → `{frameId, loaderId, errorText}` — errorText면 실패, loaderId 부재도 실패
 *   4. frameId+loaderId exact 결속 `Page.lifecycleEvent(DOMContentLoaded|load)` 대기
 *      (버퍼 소비 포함), 동일 결속 `Network.responseReceived`(type=Document)로 status 포착
 *   5. `Runtime.evaluate`로 outerHTML·location.href 수확
 *   6. `Target.closeTarget` — 실패 시 fail-close. 폰 Chrome 프로세스는 건드리지 않는다.
 */

import WebSocket from "ws";

import {
  classifyFetchFailure,
  isBlockedDocumentBody,
  RAG_FETCH_TIMEOUT_MS,
  type FetchDocResult,
} from "../../../src/lib/baseball-qa/rag/fetch-namu";
import { enforceInterval } from "./fetch-namu-browser";

/** CDP endpoint 기본값 — adb forward 표준 포트. 환경변수/옵션으로 덮어쓴다. */
export const DEFAULT_NAMU_CDP_URL = "http://127.0.0.1:9222";

// Shared with the old-snapshot length check. Keep self-contained for CDP.
export function cleanArticleText(text: string): string {
  const lines = text.split(/\r?\n/).map(s => s.trim());
  const end = lines.findIndex(s => /^(이 저작물은 CC|나무위키는 백과사전이)/.test(s));
  return lines.slice(0, end < 0 ? lines.length : end)
    .filter((s,i) => {
      if (/^편집 권한이 부족|^(?:편집(?: 요청)?(?:닫기)?)?토론역사$|^(편집 요청닫기|더 보기|\[\s*펼치기 · 접기\s*\])$/.test(s)) return false;
      if (/^(최근 수정 시각|마지막 수정 시각|즐겨찾기|즐겨찾는 사용자 수)(?:\s|:|$)|^(편집(?: 요청)?|역사|토론|역링크|RAW|문서 메뉴)$/.test(s)) return false;
      if (/^[\d,]+$/.test(s) && /^(최근|마지막) 수정 시각/.test(lines.slice(0,i).reverse().find(Boolean) ?? '')) return false;
      return true;
    })
    .join('\n').replace(/\n{3,}/g,'\n\n').trim();
}

// Evaluated only in a disposable collection tab. Never read detached textContent.
export const visibleArticle = String.raw`(() => {
  const first = document.querySelector('a[id="s-1"]');
  const title = [...document.querySelectorAll('h1')].find(h => h.getClientRects().length);
  let root = title?.parentElement;
  while (root && first && !root.contains(first)) root = root.parentElement;
  if (!first || !root || root === document.body || root === document.documentElement) {
    root = document.querySelector('article .wiki-content') ?? document.querySelector('article');
  }
  if (!root?.getClientRects().length) return '';
  for (const e of root.querySelectorAll('header,nav,aside,footer,button,[role="navigation"],[role="toolbar"],[aria-hidden="true"],.wiki-edit-section,.wiki-footer')) {
    e.style.setProperty('display','none','important');
  }
  // These cards already exist in server HTML. Their links masquerade as
  // section jumps. Match the repeated layout, not a vendor, domain or class.
  const card = cell => {
    const nested = cell.querySelectorAll('table');
    if (nested.length !== 1) return false;
    const rows = [...nested[0].rows];
    const linkedRows = rows.filter(row => row.querySelector('a[href^="#s-"]'));
    return rows.length >= 3 && rows.length <= 4 && linkedRows.length >= 2;
  };
  for (const table of root.querySelectorAll('table')) {
    const rows = [...table.rows];
    if (rows.length < 2 || rows.length > 4 || rows[0].cells.length !== 2 || rows[0].innerText.trim()) continue;
    if (!rows[0].querySelector('a[href^="#s-"]')) continue;
    // Narrow layouts stack the same slots vertically; unused slots can be empty.
    const cells = rows.slice(1).flatMap(row => [...row.cells]);
    const populated = cells.filter(cell => cell.innerText.trim());
    if (cells.length >= 2 && cells.length <= 3 && populated.length && populated.every(card)) {
      table.style.setProperty('display','none','important');
    }
  }
  // A new layout may evade card detection. Never index a disguised domain.
  const address = /^(?:https?:\/\/|\/\/)?(?:[\p{L}\p{N}-]+\.)+(?:\p{L}{2,}|xn--[a-z0-9-]+)(?::\d+)?(?:[/?#]\S*)?$/iu;
  for (const a of root.querySelectorAll('a[href^="#s-"]')) {
    if (!/^#s-\d+$/.test(a.getAttribute('href')) || !a.getClientRects().length ||
        getComputedStyle(a).visibility !== 'visible') continue;
    if (address.test(a.innerText.trim())) return '';
  }
  return (${cleanArticleText.toString()})(root.innerText);
})()`;

export interface CdpFetchOptions {
  visibleBody?: boolean;
  /** CDP endpoint. 기본은 `NAMU_CDP_URL` env → 없으면 127.0.0.1:9222. */
  cdpUrl?: string;
  /** 요청 간 최소 간격(ms). 호출자(resolver)가 강제 — 기본값을 여기서 정하지 않는다. */
  minIntervalMs: number;
  /** 페이지 로드 타임아웃(ms). 모바일망은 느릴 수 있어 기본 45초. */
  timeoutMs?: number;
}

interface CdpEvent {
  method: string;
  params: Record<string, unknown>;
}

type EventListener = (event: CdpEvent) => void;

/**
 * page/browser WebSocket 위의 최소 CDP 세션. 명령은 id로 응답을 짝짓고, 이벤트는 리스너로
 * 흘린다. 소켓 error/close는 대기 중인 모든 명령·이벤트 대기를 즉시 실패시킨다(hang 방지).
 * 오류·타임아웃은 던진다 — 호출자가 blocked(`cdp_fetch_failed:*`)로 분류한다(조용한 skip 금지).
 */
export class RawCdpSession {
  private nextId = 1;
  private readonly pending = new Map<number, { resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void }>();
  private readonly eventListeners = new Set<EventListener>();
  private readonly eventWaiters = new Set<(error: Error) => void>();
  private closedError: Error | null = null;

  constructor(private readonly ws: WebSocket) {
    ws.on("message", (data) => {
      let message: {
        id?: number; result?: Record<string, unknown>; error?: { message?: string };
        method?: string; params?: Record<string, unknown>;
      };
      try {
        message = JSON.parse(String(data));
      } catch {
        return; // CDP 프레임이 아닌 페이로드는 무시 — 판정에 쓰지 않는다.
      }
      if (typeof message.id === "number") {
        const waiter = this.pending.get(message.id);
        if (!waiter) return;
        this.pending.delete(message.id);
        if (message.error) waiter.reject(new Error(`CDP error: ${message.error.message ?? "unknown"}`));
        else waiter.resolve(message.result ?? {});
      } else if (typeof message.method === "string") {
        for (const listener of [...this.eventListeners]) listener({ method: message.method, params: message.params ?? {} });
      }
    });
    const fail = (error: Error) => {
      this.closedError = error;
      for (const [, waiter] of this.pending) waiter.reject(error);
      this.pending.clear();
      // 명령뿐 아니라 이벤트 대기(waitFor)도 즉시 깨운다 — timeout까지 대기하면 계약 위반(삼순 P1).
      for (const rejectWaiter of [...this.eventWaiters]) rejectWaiter(error);
      this.eventWaiters.clear();
    };
    ws.on("error", (error) => fail(new Error(`CDP 소켓 오류: ${(error as Error).message}`)));
    ws.on("close", () => fail(new Error("CDP 소켓이 닫혔다")));
  }

  onEvent(listener: EventListener): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  async send(method: string, params: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>> {
    if (this.closedError) throw this.closedError;
    const id = this.nextId++;
    return await new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP ${method} 응답 없음 (${timeoutMs}ms)`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (value) => { clearTimeout(timer); resolve(value); },
        reject: (error) => { clearTimeout(timer); reject(error); },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  /** predicate가 참인 첫 이벤트를 기다린다 — method만이 아니라 params(frameId 등)로 결속한다.
   * 소켓 error/close 시 즉시 reject된다(timeout 대기 금지 — 삼순 P1). */
  waitFor(predicate: (event: CdpEvent) => boolean, timeoutMs: number, label: string): Promise<CdpEvent> {
    if (this.closedError) return Promise.reject(this.closedError);
    return new Promise<CdpEvent>((resolve, reject) => {
      const settle = (cleanupOnly: boolean, error?: Error, event?: CdpEvent) => {
        clearTimeout(timer);
        remove();
        this.eventWaiters.delete(rejectWaiter);
        if (cleanupOnly) return;
        if (error) reject(error);
        else resolve(event as CdpEvent);
      };
      const rejectWaiter = (error: Error) => settle(false, error);
      const timer = setTimeout(() => settle(false, new Error(`CDP 이벤트 ${label} 없음 (${timeoutMs}ms)`)), timeoutMs);
      const remove = this.onEvent((event) => {
        if (!predicate(event)) return;
        settle(false, undefined, event);
      });
      this.eventWaiters.add(rejectWaiter);
    });
  }
}

function connectWebSocket(url: string, timeoutMs: number): Promise<WebSocket> {
  return new Promise<WebSocket>((resolve, reject) => {
    const ws = new WebSocket(url);
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error(`CDP WebSocket 연결 timeout (${timeoutMs}ms)`));
    }, timeoutMs);
    ws.once("open", () => { clearTimeout(timer); resolve(ws); });
    ws.once("error", (error) => { clearTimeout(timer); reject(error as Error); });
  });
}

/** cdpUrl이 ws:// 로 와도 /json HTTP 엔드포인트 베이스로 정규화한다. */
function httpBaseOf(cdpUrl: string): string {
  return cdpUrl.replace(/^ws(s?):\/\//, "http$1://").replace(/\/devtools\/.*$/, "").replace(/\/$/, "");
}

/** /json 베이스에서 ws 베이스로. */
function wsBaseOf(httpBase: string): string {
  return httpBase.replace(/^http(s?):\/\//, "ws$1://");
}

/**
 * 문서 1건을 A17 Chrome(CDP)으로 가져온다.
 *
 * 요청마다 새 탭 → page ws → navigate(frame/loader 결속) → 수확 → 탭 닫기(fail-close).
 * 브라우저 프로세스는 폰에 살아 있는 것을 그대로 쓴다(재기동 권한이 없다).
 * blocked가 오면 즉시 전역 중단이 계약이다.
 */
export async function fetchNamuDocumentViaCdp(
  url: string,
  options: CdpFetchOptions,
): Promise<FetchDocResult & { visibleText?: string }> {
  await enforceInterval(options.minIntervalMs);
  const cdpUrl = options.cdpUrl ?? process.env.NAMU_CDP_URL ?? DEFAULT_NAMU_CDP_URL;
  const httpBase = httpBaseOf(cdpUrl);
  const timeoutMs = options.timeoutMs ?? RAG_FETCH_TIMEOUT_MS * 3;
  const crawledAt = new Date().toISOString();
  let ws: WebSocket | null = null;
  let browserWs: WebSocket | null = null;
  let targetId: string | null = null;
  let browserSession: RawCdpSession | null = null;
  let result: FetchDocResult & { visibleText?: string };
  try {
    // 1) 새 탭 — browser ws의 Target.createTarget. (HTTP /json/new는 Android Chrome에서
    // 500 "Could not create new page" — 2026-08-16 00:14 실측. browser-level 명령은 즉답.)
    browserWs = await connectWebSocket(`${wsBaseOf(httpBase)}/devtools/browser`, 10_000);
    browserSession = new RawCdpSession(browserWs);
    const created = await browserSession.send("Target.createTarget", { url: "about:blank" }, 10_000) as { targetId?: string };
    if (!created.targetId) throw new Error("Target.createTarget 응답에 targetId 없음");
    targetId = created.targetId;

    // 2) page WebSocket — 이 탭의 session에 직접 붙는다.
    ws = await connectWebSocket(`${wsBaseOf(httpBase)}/devtools/page/${targetId}`, 10_000);
    const session = new RawCdpSession(ws);
    await session.send("Page.enable", {}, 10_000);
    await session.send("Network.enable", {}, 10_000);
    // 공식 lifecycle 이벤트(frameId+loaderId 동반) 활성화 — 현재 navigation 세대 exact 결속용.
    await session.send("Page.setLifecycleEventsEnabled", { enabled: true }, 10_000);

    // 3) Document 응답·lifecycle 완료 후보를 버퍼링 — navigate 응답(frameId/loaderId)이
    // 오기 전에 이벤트가 먼저 도착해도 놓치지 않도록 전부 쌓아두고(false-timeout 방지),
    // 결속 키(frameId+loaderId)가 확정된 뒤 exact 필터한다. frameId만의 보존은 stale
    // about:blank stop이 현재 load를 건너뛰게 했다(삼순 7차 P0) — loaderId까지 결속.
    const documentResponses: Array<{ frameId?: string; loaderId?: string; status?: number }> = [];
    const lifecycleDone: Array<{ frameId?: string; loaderId?: string; name?: string }> = [];
    session.onEvent((event) => {
      if (event.method === "Network.responseReceived") {
        const params = event.params as { type?: string; frameId?: string; loaderId?: string; response?: { status?: number } };
        if (params.type === "Document") {
          documentResponses.push({ frameId: params.frameId, loaderId: params.loaderId, status: params.response?.status });
        }
      } else if (event.method === "Page.lifecycleEvent") {
        const params = event.params as { frameId?: string; loaderId?: string; name?: string };
        if (params.name === "DOMContentLoaded" || params.name === "load") lifecycleDone.push(params);
      }
    });

    // 4) navigate — errorText는 즉시 실패(net::ERR_* 등). frameId/loaderId가 결속 키다.
    const navigated = await session.send("Page.navigate", { url }, timeoutMs) as {
      frameId?: string; loaderId?: string; errorText?: string;
    };
    if (navigated.errorText) throw new Error(`Page.navigate 실패: ${navigated.errorText}`);
    if (!navigated.frameId) throw new Error("Page.navigate 응답에 frameId 없음");
    // loaderId 없이는 현재 navigation 세대에 결속할 수 없다 — stale 이벤트 수확 위험이므로 fail-close.
    if (!navigated.loaderId) throw new Error("Page.navigate 응답에 loaderId 없음 — navigation 세대 결속 불가");
    const frameId = navigated.frameId;
    const loaderId = navigated.loaderId;

    // 5) 로드 완료 — 반드시 현재 navigation 세대(frameId+loaderId exact)의 lifecycle
    // 완료(DOMContentLoaded|load)에만 결속한다. 버퍼에 있으면 소비(응답보다 먼저 온
    // 경우), 없으면 대기. frameId만 같고 loaderId가 다른 stale 이벤트는 절대 소비하지
    // 않는다 — 현재 loader 완료 전 수확 금지(삼순 7차 P0).
    const lifecycleMatched = lifecycleDone.some(
      (candidate) => candidate.frameId === frameId && candidate.loaderId === loaderId,
    );
    if (!lifecycleMatched) {
      await session.waitFor(
        (event) => event.method === "Page.lifecycleEvent"
          && (() => {
            const params = event.params as { frameId?: string; loaderId?: string; name?: string };
            return params.frameId === frameId && params.loaderId === loaderId
              && (params.name === "DOMContentLoaded" || params.name === "load");
          })(),
        timeoutMs,
        `Page.lifecycleEvent(frameId=${frameId}, loaderId=${loaderId})`,
      );
    }

    // 6) main Document status — frameId+loaderId exact 결속(stale 세대 불채택).
    const documentResponse = documentResponses.find(
      (candidate) => candidate.frameId === frameId && candidate.loaderId === loaderId,
    );

    // 7) 수확 — HTML·최종 URL은 렌더된 문서에서 직접 읽는다(redirect 반영).
    const htmlResult = await session.send("Runtime.evaluate", {
      expression: "document.documentElement.outerHTML",
      returnByValue: true,
    }, timeoutMs) as { result?: { value?: unknown } };
    const urlResult = await session.send("Runtime.evaluate", {
      expression: "location.href",
      returnByValue: true,
    }, 10_000) as { result?: { value?: unknown } };
    const html = htmlResult.result?.value;
    const finalUrl = urlResult.result?.value;
    if (typeof html !== "string" || typeof finalUrl !== "string" || finalUrl.length === 0) {
      throw new Error("Runtime.evaluate 수확 실패(html/finalUrl)");
    }

    if (typeof documentResponse?.status !== "number") {
      result = { ok: false, status: "blocked", reason: "no_response" };
    } else if (documentResponse.status !== 200) {
      const failure = classifyFetchFailure(documentResponse.status);
      result = { ok: false, ...failure, httpStatus: documentResponse.status };
    } else if (isBlockedDocumentBody(html)) {
      // 200이어도 본문이 차단 페이지면 blocked다 — 재시도하지 않는다.
      result = { ok: false, status: "blocked", reason: "bot_protection_challenge_body" };
    } else {
      const rendered = options.visibleBody ? await session.send("Runtime.evaluate", {
        expression: visibleArticle, returnByValue: true,
      }, timeoutMs) as { result?: { value?: unknown } } : undefined;
      const body = rendered?.result?.value;
      if (options.visibleBody && (typeof body !== "string" || !body.trim())) {
        throw new Error("missing visible article");
      }
      result = {
        ...(typeof body === "string" ? { visibleText: body } : {}),
        ok: true,
        requestedUrl: url,
        url: finalUrl,
        html,
        revision: `crawled:${crawledAt}`,
        crawledAt,
      };
    }
  } catch (error) {
    // CDP 연결 실패(폰 미연결·forward 끊김)는 차단과 구분해 즉시 드러낸다 — 조용한 skip 금지.
    result = { ok: false, status: "blocked", reason: `cdp_fetch_failed:${(error as Error).name}:${(error as Error).message.slice(0, 120)}` };
  }

  // cleanup은 fail-close다 — closeTarget 실패를 삼키면 488회 탭이 누적된다(삼순 P0).
  try { ws?.close(); } catch { /* 이미 닫힘 */ }
  if (targetId && browserSession) {
    try {
      const closed = await browserSession.send("Target.closeTarget", { targetId }, 10_000) as { success?: boolean };
      if (closed.success !== true) throw new Error(`Target.closeTarget success=${String(closed.success)}`);
    } catch (error) {
      // 성공한 fetch라도 cleanup이 실패하면 blocked로 바꿔 전역 중단시킨다 — 탭만 닫고
      // 폰 Chrome은 죽이지 않는다는 계약은 그대로다(closeTarget은 탭 단위).
      result = { ok: false, status: "blocked", reason: `cdp_cleanup_failed:${(error as Error).message.slice(0, 120)}` };
    }
  }
  try { browserWs?.close(); } catch { /* 이미 닫힘 */ }
  return result;
}
