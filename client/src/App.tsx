import { queueChanged, queueDelay, snapshotTime, noticeCounts, dueText, noticeStatus } from "./queueState";
import { Fragment } from "react";
import { kmWindow, problemNeighbours, meterRuns, activityOrder } from "./presentation";
import {
lazy,
memo,
Suspense,
useEffect,
useMemo,
useRef,
useState,
type ChangeEvent,
type DragEvent,
} from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { fileToBase64 } from "@hatch/space-sdk/client";
import { api, type ApiResponse } from "./api";
// Detail-only map + uPlot code is split out of the first screen. The
// component and every action it calls are unchanged; it simply loads
// when a record is opened instead of blocking 处理/记录 startup.
const RecordDetail = lazy(() =>
  import("./Detail").then((module) => ({ default: module.RecordDetail })),
);
import { formatCountdown, useNow } from "./format";
import {
activeAppliedRepairs,
isAutoMisuseEntry,
isMediumRepair,
repairDisplayState,
} from "./repairState";
import { listRecord } from "../../server/src/listView";
import {
  currentVerdict,
} from "../../server/src/deliveryRules";
import {
  createUploadJobs,
  updateUploadJob,
  type UploadJob,
} from "./uploadJobs";
import { claimHandoverIds, releaseHandoverIds, mergeEvidence, statusForTab } from "./firstBatchState";

type RecordItem = DetailData["record"];
type ListItem = ApiResponse<typeof api, "listRecords">["records"][number];
type ListData = ApiResponse<typeof api, "listRecords">;
type DetailData = ApiResponse<typeof api, "getRecordDetail">;
type HandoverResult = ApiResponse<typeof api, "startUpload">;

// Countdown rule (2026-12-12, id=8 玛德琳): a countdown may render
// ONLY for a record that is truly scheduled AND handed over
// (handedOverAt stamped by the user's 「交给小小v」 tap) AND has a
// trigger instant. A scheduled-looking row without the handover
// stamp shows the 「交给小小v」 button instead — never a countdown.
function isHandedScheduled(record: RecordItem | ListItem): boolean {
  return (
    record.status === "scheduled" &&
    record.handedOverAt !== null &&
    record.scheduledUploadAt !== null
  );
}
type RepairResult = ApiResponse<typeof api, "repairRecord">["result"];
type RepairDetail = NonNullable<
  ApiResponse<typeof api, "getRepairDetail">["detail"]
>;
type Filter = "all" | "confirm" | "queue" | "done" | "cancelled";
type Page = "process" | "records" | "trends" | "settings";

// Presentation-only line icons for the bottom tab bar. One currentColor
// SVG per destination; the label underneath always carries the meaning.
function TabIcon({ page }: { page: Page }) {
  const paths: Record<Page, React.ReactNode> = {
    process: (
      <>
        <circle cx="12" cy="12" r="8.5" />
        <path d="m8.5 12.2 2.4 2.4 4.8-5" />
      </>
    ),
    records: (
      <>
        <path d="M8 6h12M8 12h12M8 18h12" />
        <path d="M4 6h.01M4 12h.01M4 18h.01" />
      </>
    ),
    trends: (
      <>
        <path d="M4 19V5" />
        <path d="M4 19h16" />
        <path d="m7 15 3.5-4 3 2.5L18 8" />
      </>
    ),
    settings: (
      <>
        <path d="M5 7h9M18 7h1M5 12h3M12 12h7M5 17h11M20 17h-1" />
        <circle cx="16" cy="7" r="2" />
        <circle cx="10" cy="12" r="2" />
        <circle cx="18" cy="17" r="2" />
      </>
    ),
  };
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      className="h-6 w-6"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {paths[page]}
    </svg>
  );
}

function PageHeader({ title, subtitle }: { title: string; subtitle: string }) {
  return (
    <header className="pt-5 pb-4">
      <h1 className="large-title">{title}</h1>
      <p className="mt-1 text-sm text-[var(--dim)]">{subtitle}</p>
    </header>
  );
}

const STATUS_LABEL: Record<RecordItem["status"], string> = {
  pending_confirm: "待我确认",
  pending_upload: "待交付",
  scheduled: "已定时",
  uploading: "已派发 · 导入中",
  uploaded: "已导入 iGPSport",
  upload_failed: "导入失败",
  cancelled: "已取消",
};

const VERDICT_LABEL: Record<RecordItem["verdict"], string> = {
  pass: "检查通过",
  warn: "警告",
  fail: "不通过",
};

function badgeStyle(kind: "ok" | "warn" | "bad" | "dim" | "info"): React.CSSProperties {
  const map = {
    ok: { color: "var(--ok)", background: "var(--ok-bg)" },
    warn: { color: "var(--warn)", background: "var(--warn-bg)" },
    bad: { color: "var(--bad)", background: "var(--bad-bg)" },
    dim: { color: "var(--dim)", background: "var(--surface-alt)" },
    info: { color: "var(--info)", background: "var(--info-bg)" },
  } as const;
  return map[kind];
}

function Badge({ kind, children }: { kind: "ok" | "warn" | "bad" | "dim" | "info"; children: React.ReactNode }) {
  return (
    <span
      className="inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold whitespace-nowrap"
      style={badgeStyle(kind)}
    >
      {children}
    </span>
  );
}

function statusKind(s: RecordItem["status"], held: boolean): "ok" | "warn" | "bad" | "dim" {
  if (s === "uploaded") return "ok";
  if (s === "pending_upload") return "ok";
  if (s === "scheduled") return "warn";
  if (s === "uploading") return "warn";
  if (s === "upload_failed") return "bad";
  if (s === "cancelled") return "dim";
  return held ? "dim" : "warn";
}

function fmtDuration(sec: number | null): string {
  if (sec === null) return "—";
  const s = Math.round(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}` : `${m}:${String(r).padStart(2, "0")}`;
}

function num(v: number | null, suffix = ""): string {
  return v === null ? "—" : `${v}${suffix}`;
}

// One-line summary of a stored test-notify result: drop the
// parenthesised technical detail (chat ids, tool limits) — the full
// text stays available collapsed under 查看详情.
function summarizeNotifyResult(text: string): string {
  const head = text.split(/[（(]/)[0]?.trim() ?? text;
  const summary = head.replace(/[；;，,。\s]+$/, "");
  return summary.length > 60 ? `${summary.slice(0, 60)}…` : summary;
}

interface DetailReturn {
  page: Page;
  recordId: number;
  scrollY: number;
  viewportOffset: number | null;
  visibleRecordCount: number;
}

// The SDK's generated root is the fixed overflow:auto page scroller;
// window.scrollY stays 0 in the Muse shell, so return-position and
// page-top navigation must read/write that element when it exists.
function pageScroller(): HTMLElement | null {
  return document.querySelector<HTMLElement>("[data-generated-space-root]");
}
function pageScrollY(): number {
  return pageScroller()?.scrollTop ?? window.scrollY;
}
function scrollPageTo(top: number, behavior: ScrollBehavior = "auto"): void {
  const scroller = pageScroller();
  if (scroller) scroller.scrollTo({ top, behavior });
  else window.scrollTo({ top, behavior });
}

export function App() {
  const queryClient = useQueryClient();
  // Four presentation pages (2026-12-13): 处理 / 记录 / 趋势 / 设置.
  // This is navigation state only — every query, mutation, condition
  // and record action below is the existing one, moved not rewritten.
  const [page, setPage] = useState<Page>("process");
  const [filter, setFilter] = useState<Filter>("all");
  const [searchText, setSearchText] = useState("");
  const [debouncedSearchText, setDebouncedSearchText] = useState("");
  const [visibleRecordCount, setVisibleRecordCount] = useState(12);
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [distanceRange, setDistanceRange] = useState<string>("all");
  const [batchMessage, setBatchMessage] = useState<{
    kind: "ok" | "warn" | "bad";
    text: string;
  } | null>(null);
  const [recheckNoticeId, setRecheckNoticeId] = useState<number | null>(null);
  const [handoverPendingIds, setHandoverPendingIds] = useState<number[]>([]);
  const [pendingReturn, setPendingReturn] = useState<DetailReturn | null>(null);
  const [testNotifyMessage, setTestNotifyMessage] = useState("");
  const now = useNow();
  const [jobs, setJobs] = useState<UploadJob[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [detailId, setDetailId] = useState<number | null>(null);
  const [detailFocus, setDetailFocus] = useState<"repair" | null>(null);
  // Bumped by the detail page's issue shortcut above the track curve
  // (user rule 2026-12-12); RecordCard reacts to the change by opening
  // its existing repair plan and scrolling to it. Mounting with a
  // stale value never triggers it (RecordCard seeds its ref from it).
  const [detailRepairSignal, setDetailRepairSignal] = useState(0);
  const fileInput = useRef<HTMLInputElement>(null);
  const recordsListRef = useRef<HTMLElement>(null);
  const uploadJobCounter = useRef(0);
  const detailReturnRef = useRef<DetailReturn | null>(null);
  // Synchronous claim set plus React mirror (FUN-10): the report-top,
  // repair-result, processing, list and batch entries all share it, so
  // a second entry cannot start a parallel request for the same ID
  // even before React has repainted the disabled buttons.
  const handoverBusyRef = useRef(new Set<number>());
  const claimHandover = (ids: number[]): boolean => {
    if (!claimHandoverIds(handoverBusyRef.current, ids)) return false;
    setHandoverPendingIds([...handoverBusyRef.current]);
    return true;
  };
  const releaseHandover = (ids: number[]) => {
    releaseHandoverIds(handoverBusyRef.current, ids);
    setHandoverPendingIds([...handoverBusyRef.current]);
  };
  const runHandover = async (id: number): Promise<HandoverResult> => {
    if (!claimHandover([id])) {
      throw new Error("这条正在交付，另一个入口不会重复发送。");
    }
    try {
      return await api.startUpload({ id });
    } finally {
      releaseHandover([id]);
    }
  };

  useEffect(() => {
    const timer = window.setTimeout(
      () => setDebouncedSearchText(searchText),
      120,
    );
    return () => window.clearTimeout(timer);
  }, [searchText]);
  useEffect(() => {
    setVisibleRecordCount(12);
  }, [filter, debouncedSearchText, statusFilter, dateFrom, dateTo, distanceRange]);
  useEffect(() => {
    if (detailId !== null || !pendingReturn) return;
    let secondFrame = 0;
    const firstFrame = window.requestAnimationFrame(() => {
      secondFrame = window.requestAnimationFrame(() => {
        const element = document.querySelector<HTMLElement>(
          `[data-record-id="${pendingReturn.recordId}"]`,
        );
        if (element && pendingReturn.viewportOffset !== null) {
          scrollPageTo(
            Math.max(
              0,
              pageScrollY() +
                element.getBoundingClientRect().top -
                pendingReturn.viewportOffset,
            ),
          );
        } else {
          // Deleted or newly filtered out: the saved pixel position is
          // the nearest honest place, rather than jumping to the top.
          scrollPageTo(pendingReturn.scrollY);
        }
        setPendingReturn(null);
      });
    });
    return () => {
      window.cancelAnimationFrame(firstFrame);
      window.cancelAnimationFrame(secondFrame);
    };
  }, [detailId, pendingReturn, page]);

  const recordsQuery = useQuery({
    queryKey: ["records"],
    queryFn: () => api.listRecords({ limit: 100 }),
    staleTime: 10000,
  });
  const queue = useQuery({
    queryKey: ["queue-snapshot"],
    queryFn: () => api.getQueueSnapshot({}),
    // An immediately applied handover can be newer than the last snapshot.
    refetchInterval: q => Math.min(queueDelay(q.state.data),
      recordsQuery.data && q.state.data ? queueDelay({
        serverNow: q.state.data.serverNow, records: recordsQuery.data.records,
      }) : 15000),
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: "always",
  });
  useEffect(() => {
    const current = queryClient.getQueryData<ListData>(["records"]);
    if (current && queue.data && queueChanged(current.records, queue.data.records)) {
      void queryClient.invalidateQueries({ queryKey: ["records"] }, { cancelRefetch: false });
    }
  }, [queryClient, queue.data, queue.dataUpdatedAt]);
  const serverNow = queue.isError || recordsQuery.isError ? undefined :
    snapshotTime(queue.data?.serverNow,queue.dataUpdatedAt,now);
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["records"] });
  // Apply a mutation's returned record to the list cache immediately
  // (2026-12-12, id=8): after repair/undo/recheck/handover the card's
  // status, countdown, and 「交给小小v」 button must reflect the
  // server's answer on the spot — not after a refetch, and never only
  // after leaving and re-entering the space. The invalidate refetch
  // still runs afterwards to reconcile counts and other records.
  const applyRecord = (updated: RecordItem, refreshDerived = false) => {
    queryClient.setQueryData<ListData>(["records"], (prev) => {
      if (!prev) return prev;
      const records = prev.records.map((r) =>
        r.id === updated.id ? listRecord(updated) : r,
      );
      return {
        ...prev,
        records,
        counts: queue.data?.truncated ? prev.counts : {
          pendingConfirm: records.filter((r) => r.status === "pending_confirm").length,
          pendingUpload: records.filter((r) => r.status === "pending_upload").length,
          scheduled: records.filter((r) => r.status === "scheduled").length,
          uploading: records.filter((r) => r.status === "uploading").length,
          uploaded: records.filter((r) => r.status === "uploaded").length,
          uploadFailed: records.filter((r) => r.status === "upload_failed").length,
          cancelled: records.filter((r) => r.status === "cancelled").length,
        },
      };
    });
    if (refreshDerived) {
      // Invalidation alone can reuse an in-flight initial read of the old file.
      for (const key of ["record-detail", "meter-detail", "repair-detail"]) {
        void queryClient.cancelQueries({ queryKey: [key, updated.id] });
      }
    }
    queryClient.setQueryData<DetailData>(
      ["record-detail", updated.id],
      (prev) => prev ? {
        ...prev, record: updated,
        ...(refreshDerived ? { track: null, trackError: "轨迹证据待刷新" } : {}),
      } : prev,
    );
    void queryClient.invalidateQueries({
      queryKey: ["record-detail", updated.id],
    });
    if (refreshDerived) {
      // FUN-05: repair/undo/recheck explicitly refresh every derived
      // view for this record. Prefix invalidation covers the expanded
      // kilometre and repair comparison without relying on version
      // (undo decrements it); component state keeps km, cursor and
      // expanded sections in place while active queries refetch.
      void queryClient.invalidateQueries({
        queryKey: ["meter-detail", updated.id],
      });
      void queryClient.invalidateQueries({
        queryKey: ["repair-detail", updated.id],
      });
    }
  };
  const setAuto = useMutation({
    mutationFn: (enabled: boolean) => api.setAutoHandover({ enabled }),
    onSuccess: invalidate,
  });
  const setAutoRepair = useMutation({
    mutationFn: (enabled: boolean) => api.setAutoRepairHigh({ enabled }),
    onSuccess: invalidate,
  });
  const batchHandover = useMutation({
    mutationFn: async (ids: number[]) => {
      if (ids.length === 0) throw new Error("本次没有符合批量条件的记录。");
      if (!claimHandover(ids)) {
        throw new Error("其中一条正在交付，批量入口不会重复发送。");
      }
      try {
        return await api.batchStartUpload({ ids });
      } finally {
        releaseHandover(ids);
      }
    },
    onSuccess: (result) => {
      const incomplete = result.results.filter((r) => !r.ok);
      setBatchMessage({
        kind:
          result.outcome === "all_success"
            ? "ok"
            : result.outcome === "partial_failure"
              ? "warn"
              : "bad",
        text:
          result.message +
          (incomplete.length > 0
            ? ` 未完成：${incomplete
                .map(
                  (r) =>
                    `#${r.id} ${r.stage === "waiting_redispatch" ? "等待重新派发" : "未交付"}（${r.message}）`,
                )
                .join("；")}`
            : ""),
      });
      invalidate();
    },
    onError: (e) => {
      void invalidate();
      setBatchMessage({
        kind: "bad",
        text: `批量请求未完成，请刷新核对各条状态：${e instanceof Error ? e.message : "未知错误"}`,
      });
    },
  });
  const testNotify = useMutation({
    mutationFn: () => api.sendTestNotifications({}),
    onSuccess: (result) => {
      setTestNotifyMessage(result.message);
      invalidate();
    },
    onError: (e) =>
      setTestNotifyMessage(
        `测试通知派发失败：${e instanceof Error ? e.message : "未知错误"}`,
      ),
  });

  // Confirm button in the detail report at the top (2026-12-13): the
  // same startUpload handover as the 处理与修复 section, so confirming
  // next to the problems runs identical server logic. The section
  // below keeps its own button and messages.
  const [detailHandoverMessage, setDetailHandoverMessage] = useState("");
  const [detailHandoverError, setDetailHandoverError] = useState("");
  useEffect(() => {
    setDetailHandoverMessage("");
    setDetailHandoverError("");
  }, [detailId]);
  const detailHandover = useMutation({
    mutationFn: (id: number) => runHandover(id),
    onSuccess: (result) => {
      setDetailHandoverError("");
      setDetailHandoverMessage(result.message);
      applyRecord(result.record);
      invalidate();
    },
    onError: (e) =>
      setDetailHandoverError(
        e instanceof Error ? e.message : "交给小小v失败",
      ),
  });

  const uploadFiles = async (files: File[]) => {
    const fitFiles = files.filter((f) => f.size > 0);
    if (fitFiles.length === 0) return;
    let lastUploadedId: number | null = null;
    const newJobs = createUploadJobs(
      fitFiles.map((file) => file.name),
      () => `upload-${Date.now()}-${++uploadJobCounter.current}`,
    );
    setJobs((prev) => [...newJobs, ...prev]);
    for (const [index, file] of fitFiles.entries()) {
      const job = newJobs[index];
      if (!job) continue;
      try {
        if (file.size > 15 * 1024 * 1024) throw new Error("文件超过 15MB 上限");
        const { dataBase64 } = await fileToBase64(file);
        const { record, message } = await api.uploadFit({
          filename: file.name,
          dataBase64,
        });
        lastUploadedId = record.id;
        setJobs((prev) =>
          updateUploadJob(prev, job.id, {
            state: "done",
            recordId: record.id,
            message:
              message ??
              (record.status === "pending_upload"
                ? "检查通过，已停在待交付；点「交给小小v」后按结束时间+5分钟缓冲定时/上传"
                : "检查完成，这条有警告/不通过，停在待我确认；确认后点「交给小小v」"),
          }),
        );
      } catch (e) {
        setJobs((prev) =>
          updateUploadJob(prev, job.id, {
            state: "error",
            message: e instanceof Error ? e.message : "上传失败",
          }),
        );
      }
      invalidate();
    }
    // Auto-show the map: open the freshly uploaded record's detail (map
    // expanded at the top) with no extra tap. Scheduling/import waits
    // for 「交给小小v」 unless the auto-handover switch is on.
    if (lastUploadedId !== null) {
      detailReturnRef.current = {
        page: "process",
        recordId: lastUploadedId,
        scrollY: pageScrollY(),
        viewportOffset: null,
        visibleRecordCount,
      };
      setDetailId(lastUploadedId);
    }
  };

  const onPick = (e: ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = "";
    void uploadFiles(files);
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    void uploadFiles(Array.from(e.dataTransfer.files));
  };

  const data = recordsQuery.data;
  const counts = data?.counts;
  const allRecords = useMemo(() => data?.records ?? [], [data]);
  const pendingUploadCount = useMemo(
    () => allRecords.filter((r) => r.status === "pending_upload").length,
    [allRecords],
  );
  // The button count and request are this one explicit array. The
  // server revalidates it, but can never add a record outside it.
  const batchEligibleIds = useMemo(
    () =>
      allRecords
        .filter((record) => record.view.eligible)
        .map((record) => record.id),
    [allRecords],
  );
  const hasSearchFilters =
    debouncedSearchText.trim() !== "" ||
    statusFilter !== "all" ||
    dateFrom !== "" ||
    dateTo !== "" ||
    distanceRange !== "all";
  const records = useMemo(() => allRecords.filter((r) => {
    if (filter === "confirm" && r.status !== "pending_confirm") return false;
    if (
      filter === "queue" &&
      !(
        r.status === "pending_upload" ||
        r.status === "scheduled" ||
        r.status === "uploading" ||
        r.status === "upload_failed"
      )
    )
      return false;
    if (filter === "done" && r.status !== "uploaded") return false;
    if (filter === "cancelled" && r.status !== "cancelled") return false;
    if (filter === "all" && r.status === "cancelled" && statusFilter !== "cancelled")
      return false;
    if (statusFilter !== "all" && r.status !== statusFilter) return false;
    const q = debouncedSearchText.trim().toLowerCase();
    if (
      q &&
      !r.originalFilename.toLowerCase().includes(q) &&
      !r.correctedFilename.toLowerCase().includes(q) &&
      !(r.summary.startTimeBeijing ?? "").includes(q) &&
      !String(r.id).includes(q)
    )
      return false;
    // Activity date = Beijing start date (YYYY-MM-DD prefix).
    const startDate = (r.summary.startTimeBeijing ?? "")
      .slice(0, 10)
      .replaceAll("/", "-");
    if (dateFrom && (!startDate || startDate < dateFrom)) return false;
    if (dateTo && (!startDate || startDate > dateTo)) return false;
    const dist = r.summary.distanceKm;
    if (distanceRange !== "all") {
      if (dist === null) return false;
      if (distanceRange === "lt20" && !(dist < 20)) return false;
      if (distanceRange === "20to50" && !(dist >= 20 && dist < 50)) return false;
      if (distanceRange === "50to100" && !(dist >= 50 && dist < 100)) return false;
      if (distanceRange === "gte100" && !(dist >= 100)) return false;
    }
    return true;
  }), [allRecords, filter, statusFilter, debouncedSearchText, dateFrom, dateTo, distanceRange]);
  const nextScheduled = useMemo(
    () =>
      allRecords
        .filter(isHandedScheduled)
        .sort(
          (a, b) =>
            new Date(a.scheduledUploadAt ?? 0).getTime() -
            new Date(b.scheduledUploadAt ?? 0).getTime(),
        )[0] ?? null,
    [allRecords],
  );
  const openDetail = (id: number, focus: "repair" | null = null) => {
    if (detailId === null) {
      const element = document.querySelector<HTMLElement>(
        `[data-record-id="${id}"]`,
      );
      detailReturnRef.current = {
        page,
        recordId: id,
        scrollY: pageScrollY(),
        viewportOffset: element?.getBoundingClientRect().top ?? null,
        visibleRecordCount,
      };
    }
    setDetailFocus(focus);
    setDetailId(id);
  };
  const closeDetail = () => {
    const target = detailReturnRef.current;
    detailReturnRef.current = null;
    setDetailId(null);
    setDetailFocus(null);
    if (target) {
      setPage(target.page);
      setVisibleRecordCount(target.visibleRecordCount);
      setPendingReturn(target);
    }
  };
  const goPage = (next: Page) => {
    detailReturnRef.current = null;
    setPendingReturn(null);
    setDetailId(null);
    setDetailFocus(null);
    setPage(next);
    scrollPageTo(0);
  };
  const goRecords = (nextFilter: Filter) => {
    setFilter(nextFilter);
    goPage("records");
  };
  const goExactStatus = (status: string, broadFilter: Filter) => {
    // A home count is a promise about one exact status. Clear only the
    // conflicting search/date/distance conditions for this jump;
    // ordinary tab switching still preserves the user's filters.
    setSearchText("");
    setDebouncedSearchText("");
    setDateFrom("");
    setDateTo("");
    setDistanceRange("all");
    setStatusFilter(status);
    setFilter(broadFilter);
    goPage("records");
  };
  const scrollToRecords = () => {
    recordsListRef.current?.scrollIntoView({
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "auto"
        : "smooth",
      block: "start",
    });
  };
  const recentRecords = useMemo(
    () =>
      allRecords
        .filter((record) => record.status !== "cancelled")
        .slice(0, 3),
    [allRecords],
  );
  const recordsQueryState = recordsQuery.isPending ? (
    <p role="status" className="ios-card mb-3 rounded-[var(--radius)] px-4 py-5 text-center text-sm text-[var(--dim)]">
      正在读取记录…
    </p>
  ) : recordsQuery.isError ? (
    <div role="alert" className="mb-3 rounded-[var(--radius)] p-4 text-sm" style={badgeStyle("bad")}>
      加载失败：{recordsQuery.error instanceof Error ? recordsQuery.error.message : "未知错误"}
      <button
        type="button"
        aria-label="重新加载"
        className="ml-3 font-semibold underline"
        onClick={() => recordsQuery.refetch()}
      >
        重试
      </button>
    </div>
  ) : null;

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <main className="mx-auto w-full max-w-3xl px-4 pb-36">
        {queue.data?.truncated && detailId === null && (
          <p className="px-4 py-2 text-xs text-[var(--dim)]">全库超过 100 条。状态总数含全部记录，列表、搜索、批量、下一条定时和趋势仅覆盖最新 100 条。</p>
        )}
        {detailId !== null ? (
          <Suspense
            fallback={
              <p role="status" className="py-10 text-center text-sm text-[var(--dim)]">
                正在打开记录详情…
              </p>
            }
          >
          <RecordDetail
            recordId={detailId}
            onBack={closeDetail}
            onOpenRepairPlan={() => setDetailRepairSignal((n) => n + 1)}
            onHandover={() => detailHandover.mutate(detailId)}
            handoverPending={
              detailHandover.isPending || handoverPendingIds.includes(detailId)
            }
            handoverMessage={detailHandoverMessage}
            handoverError={detailHandoverError}
            recheckPreservedSchedule={recheckNoticeId === detailId}
            onEvidence={(detail) => {
              const evidence = listRecord(detail);
              queryClient.setQueryData<ListData>(["records"], prev => prev && ({
                ...prev, records: prev.records.map(row => mergeEvidence(row, evidence)),
              }));
            }}
            serverNow={serverNow}
            listRecord={allRecords.find((r) => r.id === detailId)}
            meterSection={(detailRecord) =>
              detailRecord.report.meterSummary ? (
                <MeterSection
                  recordId={detailRecord.id}
                  summary={detailRecord.report.meterSummary}
                  derivedGrade={detailRecord.report.checks.some(
                    (c) =>
                      c.id === "slope" &&
                      c.evidence.startsWith("无记录坡度"),
                  )}
                />
              ) : null
            }
            repairSection={(detailRecord) => (
              <RecordCard
                key={`${detailRecord.id}-${detailFocus ?? "detail"}`}
                record={detailRecord}
                now={serverNow ?? now}
                variant="detail"
                initialRepairOpen={detailFocus === "repair"}
                repairOpenSignal={detailRepairSignal}
                handoverPending={handoverPendingIds.includes(detailRecord.id)}
                onHandover={() => runHandover(detailRecord.id)}
                onRechecked={setRecheckNoticeId}
                onChanged={invalidate}
                onRecordUpdated={applyRecord}
                onOpenDetail={() => openDetail(detailRecord.id)}
                onOpenRepair={() => openDetail(detailRecord.id, "repair")}
                onDeleted={closeDetail}
              />
            )}
          />
          </Suspense>
        ) : (
          <>
        {page === "process" && (
          <>
            <PageHeader
              title="处理"
              subtitle={
                recordsQuery.isPending
                  ? "正在读取队列"
                  : recordsQuery.isError
                    ? "队列状态未知，请重试"
                    : (counts?.pendingConfirm ?? 0) > 0
                      ? `${counts?.pendingConfirm} 条等你确认`
                      : (counts?.uploadFailed ?? 0) > 0
                        ? `${counts?.uploadFailed} 条上传失败`
                        : (counts?.pendingUpload ?? 0) > 0
                          ? `${counts?.pendingUpload} 条待交付`
                          : "没有需要你处理的记录"
              }
            />
            {recordsQueryState}
        {/* Decision summary: next upload first, then the three queue
            numbers that decide whether the user needs to do anything. */}
        <section aria-label="当前状态">
          {(queue.isError || recordsQuery.isError || (queue.data && !serverNow)) && (
            <p role="status" className="text-xs text-[var(--warn)]">队列同步暂不可用，显示上次读取结果</p>
          )}
          {nextScheduled?.scheduledUploadAt ? (
            <button
              type="button"
              aria-label={`下一条上传：${nextScheduled.originalFilename}，${dueText(nextScheduled.scheduledUploadAt, serverNow) || (serverNow ? formatCountdown(new Date(nextScheduled.scheduledUploadAt).getTime(), serverNow) : "等待同步")}，查看详情`}
              className="ios-card w-full min-w-0 rounded-[24px] px-5 py-5 text-left"
              onClick={() => openDetail(nextScheduled.id)}
            >
              <span className="flex items-center justify-between gap-3">
                <span className="text-sm font-bold" style={{ color: "var(--accent)" }}>下一条上传</span>
                <span aria-hidden className="text-lg font-semibold text-[var(--dim)]">›</span>
              </span>
              <span className={dueText(nextScheduled.scheduledUploadAt, serverNow) ? "mt-1 block text-base font-bold" : "mt-1 block text-[34px] font-bold leading-tight tracking-tight tabular-nums"}>
                {dueText(nextScheduled.scheduledUploadAt, serverNow) || (serverNow ? formatCountdown(new Date(nextScheduled.scheduledUploadAt).getTime(), serverNow) : "等待同步")}
              </span>
              <span className="mt-1 block text-sm font-semibold tabular-nums">
                北京时间 {nextScheduled.scheduleTriggerBeijing ?? ""}
              </span>
              <span className="mt-0.5 block break-all text-sm leading-relaxed text-[var(--dim)]">
                {nextScheduled.originalFilename}
              </span>
            </button>
          ) : (
            <div className="ios-card rounded-[24px] px-5 py-5">
              <span className="block text-sm font-bold" style={{ color: "var(--accent)" }}>下一条上传</span>
              <span className="mt-1 block text-[28px] font-bold leading-tight">{recordsQuery.isPending ? "加载中…" : recordsQuery.isError ? "状态未知" : "暂无定时"}</span>
              <span className="mt-1 block text-sm text-[var(--dim)]">{recordsQuery.isPending ? "正在读取记录" : recordsQuery.isError ? "记录加载失败，重试后再看定时" : "交付未来活动后会显示倒计时"}</span>
            </div>
          )}
          <div className="mt-3 grid grid-cols-3 gap-2">
            <CountCell
              label="待我确认"
              value={counts?.pendingConfirm}
              alert={(counts?.pendingConfirm ?? 0) > 0}
              color="var(--warn)"
              onClick={() => goExactStatus("pending_confirm", "confirm")}
            />
            <CountCell
              label="已定时"
              value={counts?.scheduled}
              color="var(--metric-time)"
              onClick={() => goExactStatus("scheduled", "queue")}
            />
            <CountCell
              label="待交付"
              value={counts?.pendingUpload}
              color="var(--metric-distance)"
              onClick={() => goExactStatus("pending_upload", "queue")}
            />
          </div>
        </section>

        {/* Upload zone */}
        <section
          aria-label="上传 FIT 文件"
          className="mt-3 rounded-[24px] border border-dashed px-5 py-5"
          style={{
            borderColor: dragOver ? "var(--accent)" : "var(--border)",
            background: "var(--surface)",
          }}
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={onDrop}
        >
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <h2 className="text-lg font-bold">上传 FIT</h2>
              <p className="mt-0.5 text-sm text-[var(--dim)]">
                保留原设备和来源标记，缺天气时尝试补写。有警告会等你确认。
              </p>
            </div>
            <button
              type="button"
              aria-label="选择 FIT 文件上传"
              className="min-h-12 shrink-0 rounded-full px-5 py-3 text-sm font-bold"
              style={{ background: "var(--accent)", color: "var(--on-accent)" }}
              onClick={() => fileInput.current?.click()}
            >
              选择 .fit 文件（可多选）
            </button>
          </div>
          <input
            ref={fileInput}
            type="file"
            accept=".fit"
            multiple
            className="hidden"
            aria-label="FIT 文件选择"
            onChange={onPick}
          />
          {jobs.length > 0 && (
            <ul className="mt-3 space-y-2 border-t pt-3" style={{ borderColor: "var(--border)" }}>
              {jobs.slice(0, 8).map((job) => (
                <li key={job.id} className="flex items-start gap-2 text-sm">
                  <span
                    aria-hidden
                    className="mt-0.5 font-bold"
                    style={{
                      color:
                        job.state === "error"
                          ? "var(--bad)"
                          : job.state === "done"
                            ? "var(--ok)"
                            : "var(--warn)",
                    }}
                  >
                    {job.state === "uploading" ? "◌" : job.state === "done" ? "✓" : "✕"}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-mono text-xs font-semibold">{job.name}</span>
                    <span className="block text-xs text-[var(--dim)]">
                      {job.state === "uploading" ? "检查中…" : job.message}
                    </span>
                    {job.recordId !== undefined && (
                      <button
                        type="button"
                        aria-label={`查看上传记录 #${job.recordId}：${job.name}`}
                        className="min-h-11 text-xs font-bold underline"
                        style={{ color: "var(--accent)" }}
                        onClick={() => openDetail(job.recordId as number)}
                      >
                        查看记录 #{job.recordId}
                      </button>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
        {/* Batch handover: count and request are batchEligibleIds. */}
        {pendingUploadCount >= 1 && (
          <section
            aria-label="批量交付"
            className="mt-3 rounded-[var(--radius)] px-4 py-3"
            style={{
              background: batchEligibleIds.length > 0 ? "var(--ok-bg)" : "var(--surface)",
              border: `1px solid ${batchEligibleIds.length > 0 ? "var(--ok)" : "var(--border)"}`,
            }}
          >
            <button
              type="button"
              aria-label={`一键全部交给小小v，共 ${batchEligibleIds.length} 条符合批量条件`}
              className="w-full rounded-full py-3 text-base font-bold disabled:opacity-50"
              style={{ background: "var(--accent)", color: "var(--on-accent)" }}
              disabled={
                batchHandover.isPending ||
                batchEligibleIds.length === 0 ||
                batchEligibleIds.some((id) => handoverPendingIds.includes(id))
              }
              onClick={() => batchHandover.mutate([...batchEligibleIds])}
            >
              {batchHandover.isPending
                ? "批量交付中…"
                : `一键全部交给小小v（${batchEligibleIds.length} 条符合批量条件）`}
            </button>
            <p className="mt-1.5 text-center text-xs text-[var(--dim)]">
              待交付共 {pendingUploadCount} 条；只批量当前全部检查、GPS 与佳明 SDK 都明确通过的记录。警告、不通过、硬校验未通过或第二意见未完成仍逐条审核。
            </p>
          </section>
        )}
        {batchMessage && (
          <p
            role={batchMessage.kind === "ok" ? "status" : "alert"}
            className="mt-3 rounded-lg px-3 py-2 text-sm"
            style={badgeStyle(batchMessage.kind)}
          >
            {batchMessage.text}
          </p>
        )}
            <section aria-label="最近记录" className="mt-7">
              <div className="flex items-center justify-between gap-3">
                <h2 className="text-xl font-bold">最近记录</h2>
                <button
                  type="button"
                  aria-label="查看全部记录"
                  className="min-h-11 rounded-full px-3 text-sm font-bold"
                  style={{ color: "var(--accent)" }}
                  onClick={() => goRecords("all")}
                >
                  全部记录 ›
                </button>
              </div>
              <div className="mt-3 space-y-3">
                {data && recentRecords.length === 0 && (
                  <div className="ios-card rounded-[24px] p-6 text-center text-sm text-[var(--dim)]">
                    {allRecords.length === 0
                      ? "还没有记录。把 FIT 文件传上来，检查和修正会自动完成。"
                      : "最近没有未取消的记录；已取消记录仍在记录页。 "}
                  </div>
                )}
                {recentRecords.map((record) => (
                  <RecordCard
                    key={record.id}
                    record={record}
                    now={serverNow ?? now}
                    handoverPending={handoverPendingIds.includes(record.id)}
                    onHandover={() => runHandover(record.id)}
                    onRechecked={setRecheckNoticeId}
                    onChanged={invalidate}
                    onRecordUpdated={applyRecord}
                    onOpenDetail={() => openDetail(record.id)}
                    onOpenRepair={() => openDetail(record.id, "repair")}
                  />
                ))}
              </div>
            </section>
          </>
        )}

        {page === "records" && (
          <>
            <PageHeader
              title="记录"
              subtitle={data ? `已加载 ${allRecords.length} 条 · 已定时 ${counts?.scheduled ?? 0} · 已导入 ${counts?.uploaded ?? 0} · 已取消 ${counts?.cancelled ?? 0}` : "正在读取记录"}
            />
            {recordsQueryState}
        {/* Search / filter by date, distance, status */}
        <section
          aria-label="记录搜索筛选"
          className="ios-card rounded-[24px] px-4 py-4"
        >
          <p className="text-base font-bold">搜索筛选</p>
          <div className="mt-2 grid grid-cols-2 gap-2">
            <label className="col-span-2 min-w-0 text-xs text-[var(--dim)]">
              搜索（文件名 / 开始日期 / 记录号）
              <input
                type="search"
                aria-label="搜索记录"
                placeholder="如 Paris、2026/12、#7"
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") scrollToRecords();
                }}
                className="mt-1 w-full min-w-0 max-w-full rounded-lg px-3 py-2 text-base sm:text-sm"
                style={{ background: "var(--bg)", color: "var(--text)", border: "1px solid var(--border)" }}
              />
            </label>
          </div>
          <details className="mt-1">
            <summary aria-label="展开更多筛选，状态、距离和日期" className="flex cursor-pointer items-center justify-between text-sm font-semibold">
              <span>更多筛选</span>
              <span aria-hidden className="text-xs text-[var(--dim)]">状态 · 距离 · 日期 ›</span>
            </summary>
            <div className="grid grid-cols-2 gap-2 pb-1">
            <label className="min-w-0 text-xs text-[var(--dim)]">
              状态
              <select
                aria-label="按状态筛选"
                value={statusFilter}
                onChange={(e) => { setFilter("all"); setStatusFilter(e.target.value); }}
                className="mt-1 w-full min-w-0 max-w-full rounded-lg px-2 py-2 text-base sm:text-sm"
                style={{ background: "var(--bg)", color: "var(--text)", border: "1px solid var(--border)" }}
              >
                <option value="all">全部状态</option>
                <option value="pending_confirm">待我确认</option>
                <option value="pending_upload">待交付</option>
                <option value="scheduled">已定时</option>
                <option value="uploading">已派发 · 导入中</option>
                <option value="uploaded">已导入</option>
                <option value="upload_failed">上传失败</option>
                <option value="cancelled">已取消</option>
              </select>
            </label>
            <label className="min-w-0 text-xs text-[var(--dim)]">
              距离
              <select
                aria-label="按距离筛选"
                value={distanceRange}
                onChange={(e) => setDistanceRange(e.target.value)}
                className="mt-1 w-full min-w-0 max-w-full rounded-lg px-2 py-2 text-base sm:text-sm"
                style={{ background: "var(--bg)", color: "var(--text)", border: "1px solid var(--border)" }}
              >
                <option value="all">全部距离</option>
                <option value="lt20">20 km 以内</option>
                <option value="20to50">20–50 km</option>
                <option value="50to100">50–100 km</option>
                <option value="gte100">100 km 以上</option>
              </select>
            </label>
            <label className="col-span-2 min-w-0 text-xs text-[var(--dim)] min-[520px]:col-span-1">
              开始日期从
              <input
                type="date"
                aria-label="开始日期从"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                className="mt-1 w-full min-w-0 max-w-full rounded-lg px-2 py-2 text-base sm:text-sm"
                style={{ background: "var(--bg)", color: "var(--text)", border: "1px solid var(--border)" }}
              />
            </label>
            <label className="col-span-2 min-w-0 text-xs text-[var(--dim)] min-[520px]:col-span-1">
              开始日期到
              <input
                type="date"
                aria-label="开始日期到"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                className="mt-1 w-full min-w-0 max-w-full rounded-lg px-2 py-2 text-base sm:text-sm"
                style={{ background: "var(--bg)", color: "var(--text)", border: "1px solid var(--border)" }}
              />
            </label>
            </div>
          </details>
          <p className="mt-2 flex items-center justify-between text-xs text-[var(--dim)]">
            <span role="status">
              {hasSearchFilters
                ? `筛选后 ${records.length} 条（已加载 ${allRecords.length} 条）`
                : `已加载 ${allRecords.length} 条，未设筛选`}
            </span>
            {hasSearchFilters && (
              <button
                type="button"
                aria-label="清除搜索筛选"
                className="font-semibold underline"
                onClick={() => {
                  setSearchText("");
                  setStatusFilter("all");
                  setDateFrom("");
                  setDateTo("");
                  setDistanceRange("all");
                }}
              >
                清除筛选
              </button>
            )}
          </p>
          <button
            type="button"
            aria-label={`查看筛选结果，共 ${records.length} 条`}
            className="mt-3 w-full rounded-full py-2.5 text-sm font-semibold"
            style={{ background: "var(--accent)", color: "var(--on-accent)" }}
            onClick={scrollToRecords}
          >
            查看筛选结果（{records.length} 条）
          </button>
        </section>
        {/* Filter tabs */}
        <nav aria-label="记录筛选" className="mt-4 flex flex-wrap gap-2">
          {(
            [
              ["all", "全部"],
              ["confirm", "待确认"],
              ["queue", "队列"],
              ["done", "已导入"],
              [
                "cancelled",
                counts && counts.cancelled > 0
                  ? `已取消 (${counts.cancelled})`
                  : "已取消",
              ],
            ] as [Filter, string][]
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-label={`筛选：${label}`}
              aria-pressed={filter === key}
              className="min-h-11 rounded-full px-4 py-2 text-sm font-semibold"
              style={
                filter === key
                  ? { background: "var(--text)", color: "var(--bg)" }
                  : { background: "var(--surface)", color: "var(--dim)", border: "1px solid var(--border)" }
              }
              onClick={() => {
                setStatusFilter((exact) => statusForTab(key, exact));
                setFilter(key);
              }}
            >
              {label}
            </button>
          ))}
        </nav>

        {/* Active search filters stay visible above the list. */}
        {hasSearchFilters && (
          <p
            role="status"
            className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg px-3 py-2 text-xs"
            style={badgeStyle("warn")}
          >
            <span>搜索筛选生效中：{records.length} 条（共 {allRecords.length} 条）</span>
            <button
              type="button"
              aria-label="修改搜索筛选"
              className="font-semibold underline"
              onClick={() => scrollPageTo(0, "smooth")}
            >
              修改筛选
            </button>
            <button
              type="button"
              aria-label="清除搜索筛选"
              className="font-semibold underline"
              onClick={() => {
                setSearchText("");
                setStatusFilter("all");
                setDateFrom("");
                setDateTo("");
                setDistanceRange("all");
              }}
            >
              清除筛选
            </button>
          </p>
        )}
        {/* Records: filters and counts cover every loaded record; cards mount in batches. */}
        <section ref={recordsListRef} aria-label="记录列表" className="mt-3 scroll-mt-4 space-y-3">
          {data && records.length === 0 && (
            <div
              className="ios-card rounded-[24px] p-6 text-center text-sm text-[var(--dim)]"
            >
              {hasSearchFilters
                ? "没有符合搜索/筛选条件的记录，换个条件或清除筛选再看。"
                : filter === "all"
                  ? "还没有记录。把 FIT 文件传上来，检查和修正会自动完成。"
                  : filter === "cancelled"
                    ? "没有已取消的记录。"
                    : "这个分类下没有记录。"}
            </div>
          )}
          {records.slice(0, visibleRecordCount).map((record) => (
            <RecordCard
              key={record.id}
              record={record}
              now={serverNow ?? now}
              handoverPending={handoverPendingIds.includes(record.id)}
              onHandover={() => runHandover(record.id)}
              onRechecked={setRecheckNoticeId}
              onChanged={invalidate}
              onRecordUpdated={applyRecord}
              onOpenDetail={() => openDetail(record.id)}
              onOpenRepair={() => openDetail(record.id, "repair")}
            />
          ))}
          {records.length > visibleRecordCount && (
            <button
              type="button"
              aria-label={`显示更多记录，已显示 ${visibleRecordCount} 条，共 ${records.length} 条`}
              className="ios-card min-h-12 w-full rounded-full px-4 text-sm font-bold"
              onClick={() => setVisibleRecordCount((count) => count + 12)}
            >
              显示更多（{visibleRecordCount} / {records.length}）
            </button>
          )}
        </section>
          </>
        )}

        {page === "trends" && (
          <>
            <PageHeader title="趋势" subtitle="数据质量与通知状态" />
            {recordsQueryState}
            {allRecords.length > 0 ? (
              <QualityTrend records={allRecords} />
            ) : data ? (
              <div className="ios-card rounded-[24px] p-6 text-center text-sm text-[var(--dim)]">
                还没有记录，上传 FIT 后这里会显示数据质量趋势。
              </div>
            ) : null}
        <section aria-label="结果通知" className="ios-card mt-3 rounded-[24px] px-4 py-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-base font-bold">结果通知</h2>
            <p className="text-xs text-[var(--dim)]">成功或最终失败时通知两边；主聊天不通知。</p>
          </div>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <NoticeChannel label="微信" {...noticeCounts(allRecords,false)} />
            <NoticeChannel label="骑行空间旁聊" {...noticeCounts(allRecords,true)} />
          </div>
        </section>
          </>
        )}

        {page === "settings" && (
          <>
            <PageHeader title="设置" subtitle="自动处理、通知与规则" />
            {recordsQueryState}
            <section aria-label="设置">
              <h2 className="section-label">自动化</h2>
{data === undefined ? (
                <div
                  role={recordsQuery.isError ? "alert" : "status"}
                  className="ios-card mt-3 rounded-[24px] px-4 py-5 text-sm text-[var(--dim)]"
                >
                  <p className="font-bold text-[var(--text)]">
                    {recordsQuery.isError ? "自动化状态未知" : "自动化开关读取中…"}
                  </p>
                  <p className="mt-1">
                    {recordsQuery.isError
                      ? "记录和设置加载失败，重试成功后再操作；这里不会猜测开关是开还是关。"
                      : "正在读取全自动交付和高置信自动修复的实际状态。"}
                  </p>
                </div>
              ) : (
                <>
{/* Auto-handover switch (default off) */}
        <section
          aria-label="全自动开关"
          className="ios-card mt-3 flex items-center justify-between gap-3 rounded-[24px] px-4 py-4"
        >
          <div className="min-w-0">
            <p className="text-base font-bold">
              全自动交付{data?.autoHandover ? " · 已开" : " · 已关"}
            </p>
            <p className="mt-0.5 text-xs text-[var(--dim)]">
              {data?.autoHandover
                ? "全部检查通过时自动交付；警告或不通过仍等你确认。"
                : "检查通过先停在待交付，由你点「交给小小v」。"}
            </p>
            {setAuto.isError && (
              <p role="alert" className="mt-1 text-xs" style={{ color: "var(--bad)" }}>
                开关切换失败：{setAuto.error instanceof Error ? setAuto.error.message : "未知错误"}
              </p>
            )}
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={data?.autoHandover ?? false}
            aria-label={data?.autoHandover ? "关闭全自动" : "打开全自动"}
            className="relative h-11 w-16 shrink-0 rounded-full transition-colors disabled:opacity-50"
            style={{
              background: data?.autoHandover ? "var(--accent)" : "var(--surface-alt)",
              border: "1px solid var(--border)",
            }}
            disabled={setAuto.isPending || data === undefined}
            onClick={() => setAuto.mutate(!(data?.autoHandover ?? false))}
          >
            <span
              aria-hidden
              className="absolute top-[9px] rounded-full"
              style={{
                left: data?.autoHandover ? "calc(100% - 2rem)" : "0.375rem",
                width: "1.625rem",
                height: "1.625rem",
                background: data?.autoHandover ? "var(--on-accent)" : "var(--dim)",
                transition: "left 160ms ease",
              }}
            />
          </button>
        </section>

        {/* High-confidence auto-repair switch (default on) */}
        <section
          aria-label="高置信自动修复开关"
          className="ios-card mt-3 flex items-center justify-between gap-3 rounded-[24px] px-4 py-4"
        >
          <div className="min-w-0">
            <p className="text-base font-bold">
              高置信自动修复{data?.autoRepairHigh ? " · 已开" : " · 已关"}
            </p>
            <p className="mt-0.5 text-xs text-[var(--dim)]">
              {data?.autoRepairHigh
                ? "只自动修白名单内的高置信问题并留痕，可撤销；中置信等你勾选，低置信只标注。"
                : "上传后不自动修复，问题留在修复计划里等你确认。"}
            </p>
            <details className="mt-1.5">
              <summary aria-label="查看高置信自动修复规则" className="cursor-pointer text-xs font-semibold text-[var(--dim)]">
                修复规则
              </summary>
              <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
                涉及速度时只改异常段，并从后续速度补偿；总距离、总时长和全程均速不变，补偿不了就降级等你确认。真滑行等中置信可选插值默认不勾，低置信会写清为什么不修，真滑行点不计入坡度门。
              </p>
            </details>
            {setAutoRepair.isError && (
              <p role="alert" className="mt-1 text-xs" style={{ color: "var(--bad)" }}>
                开关切换失败：{setAutoRepair.error instanceof Error ? setAutoRepair.error.message : "未知错误"}
              </p>
            )}
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={data?.autoRepairHigh ?? true}
            aria-label={data?.autoRepairHigh ? "关闭高置信自动修复" : "打开高置信自动修复"}
            className="relative h-11 w-16 shrink-0 rounded-full transition-colors disabled:opacity-50"
            style={{
              background: data?.autoRepairHigh ? "var(--accent)" : "var(--surface-alt)",
              border: "1px solid var(--border)",
            }}
            disabled={setAutoRepair.isPending || data === undefined}
            onClick={() => setAutoRepair.mutate(!(data?.autoRepairHigh ?? true))}
          >
            <span
              aria-hidden
              className="absolute top-[9px] rounded-full"
              style={{
                left: data?.autoRepairHigh ? "calc(100% - 2rem)" : "0.375rem",
                width: "1.625rem",
                height: "1.625rem",
                background: data?.autoRepairHigh ? "var(--on-accent)" : "var(--dim)",
                transition: "left 160ms ease",
              }}
            />
          </button>
        </section>
                </>
              )}
              <h2 className="section-label mt-6">通知</h2>
        <section aria-label="测试通知" className="ios-card mt-3 rounded-[24px] px-4 py-4">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-base font-bold">结果通知</p>
              <p className="mt-0.5 text-xs text-[var(--dim)]">
                成功或最终失败时通知微信和骑行空间旁聊；主聊天不通知。
              </p>
            </div>
            <button
              type="button"
              aria-label="试发通知，微信和骑行空间旁聊各一条测试"
              className="min-h-11 shrink-0 rounded-full px-4 py-2 text-sm font-semibold disabled:opacity-50"
              style={{ background: "var(--surface-alt)", color: "var(--text)", border: "1px solid var(--border)" }}
              disabled={testNotify.isPending}
              onClick={() => testNotify.mutate()}
            >
              {testNotify.isPending ? "派发中…" : "试发通知"}
            </button>
          </div>
          {testNotifyMessage && (
            <p role="status" className="mt-2 text-xs text-[var(--dim)]">
              {testNotifyMessage}
            </p>
          )}
          {data?.lastTestNotifyResult && (
            <div className="mt-2 text-xs text-[var(--dim)]">
              <p role="status">
                上次测试
                {data.lastTestNotifyAt
                  ? `（${new Date(data.lastTestNotifyAt).toLocaleString("zh-CN", { hour12: false })}）`
                  : ""}
                ：{summarizeNotifyResult(data.lastTestNotifyResult)}
              </p>
              {summarizeNotifyResult(data.lastTestNotifyResult) !==
                data.lastTestNotifyResult.trim() && (
                <details className="mt-1">
                  <summary
                    aria-label="查看上次测试结果详情"
                    className="cursor-pointer font-semibold underline"
                  >
                    查看详情
                  </summary>
                  <p className="mt-1 break-words">{data.lastTestNotifyResult}</p>
                </details>
              )}
            </div>
          )}
        </section>
              <h2 className="section-label mt-6">规则</h2>
              <section aria-label="处理规则" className="ios-card mt-3 rounded-[24px] px-4 py-2">
                <details>
                  <summary aria-label="查看自动处理规则" className="flex cursor-pointer items-center justify-between text-base font-bold">
                    <span>自动处理规则</span>
                    <span aria-hidden className="text-[var(--dim)]">›</span>
                  </summary>
                  <p className="border-t py-3 text-sm leading-relaxed text-[var(--dim)]" style={{ borderColor: "var(--border)" }}>
                    保留文件中的码表、传感器和来源标记，逐米查坡度、速度、功率和心率，佳明官方 SDK 交叉校验，GPS 轨迹逐点比对不改动，缺天气自动补。交付后按轨迹终点时区换算北京时间，活动结束加 5 分钟缓冲到点自动传 iGPSport；结果通知微信和骑行空间旁聊，主聊天不通知。
                  </p>
                </details>
              </section>
            </section>
          </>
        )}

          </>
        )}
      </main>
      <nav aria-label="分页" className="glass tab-bar fixed inset-x-0 bottom-0 z-40">
        <div className="mx-auto grid w-full max-w-3xl grid-cols-4 px-2 pt-1.5 pb-safe">
          {(
            [
              ["process", "处理"],
              ["records", "记录"],
              ["trends", "趋势"],
              ["settings", "设置"],
            ] as [Page, string][]
          ).map(([key, label]) => {
            const active = detailId === null && page === key;
            const badge = key === "process" ? (counts?.pendingConfirm ?? 0) : 0;
            return (
              <button
                key={key}
                type="button"
                aria-label={badge > 0 ? `${label}，${badge} 条待我确认` : label}
                aria-pressed={active}
                className="relative flex min-h-[54px] min-w-0 flex-col items-center justify-center gap-0.5 rounded-2xl"
                style={{ color: active ? "var(--accent)" : "var(--dim)" }}
                onClick={() => goPage(key)}
              >
                <TabIcon page={key} />
                <span className={`text-[11px] leading-none ${active ? "font-bold" : "font-medium"}`}>{label}</span>
                {badge > 0 && (
                  <span
                    aria-hidden
                    className="absolute right-[calc(50%-22px)] top-1 flex min-h-5 min-w-5 items-center justify-center rounded-full px-1 text-[11px] font-bold"
                    style={{ background: "var(--bad)", color: "var(--surface)" }}
                  >
                    {badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}

// Data-quality trend across records (chronological by activity
// start): verdict distribution, problem metres, uphill zero-power
// share. Read-only aggregation of stored check reports.
function QualityTrend({ records }: { records: ListItem[] }) {
  const [open, setOpen] = useState(true);
  const rows = records
    .filter((r) => r.status !== "cancelled")
    .sort((a,b) => activityOrder(a.summary.startTimeUtc,b.summary.startTimeUtc) || a.id-b.id)
    .map((r) => {
      const total = r.view.trend.totalMeters ?? null;
      const uphillZero = r.view.trend.uphillZeroPowerMeters ?? null;
      const display = r.view.display;
      return {
        id: r.id,
        startTime: r.summary.startTimeUtc,
        ...r.view.trend,
        date: (r.summary.startTimeBeijing ?? "").slice(0, 10) || `#${r.id}`,
        distanceKm: r.summary.distanceKm,
        verdict: r.verdict,
        display,
        over5Meters: r.view.trend.over5Meters ?? null,
        uphillZeroMeters: uphillZero,
        uphillZeroPct:
          total !== null && total > 0 && uphillZero !== null
            ? (uphillZero / total) * 100
            : null,
      };
    });
  if (rows.length === 0) return null;
  const countCategory = (category: string) =>
    rows.filter((r) => r.display.category === category).length;
  const repaired = countCategory("repaired-clean");
  const repairedWarn = countCategory("repaired-warn");
  const repairedFail = countCategory("repaired-fail");
  const pass = countCategory("pass");
  const warn = countCategory("warn");
  const fail = countCategory("fail");
  const problemVals = rows
    .map((r) => r.problemMeters)
    .filter((v): v is number => v !== null);
  const avgProblem =
    problemVals.length > 0
      ? problemVals.reduce((a, b) => a + b, 0) / problemVals.length
      : null;
  const uphillVals = rows
    .map((r) => r.uphillZeroPct)
    .filter((v): v is number => v !== null);
  const avgUphill =
    uphillVals.length > 0
      ? uphillVals.reduce((a, b) => a + b, 0) / uphillVals.length
      : null;
  const ratios = rows.flatMap(r => r.pct === null ? [] : [r.pct]);
  const meanRatio = ratios.length ? ratios.reduce((a,b) => a+b,0)/ratios.length : null;
  const dated = rows.filter(r => r.startTime && r.problemMeters != null)
    .map(r => r.problemMeters!);
  const half = Math.floor(dated.length / 2);
  const meanMeters = (values: number[]) =>
    (values.reduce((sum,n) => sum+n,0) / values.length).toFixed(0);
  const trendText = `最近加载的 ${records.length} 条中，非取消 ${rows.length} 条，按活动时间排列，时间未知置后。问题占比按每条问题米数 ÷ 逐米统计总米数计算，${ratios.length} 条有效，缺失不计入平均。超长活动最多统计 500 公里。`;
  const maxProblem = Math.max(1, ...problemVals);
  const maxUphill = Math.max(0.01, ...uphillVals);
  const categories = [
    { label: "已修复", value: repaired, color: "var(--ok)" },
    { label: "检查通过", value: pass, color: "var(--accent)" },
    { label: "已修复·仍有标注", value: repairedWarn, color: "var(--warn)" },
    { label: "警告", value: warn, color: "#d97706" },
    { label: "已修复·仍不通过", value: repairedFail, color: "#e11d48" },
    { label: "不通过", value: fail, color: "var(--bad)" },
  ];
  const chartW = 640;
  const chartH = 220;
  const padX = 34;
  const padTop = 18;
  const padBottom = 34;
  const slot = (chartW - padX * 2) / Math.max(1, rows.length);
  const xFor = (index: number) => padX + slot * index + slot / 2;
  const yForProblem = (value: number) =>
    padTop + (1 - value / maxProblem) * (chartH - padTop - padBottom);
  const yForUphill = (value: number) =>
    padTop + (1 - value / maxUphill) * (chartH - padTop - padBottom);
  const uphillPoints = rows
    .map((r, i) => (r.uphillZeroPct === null ? null : { x: xFor(i), y: yForUphill(r.uphillZeroPct), r }))
    .filter((v): v is NonNullable<typeof v> => v !== null);
  return (
    <section
      aria-label="数据质量趋势"
      className="ios-card rounded-[24px] px-4 py-4"
    >
      <button
        type="button"
        aria-label={open ? "收起数据质量趋势" : "展开数据质量趋势"}
        aria-expanded={open}
        className="flex w-full items-center justify-between text-left"
        onClick={() => setOpen(!open)}
      >
        <span className="text-lg font-bold">数据质量趋势</span>
        <span aria-hidden className="text-xs font-semibold text-[var(--dim)]">
          {rows.length} 条 · {open ? "收起" : "展开"}
        </span>
      </button>
      {open && (
        <>
          <dl className="mt-3 grid grid-cols-3 gap-2">
            <div className="min-w-0 rounded-lg px-3 py-2.5" style={{ background: "var(--surface-alt)" }}>
              <dd className="truncate text-xl font-bold tabular-nums">{avgProblem === null ? "—" : avgProblem.toFixed(0)}</dd>
              <dt className="text-xs text-[var(--dim)]">平均问题米</dt>
            </div>
            <div className="min-w-0 rounded-lg px-3 py-2.5" style={{ background: "var(--surface-alt)" }}>
              <dd className="truncate text-xl font-bold tabular-nums">{avgUphill === null ? "—" : `${avgUphill.toFixed(2)}%`}</dd>
              <dt className="text-xs text-[var(--dim)]">上坡零功率占统计里程</dt>
            </div>
            <div className="min-w-0 rounded-lg px-3 py-2.5" style={{ background: "var(--surface-alt)" }}>
              <dd className="truncate text-xl font-bold tabular-nums">{meanRatio === null ? "—" : meanRatio.toFixed(2)+"%"}</dd>
              <dt className="text-xs text-[var(--dim)]">平均问题占比</dt>
            </div>
          </dl>

          <div className="mt-4">
            <p className="text-xs font-semibold text-[var(--dim)]">判定分布 · 通过 / 已修复 {repaired + pass} 条</p>
            <div
              className="mt-1.5 flex h-3 overflow-hidden rounded-full"
              role="img"
              aria-label={categories.map((c) => `${c.label} ${c.value} 条`).join("，")}
              style={{ background: "var(--surface-alt)" }}
            >
              {categories.filter((c) => c.value > 0).map((c) => (
                <span key={c.label} style={{ width: `${(c.value / rows.length) * 100}%`, background: c.color }} />
              ))}
            </div>
            <ul className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-[var(--dim)]">
              {categories.filter((c) => c.value > 0).map((c) => (
                <li key={c.label} className="inline-flex items-center gap-1.5">
                  <span aria-hidden className="h-2 w-2 rounded-full" style={{ background: c.color }} />
                  {c.label} {c.value}
                </li>
              ))}
            </ul>
          </div>

          <div className="mt-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <p className="text-xs font-semibold text-[var(--dim)]">问题米数与上坡零功率</p>
              <p className="text-[11px] text-[var(--dim)]">柱 = 问题米 · 线 = 上坡零功率占比</p>
            </div>
            <svg
              viewBox={`0 0 ${chartW} ${chartH}`}
              className="mt-1 w-full"
              role="img"
              aria-label={`数据质量趋势图，共 ${rows.length} 条，问题米数最高 ${problemVals.length ? Math.max(...problemVals) : "未知"} 米，上坡零功率占比最高 ${uphillVals.length ? Math.max(...uphillVals).toFixed(2)+"%" : "未知"}`}
            >
              {[0, 0.5, 1].map((f) => {
                const y = padTop + f * (chartH - padTop - padBottom);
                return <line key={f} x1={padX} x2={chartW - padX} y1={y} y2={y} stroke="var(--border)" strokeWidth={1} />;
              })}
              {rows.map((r, i) => {
                const value = r.problemMeters;
                if (value === null) return <text key={r.id} x={xFor(i)} y={chartH-padBottom} textAnchor="middle" fill="var(--dim)">–</text>;
                if (value === 0) return <circle key={r.id} cx={xFor(i)} cy={chartH-padBottom} r={2} fill="var(--ok)"><title>{r.date} · 0 米</title></circle>;
                const y = yForProblem(value);
                return (
                  <rect
                    key={r.id}
                    x={xFor(i) - Math.min(18, slot * 0.32)}
                    y={y}
                    width={Math.min(36, slot * 0.64)}
                    height={Math.max(3, chartH - padBottom - y)}
                    rx={4}
                    fill={r.display.kind === "ok" ? "var(--ok)" : r.display.kind === "warn" ? "var(--warn)" : "var(--bad)"}
                    opacity={0.82}
                  >
                    <title>{`${r.date} · ${r.distanceKm ?? "—"} km · ${r.display.label} · 问题 ${r.problemMeters ?? "—"} 米`}</title>
                  </rect>
                );
              })}
              {uphillPoints.length > 1 && (
                <path
                  d={rows.map((r,i) => r.uphillZeroPct == null ? "" :
                    `${rows[i-1]?.uphillZeroPct == null ? "M" : "L"}${xFor(i)},${yForUphill(r.uphillZeroPct)}`).join(" ")}
                  fill="none"
                  stroke="var(--text)"
                  strokeWidth={2.5}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
              )}
              {uphillPoints.map((pt) => (
                <circle key={pt.r.id} cx={pt.x} cy={pt.y} r={4} fill="var(--surface)" stroke="var(--text)" strokeWidth={2}>
                  <title>{`${pt.r.date} · 上坡零功率 ${pt.r.uphillZeroPct?.toFixed(2)}%`}</title>
                </circle>
              ))}
              <text x={padX} y={chartH - 8} fontSize={11} fill="var(--dim)">{rows[0]?.date}</text>
              <text x={chartW - padX} y={chartH - 8} textAnchor="end" fontSize={11} fill="var(--dim)">{rows[rows.length - 1]?.date}</text>
            </svg>
            <p className="text-xs text-[var(--dim)]">{trendText}</p>
            {half > 0 && <p className="text-xs text-[var(--dim)]">
              有活动时间的有效记录，前后两组平均问题米数 {meanMeters(dated.slice(0,half))} → {meanMeters(dated.slice(half))} 米。
            </p>}
          </div>

          <details className="mt-3">
            <summary aria-label="展开最近记录的数据质量指标" className="cursor-pointer text-xs font-semibold text-[var(--dim)]">
              各次活动指标
            </summary>
            <ul className="mt-2 space-y-1.5 text-xs text-[var(--dim)]">
              {rows.map((r) => (
                <li key={r.id} className="flex flex-wrap gap-x-2">
                  <span className="font-semibold text-[var(--text)]">{r.date}</span>
                  <span>{r.distanceKm ?? "—"} km</span>
                  <span>{r.display.label}</span>
                  <span>问题 {r.problemMeters ?? "—"} 米 · {r.pct === null ? "占比未知" : r.pct.toFixed(2)+"%"}</span>
                  <span>坡度差&gt;5 {r.over5Meters ?? "—"} 米</span>
                  <span>
                    上坡零功率 {r.uphillZeroMeters ?? "—"} 米
                    {r.uphillZeroPct !== null ? `（${r.uphillZeroPct.toFixed(2)}%）` : ""}
                  </span>
                </li>
              ))}
            </ul>
          </details>
        </>
      )}
    </section>
  );
}

function NoticeChannel({label,sent,failed,unknown}: {
  label:string; sent:number; failed:number; unknown:number;
}) {
  const state = {
    icon: failed ? "⚠" : sent ? "✓" : "○",
    text: `成功回写 ${sent} · 失败 ${failed} · 未知/无回写 ${unknown}`,
    kind: failed ? "warn" as const : sent ? "ok" as const : "dim" as const,
  };
  return (
    <div
      className="min-w-0 rounded-2xl px-3.5 py-3.5"
      style={{ background: "var(--surface-alt)" }}
      aria-label={`${label}通知：${state.text}`}
    >
      <p className="flex items-center gap-2 text-sm font-bold">
        <span aria-hidden style={{ color: badgeStyle(state.kind).color }}>
          {state.icon}
        </span>
        <span className="truncate">{label}</span>
      </p>
      <p className="mt-0.5 text-xs text-[var(--dim)]">{state.text}</p>
    </div>
  );
}

function CountCell({
  label,
  value,
  alert,
  color,
  onClick,
}: {
  label: string;
  value: number | undefined;
  alert?: boolean;
  color?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={`${label} ${value ?? 0} 条`}
      className="ios-card min-w-0 rounded-[20px] px-3 py-3.5 text-left sm:px-4"
      style={{
        background: alert ? "var(--warn-bg)" : "var(--surface)",
        border: `1px solid ${alert ? "var(--warn)" : "transparent"}`,
      }}
      onClick={onClick}
    >
      <span className="block truncate text-xs font-bold" style={{ color: color ?? "var(--dim)" }}>{label}</span>
      <span
        className="mt-0.5 block text-[30px] font-bold leading-tight tracking-tight tabular-nums"
        style={{ color: alert ? "var(--warn)" : "var(--text)" }}
      >
        {value ?? "—"}
        <span className="ml-1 text-xs font-medium text-[var(--dim)]">条</span>
      </span>
    </button>
  );
}

// Always-visible repair status (user rule 2026-12-12): a warn/fail
// record must never leave the user guessing whether anything was
// repaired in the space. Three separate lines — 修正版 (device/weather
// correction, what 下载修正版 downloads), 数据修复 (repairLog, what
// was actually applied), and 还没修 (the current plan: tickable items
// vs annotate-only items) — plus the 修复问题 button that opens the
// plan. Warn/fail records always get the button, even when the plan
// has only low-confidence annotate items or is empty.
function RepairStatusSummary({
  record,
  showRepair,
  onToggleRepair,
  onUndo,
  undoPending,
}: {
  record: RecordItem;
  showRepair: boolean;
  onToggleRepair: () => void;
  onUndo: () => void;
  undoPending: boolean;
}) {
  const report = record.report;
  const verdict = currentVerdict(record);
  const repairHistoryCount = record.repairLog.filter(
    (entry) => entry.applied.length > 0,
  ).length;
  const versionScope = record.hasPrevious
    ? `当前修复版 v${record.version} · 可撤销至 v${Math.max(1, record.version - 1)} · 原始 FIT 已保留 · 历史修复共 ${repairHistoryCount} 次（只保留上一版可撤销）`
    : `当前修正版 v${record.version} · 没有可撤销的上一修复版 · 原始 FIT 已保留${repairHistoryCount > 0 ? ` · 历史修复共 ${repairHistoryCount} 次` : ""}`;
  const plan = report.repairPlan;
  const fixable = plan.filter((i) => i.fixable);
  const annotateOnly = plan.filter((i) => !i.fixable);
  const applied = activeAppliedRepairs(record.repairLog);
  const display = repairDisplayState(record);
  const mediumApplied = applied.filter(isMediumRepair);
  const lastLog = record.repairLog[record.repairLog.length - 1];
  const canRepair =
    record.status !== "uploaded" &&
    record.status !== "uploading" &&
    record.status !== "cancelled";
  const showButton = canRepair && (verdict !== "pass" || plan.length > 0);
  const weather = report.weather;
  const weatherShort = !weather
    ? "天气未记录"
    : weather.status === "added"
      ? `天气已补 ${weather.count} 条${weather.isForecast ? "（预报）" : ""}`
      : weather.status === "existing"
        ? `自带天气 ${weather.count} 条`
        : "天气未添加";
  const weatherText = !weather
    ? "天气状态未记录（打开轨迹详情或重新检查可确认）"
    : weather.status === "added"
      ? `天气已在空间补 ${weather.count} 条${weather.isForecast ? "（预报）" : ""}${weather.source ? `，来源 ${weather.source}` : ""}`
      : weather.status === "existing"
        ? `文件自带天气 ${weather.count} 条，未覆盖`
        : `天气未添加${weather.reason ? `：${weather.reason}` : ""}`;
  const correctedText =
    report.simChanges.length > 0
      ? `历史版本曾改动 ${report.simChanges.length} 处：${report.simChanges
          .map((c) => `${c.where}「${c.before.trim()}」→「${c.after}」`)
          .join("；")}。`
      : "设备信息与来源标记按文件记录展示。";
  const rows = [
    {
      label: "修正版",
      value: `${record.summary.deviceNameAfter || "未记录设备名"} · ${weatherShort}`,
      detail: `${correctedText}${weatherText}。当前文件${record.version > 1 ? `为修复版 v${record.version}` : "为检查后的修正版"}；下载本身不代表做过数据修复。`,
    },
    {
      label: "数据修复",
      value:
        applied.length > 0
          ? `已修 ${applied.length} 项 · ${applied.reduce((sum, a) => sum + a.count, 0)} 处`
          : "还没做过数据修复",
      detail:
        applied.length > 0
          ? `已在空间修复 ${applied.map((a) => `${a.title} ${a.count} 处`).join("；")}${record.hasPrevious ? "，修复前版本保留可撤销" : ""}。${lastLog ? `最近一次：${lastLog.summary}` : ""}`
          : record.repairLog.length > 0 && lastLog
            ? `还没有已应用的数据修复。最近记录：${lastLog.summary}`
            : "没有已应用的修复记录，文件保持检查和修正后的原样。",
    },
    {
      label: "还没修",
      value:
        plan.length === 0
          ? verdict === "pass"
            ? "没有待修复项"
            : "没有可安全修复的项目"
          : `可勾选 ${fixable.length} 项 · 仅标注 ${annotateOnly.length} 项`,
      detail:
        plan.length === 0
          ? verdict === "pass"
            ? "当前检查没有待修复项。"
            : `当前修复计划没有可勾选或只标注的项，但检查仍是${VERDICT_LABEL[verdict]}；点「修复问题」看原因，确认没问题再交付。`
          : [
              fixable.length > 0
                ? `可勾选：${fixable.map((i) => `${i.title} ${i.count} 处（${i.confidence === "high" ? "高置信" : "中置信，默认不勾"}）`).join("；")}。`
                : "没有可勾选的修复项。",
              annotateOnly.length > 0
                ? `仅标注：${annotateOnly.map((i) => `${i.title} ${i.count} 处`).join("；")}。每项为什么不修，点「修复问题」查看。`
                : "",
            ].join(""),
    },
  ];
  return (
    <div
      className="mt-3 rounded-[var(--radius)] px-4 py-4"
      style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
      aria-label={`修复状态：${record.originalFilename}`}
    >
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-base font-bold">修复状态</h3>
        <Badge kind={display.kind}>{display.label}</Badge>
      </div>
      <dl className="mt-3 divide-y" style={{ borderColor: "var(--border)" }}>
        {rows.map((row) => (
          <div key={row.label} className="py-2.5 first:pt-0 last:pb-0" style={{ borderColor: "var(--border)" }}>
            <div className="flex items-baseline justify-between gap-3">
              <dt className="shrink-0 text-sm font-semibold text-[var(--dim)]">{row.label}</dt>
              <dd className="min-w-0 text-right text-sm font-bold">{row.value}</dd>
            </div>
            <details className="mt-0.5">
              <summary aria-label={`查看${row.label}详情`} className="cursor-pointer text-xs font-semibold text-[var(--dim)]">
                查看详情
              </summary>
              <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">{row.detail}</p>
            </details>
          </div>
        ))}
      </dl>
      <p className="mt-3 rounded-lg px-3 py-2.5 text-sm font-semibold" style={{ background: "var(--surface-alt)" }}>
        {versionScope}
      </p>
      {mediumApplied.length > 0 && (
        <div
          role="alert"
          className="mt-3 rounded-lg px-3 py-3 text-sm"
          style={{ background: "var(--warn-bg)", border: "1px solid var(--warn)" }}
        >
          <p className="font-bold" style={{ color: "var(--warn)" }}>
            ⚠ {display.autoMisuseEntries.length > 0 ? "自动修复误用" : "当前文件含中置信修复"}
          </p>
          <p className="mt-1">{mediumApplied.map((a) => `${a.title} ${a.count} 处`).join("；")}。</p>
          <details className="mt-1">
            <summary aria-label="查看中置信修复说明" className="cursor-pointer text-xs font-semibold">
              为什么提醒
            </summary>
            <p className="mt-1 text-[var(--dim)]">
              {display.autoMisuseEntries.length > 0 ? "这是升级前自动修复误用的，不是你勾选的。" : ""}
              高置信自动修复现在只许白名单内、高置信且默认勾选的项目，中置信可选修复一律等你勾选；这里不会静默改文件或队列。
              {record.hasPrevious ? "修复前版本还保留着。" : "当前没有可撤销的上一版。"}
            </p>
          </details>
          {record.hasPrevious && canRepair && (
            <button
              type="button"
              aria-label={`撤销最近一次修复：${record.originalFilename}`}
              className="mt-2 w-full rounded-full py-2.5 text-sm font-bold disabled:opacity-50"
              style={{ background: "var(--surface)", color: "var(--text)", border: "1px solid var(--warn)" }}
              disabled={undoPending}
              onClick={onUndo}
            >
              {undoPending ? "撤销中…" : "一键撤销最近一次修复"}
            </button>
          )}
        </div>
      )}
      {showButton && (
        <button
          type="button"
          aria-label={verdict !== "pass" ? `修复问题，查看修复计划：${record.originalFilename}` : `查看修复计划：${record.originalFilename}`}
          aria-expanded={showRepair}
          className="mt-3 w-full rounded-full py-3 text-sm font-bold"
          style={{ background: "var(--accent)", color: "var(--on-accent)" }}
          onClick={onToggleRepair}
        >
          {showRepair ? "收起修复计划" : verdict !== "pass" ? (fixable.length > 0 ? "修复问题" : "查看为什么不修") : "查看修复计划"}
        </button>
      )}
      {!canRepair && record.status === "uploaded" && plan.length > 0 && (
        <p className="mt-2 text-xs text-[var(--dim)]">已导入 iGPSport，本地文件不能再改；以上是导入时留下的计划。</p>
      )}
      {!canRepair && verdict !== "pass" && record.status === "uploading" && (
        <p className="mt-2 text-xs text-[var(--dim)]">已派发 · 导入中，结果回写前不能修复。</p>
      )}
      {!canRepair && verdict !== "pass" && record.status === "cancelled" && (
        <p className="mt-2 text-xs text-[var(--dim)]">已取消，恢复后才能修复；状态和计划都保留着。</p>
      )}
    </div>
  );
}

function ElevationThumbnailImpl({ record }: { record: ListItem }) {
  const { elevation: deltas, problems } = record.view;
  if (deltas.length === 0) {
    return (
      <div
        className="flex h-24 items-center justify-center rounded-2xl text-xs font-semibold text-[var(--dim)]"
        style={{ background: "var(--surface-alt)" }}
        aria-label="无海拔缩略图"
      >
        无海拔数据
      </div>
    );
  }
  let elevation = 0;
  const values = [0, ...deltas.map((delta) => {
    elevation += delta;
    return elevation;
  })];
  const min = Math.min(...values);
  const max = Math.max(...values);
  const range = Math.max(1, max - min);
  const W = 320;
  const H = 80;
  const xFor = (i: number) => 8 + (i / Math.max(1, values.length - 1)) * (W - 16);
  const yFor = (v: number) => 10 + (1 - (v - min) / range) * (H - 24);
  const line = values.map((v, i) => `${i === 0 ? "M" : "L"}${xFor(i).toFixed(1)},${yFor(v).toFixed(1)}`).join(" ");
  const area = `${line} L${xFor(values.length - 1).toFixed(1)},${H - 6} L${xFor(0).toFixed(1)},${H - 6} Z`;
  const maxProblems = Math.max(1, ...problems);
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className="h-24 w-full rounded-2xl"
      style={{ background: "var(--surface-alt)" }}
      role="img"
      aria-label={`海拔缩略图，共 ${deltas.length} 公里，爬升 ${record.summary.ascentM ?? "—"} 米`}
      preserveAspectRatio="none"
    >
      <path d={area} fill="var(--accent)" opacity={0.16} />
      <path d={line} fill="none" stroke="var(--accent)" strokeWidth={2.5} strokeLinejoin="round" strokeLinecap="round" />
      {problems.map((problem, i) =>
        problem > 0 ? (
          <line
            key={i}
            x1={xFor(i + 0.5)}
            x2={xFor(i + 0.5)}
            y1={H - 6 - Math.max(4, (problem / maxProblems) * 14)}
            y2={H - 6}
            stroke="var(--warn)"
            strokeWidth={2}
          />
        ) : null,
      )}
    </svg>
  );
}

const ElevationThumbnail = memo(ElevationThumbnailImpl);

function RecordCard({
  record,
  now,
  variant = "card",
  initialRepairOpen = false,
  repairOpenSignal = 0,
  handoverPending,
  onHandover,
  onRechecked,
  onChanged,
  onRecordUpdated,
  onOpenDetail,
  onOpenRepair,
  onDeleted,
}: {
  record: RecordItem | ListItem;
  now: number;
  variant?: "card" | "detail";
  initialRepairOpen?: boolean;
  repairOpenSignal?: number;
  handoverPending: boolean;
  onHandover: () => Promise<HandoverResult>;
  onRechecked?: (id: number | null) => void;
  onChanged: () => void;
  onRecordUpdated: (record: RecordItem, refreshDerived?: boolean) => void;
  onOpenDetail: () => void;
  onOpenRepair: () => void;
  onDeleted?: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmHold, setConfirmHold] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [showMore, setShowMore] = useState(false);
  const [showRepair, setShowRepair] = useState(initialRepairOpen);
  const detailRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (variant !== "detail" || !initialRepairOpen) return;
    const timer = window.setTimeout(
      () => detailRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }),
      80,
    );
    return () => window.clearTimeout(timer);
  }, [initialRepairOpen, variant]);
  const [selectedRepairIds, setSelectedRepairIds] = useState<string[] | null>(null);
  const repairPlanRef = useRef<HTMLDivElement>(null);
  // Issue shortcut above the track curve (user rule 2026-12-12): a
  // signal change opens this same repair plan — identical ticking,
  // repair, undo and handover logic — and scrolls to it. The ref is
  // seeded with the mount value, so opening another record with a
  // stale signal never auto-opens or auto-scrolls. An already-open
  // plan keeps the user's current ticks.
  const seenRepairSignal = useRef(repairOpenSignal);
  useEffect(() => {
    if (variant !== "detail" || repairOpenSignal === seenRepairSignal.current)
      return;
    seenRepairSignal.current = repairOpenSignal;
    if (!showRepair) setSelectedRepairIds(null);
    setShowRepair(true);
    const timer = window.setTimeout(() => {
      (repairPlanRef.current ?? detailRef.current)?.scrollIntoView({
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
          ? "auto"
          : "smooth",
        block: "start",
      });
    }, 80);
    return () => window.clearTimeout(timer);
    // showRepair is read as of the signal change on purpose.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repairOpenSignal, variant]);
  const [repairResult, setRepairResult] = useState<RepairResult | null>(null);
  const [actionError, setActionError] = useState("");
  const [uploadMessage, setUploadMessage] = useState("");
  const s = record.summary;
  const card = useMemo(() => "view" in record ? record : listRecord(record), [record]);

  const startUpload = useMutation({
    mutationFn: onHandover,
    onSuccess: (data) => {
      setActionError("");
      setUploadMessage(data.message);
      onRecordUpdated(data.record);
      onChanged();
    },
    onError: (e) => setActionError(e instanceof Error ? e.message : "交给小小v失败"),
  });
  const remove = useMutation({
    mutationFn: () => api.deleteRecord({ id: record.id }),
    onSuccess: () => {
      onChanged();
      onDeleted?.();
    },
    onError: (e) => setActionError(e instanceof Error ? e.message : "删除失败"),
  });
  const restore = useMutation({
    mutationFn: () => api.restoreRecord({ id: record.id }),
    onSuccess: (data) => {
      setActionError("");
      onRecordUpdated(data.record);
      onChanged();
    },
    onError: (e) => setActionError(e instanceof Error ? e.message : "恢复失败"),
  });
  const download = useMutation({
    mutationFn: async () => {
      const file = await api.getCorrectedFile({ id: record.id, downloadOnly:true });
      const binary = atob(file.dataBase64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      const url = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = file.filename;
      a.click();
      URL.revokeObjectURL(url);
    },
    onError: (e) => setActionError(e instanceof Error ? e.message : "下载失败"),
  });

  const hold = useMutation({
    mutationFn: () => api.holdUpload({ id: record.id }),
    onSuccess: (data) => {
      setActionError("");
      setConfirmHold(false);
      setShowMore(false);
      setUploadMessage("已暂缓，不会定时或上传；改主意时再交给小小v。");
      onRecordUpdated(data.record);
      onChanged();
    },
    onError: (e) => setActionError(e instanceof Error ? e.message : "暂缓失败"),
  });
  const cancel = useMutation({
    mutationFn: () => api.cancelRecord({ id: record.id }),
    onSuccess: (data) => {
      setActionError("");
      setConfirmCancel(false);
      setShowMore(false);
      setUploadMessage("已取消，文件和报告仍保留，可以恢复。");
      onRecordUpdated(data.record);
      onChanged();
    },
    onError: (e) => setActionError(e instanceof Error ? e.message : "取消失败"),
  });
  const downloadOriginal = useMutation({
    mutationFn: async () => {
      const file = await api.getOriginalFile({ id: record.id });
      const binary = atob(file.dataBase64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      const url = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = file.filename;
      a.click();
      URL.revokeObjectURL(url);
    },
    onError: (e) => setActionError(e instanceof Error ? e.message : "下载原文件失败"),
  });

  const [preview,setPreview] = useState<{token:string; text:string; revision:string} | null>(null);
  const confirmation = preview?.revision === record.updatedAt ? preview : null;
  useEffect(() => { setPreview(null); },[record.id,record.updatedAt,showRepair,selectedRepairIds]);
  const repair = useMutation({
    mutationFn: () =>
      api.repairRecord({
        expectedUpdatedAt: record.updatedAt,
        ...(confirmation ? {distanceConfirmation:confirmation.token} : {}),
        id: record.id,
        selectedIds:
          selectedRepairIds ??
          ("report" in record ? record.report.repairPlan : [])
            .filter((i) => i.fixable && i.defaultSelected)
            .map((i) => i.id),
      }),
    onSuccess: (data) => {
      setActionError("");
      if (!data.result) {
        if (data.distanceConfirmation) setPreview({token:data.distanceConfirmation,
          text:data.message ?? "距离与均速可能改变",revision:data.record.updatedAt});
        return;
      }
      setShowRepair(false);
      setSelectedRepairIds(null);
      setRepairResult(data.result);
      setUploadMessage(
        data.message ??
          (data.record.status === "pending_upload"
            ? "修复完成，检查通过，已回到待交付，还没有定时/上传；点「交给小小v」后按结束时间+5分钟缓冲定时/上传。"
            : data.record.status === "scheduled" && data.record.handedOverAt
              ? "修复完成；这条已交给小小v，原定时保留（结束时间变了会自动重建）。"
              : "修复完成，检查仍有警告/不通过，停在待我确认，还没有定时/上传（不会出现倒计时）；确认没问题点「交给小小v」。"),
      );
      onRechecked?.(null);
      onRecordUpdated(data.record, true);
      onChanged();
    },
    onError: (e) => {
      setPreview(null);
      setActionError(e instanceof Error ? e.message : "修复失败");
      onChanged();
    },
  });
  const undo = useMutation({
    mutationFn: () => api.undoRepair({ id: record.id }),
    onSuccess: (data) => {
      setActionError("");
      setRepairResult(null);
      setUploadMessage(
        data.message ??
          (data.record.status === "pending_upload"
            ? "已撤销修复，检查通过，停在待交付，还没有定时/上传；点「交给小小v」后按结束时间+5分钟缓冲定时/上传。"
            : data.record.status === "scheduled" && data.record.handedOverAt
              ? "已撤销修复；这条已交给小小v，原定时保留。"
              : "已撤销修复，检查仍有警告/不通过，停在待我确认，还没有定时/上传；确认没问题点「交给小小v」。"),
      );
      onRechecked?.(null);
      onRecordUpdated(data.record, true);
      onChanged();
    },
    onError: (e) => setActionError(e instanceof Error ? e.message : "撤销失败"),
  });
  const recheck = useMutation({
    mutationFn: () => api.recheckRecord({ id: record.id }),
    onSuccess: (data) => {
      setActionError("");
      setUploadMessage(
        data.message ??
          "重新检查完成：只更新检查报告，队列状态、交接标记和原定时时间都没动。",
      );
      onRechecked?.(record.id);
      onRecordUpdated(data.record, true);
      onChanged();
    },
    onError: (e) => setActionError(e instanceof Error ? e.message : "重新检查失败"),
  });

  // Same caliber as the detail conclusion (reportSummary.ts), so the
  // list tag and the detail first screen can never disagree. Queue
  // status and any original schedule remain separate stored facts.
  const reportSummary = card.view;
  const verdict = card.verdict;
  const hardFailure = reportSummary.hardFailure;
  const sdkNotDone = reportSummary.sdkUnavailable;
  const stage = reportSummary.stage;
  const slopeGateCurrent = card.slopeGate;
  const handoverBusy = handoverPending || startUpload.isPending;
  const handedScheduled = isHandedScheduled(record);
  // A scheduled-looking row without the handover stamp is NOT
  // scheduled (countdown rule): it still needs the user's decision
  // and shows the 「交给小小v」 button, never a countdown.
  const needsDecision =
    record.status === "pending_confirm" ||
    (record.status === "scheduled" && !record.handedOverAt);
  const slopeAlert = needsDecision && slopeGateCurrent && !record.held;
  const isCancelled = record.status === "cancelled";
  const { display, importantProblem } = reportSummary;
  const canHoldOrCancel =
    record.status !== "uploaded" &&
    record.status !== "uploading" &&
    record.status !== "cancelled";
  const menuItemClass =
    "flex min-h-11 w-full items-center rounded-lg px-3 text-left text-sm font-medium disabled:opacity-50";
  const moreMenu = (
    <div className="relative shrink-0">
      <button
        type="button"
        aria-label={`更多操作：${record.originalFilename}`}
        aria-expanded={showMore}
        className="rounded-full px-3.5 py-2 text-sm font-bold"
        style={{ background: "var(--surface-alt)", color: "var(--text)" }}
        onClick={() => setShowMore((v) => !v)}
      >
        更多
      </button>
      {showMore && (
        <div
          role="menu"
          aria-label={`记录操作：${record.originalFilename}`}
          className="absolute right-0 top-full z-50 mt-2 w-60 max-w-[calc(100vw-2rem)] rounded-[var(--radius)] p-1.5 shadow-xl"
          style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
        >
          {variant === "card" && (
            <button type="button" role="menuitem" aria-label={`查看详情：${record.originalFilename}`} className={menuItemClass} onClick={onOpenDetail}>
              查看详情
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            aria-label={`重新检查：${record.originalFilename}`}
            className={menuItemClass}
            disabled={recheck.isPending}
            onClick={() => {
              setShowMore(false);
              recheck.mutate();
            }}
          >
            {recheck.isPending ? "检查中…" : "重新检查"}
          </button>
          {record.hasPrevious && record.status !== "uploaded" && record.status !== "uploading" && !isCancelled && (
            <button
              type="button"
              role="menuitem"
              aria-label={`撤销修复：${record.originalFilename}`}
              className={menuItemClass}
              disabled={undo.isPending}
              onClick={() => {
                setShowMore(false);
                undo.mutate();
              }}
            >
              {undo.isPending ? "撤销中…" : "撤销修复"}
            </button>
          )}
          {record.hasCorrected && (
            <button
              type="button"
              role="menuitem"
              aria-label={`下载修正版：${record.correctedFilename}`}
              className={menuItemClass}
              disabled={download.isPending}
              onClick={() => download.mutate()}
            >
              {download.isPending ? "下载中…" : "下载修正版"}
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            aria-label={`下载原文件：${record.originalFilename}`}
            className={menuItemClass}
            disabled={downloadOriginal.isPending}
            onClick={() => downloadOriginal.mutate()}
          >
            {downloadOriginal.isPending ? "下载中…" : "下载原文件"}
          </button>
          {canHoldOrCancel && !record.held && (
            confirmHold ? (
              <div className="rounded-lg px-3 py-2" style={{ background: "var(--warn-bg)" }}>
                <p className="text-xs font-semibold">暂缓会撤销交付和原定时，确定吗？</p>
                <div className="mt-1 flex gap-2">
                  <button type="button" aria-label="确认暂缓上传" className="min-h-10 flex-1 rounded-full text-xs font-bold" style={badgeStyle("warn")} disabled={hold.isPending} onClick={() => hold.mutate()}>
                    确认暂缓
                  </button>
                  <button type="button" aria-label="返回，不暂缓" className="min-h-10 flex-1 rounded-full text-xs font-semibold" onClick={() => setConfirmHold(false)}>
                    返回
                  </button>
                </div>
              </div>
            ) : (
              <button type="button" role="menuitem" aria-label={`暂缓上传：${record.originalFilename}`} className={menuItemClass} onClick={() => setConfirmHold(true)}>
                暂缓上传
              </button>
            )
          )}
          {canHoldOrCancel && (
            confirmCancel ? (
              <div className="rounded-lg px-3 py-2" style={{ background: "var(--warn-bg)" }}>
                <p className="text-xs font-semibold">取消会撤销交付和原定时，但文件可恢复。</p>
                <div className="mt-1 flex gap-2">
                  <button type="button" aria-label="确认取消记录" className="min-h-10 flex-1 rounded-full text-xs font-bold" style={badgeStyle("warn")} disabled={cancel.isPending} onClick={() => cancel.mutate()}>
                    确认取消
                  </button>
                  <button type="button" aria-label="返回，不取消" className="min-h-10 flex-1 rounded-full text-xs font-semibold" onClick={() => setConfirmCancel(false)}>
                    返回
                  </button>
                </div>
              </div>
            ) : (
              <button type="button" role="menuitem" aria-label={`取消记录：${record.originalFilename}`} className={menuItemClass} onClick={() => setConfirmCancel(true)}>
                取消记录
              </button>
            )
          )}
          {isCancelled && (
            <button
              type="button"
              role="menuitem"
              aria-label={`恢复记录：${record.originalFilename}`}
              className={menuItemClass}
              disabled={restore.isPending}
              onClick={() => restore.mutate()}
            >
              {restore.isPending ? "恢复中…" : "恢复记录"}
            </button>
          )}
          <div className="my-1 border-t" style={{ borderColor: "var(--border)" }} />
          {confirmDelete ? (
            <div className="rounded-lg px-3 py-2" style={{ background: "var(--bad-bg)" }}>
              <p className="text-xs font-semibold" style={{ color: "var(--bad)" }}>{record.originalFilename} · {record.summary.distanceKm ?? "—"} km。{record.status === "scheduled" ? "删除将同时移除定时。" : ""}删除后原文件和报告都不能恢复。</p>
              <div className="mt-1 flex gap-2">
                <button type="button" aria-label="确认删除这条记录" className="min-h-10 flex-1 rounded-full text-xs font-bold" style={badgeStyle("bad")} disabled={remove.isPending || record.status === "uploading"} onClick={() => remove.mutate()}>
                  确认删除
                </button>
                <button type="button" aria-label="返回，不删除" className="min-h-10 flex-1 rounded-full text-xs font-semibold" onClick={() => setConfirmDelete(false)}>
                  返回
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              role="menuitem"
              disabled={record.status === "uploading"}
              aria-label={record.status === "uploading" ? "导入中不能删除" : `删除记录：${record.originalFilename}`}
              className={menuItemClass}
              style={{ color: "var(--bad)" }}
              onClick={() => setConfirmDelete(true)}
            >
              {record.status === "uploading" ? "导入中不能删除" : "删除记录"}
            </button>
          )}
        </div>
      )}
    </div>
  );

  if (variant === "card") {
    const primaryClass =
      "flex min-h-12 flex-1 items-center justify-center rounded-full px-4 text-sm font-bold disabled:opacity-50";
    const secondaryClass =
      "flex min-h-12 flex-1 items-center justify-center rounded-full px-4 text-sm font-bold disabled:opacity-50";
    const primaryStyle = { background: "var(--accent)", color: "var(--on-accent)" };
    const secondaryStyle = {
      background: "var(--surface)",
      color: "var(--text)",
      border: "1px solid var(--border)",
    };
    const repairButton = (primary: boolean) => (
      <button
        type="button"
        aria-label={`修复问题：${record.originalFilename}`}
        className={primary ? primaryClass : secondaryClass}
        style={primary ? primaryStyle : secondaryStyle}
        onClick={onOpenRepair}
      >
        {reportSummary.fixable > 0 ? "修复问题" : "查看并确认"}
      </button>
    );
    const handoverButton = (label: string, primary: boolean) => (
      <button
        type="button"
        aria-label={`${hardFailure ? "暂不能交付" : label}：${record.originalFilename}${hardFailure ? `，${hardFailure}` : ""}`}
        className={primary ? primaryClass : secondaryClass}
        style={primary ? primaryStyle : secondaryStyle}
        disabled={handoverBusy || hardFailure !== null || !record.hasCorrected}
        onClick={() => startUpload.mutate()}
      >
        {handoverBusy ? "正在交付…" : hardFailure ? "暂不能交付" : label}
      </button>
    );
    const detailButton = (label = "查看详情") => (
      <button
        type="button"
        aria-label={`${label}：${record.originalFilename}`}
        className={primaryClass}
        style={primaryStyle}
        onClick={onOpenDetail}
      >
        {label}
      </button>
    );
    const due =
      handedScheduled &&
      record.scheduledUploadAt !== null &&
      new Date(record.scheduledUploadAt).getTime() <= now;
    return (
      <article
        data-record-id={record.id}
        className="ios-card relative rounded-[24px] p-4"
        style={{
          background: "var(--surface)",
          // Records that still need the user stand out in the list
          // without reordering it: fail red, anything to repair or
          // confirm orange, clean records keep the quiet hairline.
          border: `${verdict === "fail" || reportSummary.fixable > 0 || slopeAlert ? "1.5px" : "1px"} solid ${verdict === "fail" ? "var(--bad)" : reportSummary.fixable > 0 || slopeAlert || (needsDecision && reportSummary.flagged > 0) ? "var(--warn)" : "var(--border)"}`,
          opacity: isCancelled ? 0.78 : 1,
        }}
      >
        <div className="flex items-start gap-3">
          <button
            type="button"
            aria-label={`打开记录详情：${record.originalFilename}`}
            className="min-w-0 flex-1 text-left"
            onClick={onOpenDetail}
          >
            <h2 className="break-all text-base font-bold leading-snug" title={record.originalFilename}>
              {record.originalFilename}
            </h2>
            <p className="mt-0.5 text-xs text-[var(--dim)]">
              {s.startTimeBeijing ?? "开始时间未知"}
              {record.version > 1 ? ` · v${record.version}` : ""}
            </p>
          </button>
          {moreMenu}
        </div>

        <button
          type="button"
          aria-label={`查看轨迹地图：${record.originalFilename}`}
          className="mt-3 block w-full"
          onClick={onOpenDetail}
        >
          <ElevationThumbnail record={card} />
        </button>

        <dl className="activity-stats mt-3 grid grid-cols-3 gap-2">
          <KeyStat label="距离" value={num(s.distanceKm)} unit="km" color="var(--metric-distance)" />
          <KeyStat label="时长" value={fmtDuration(s.timerSec)} unit="" color="var(--metric-time)" />
          <KeyStat label="均速" value={num(s.avgSpeedKmh)} unit="km/h" color="var(--metric-speed)" />
        </dl>
        {s.ascentM !== null && (
          <p className="mt-2 text-xs font-semibold text-[var(--dim)]">
            <span style={{ color: "var(--metric-climb)" }}>爬升</span> {s.ascentM} m
            {s.avgPower !== null ? ` · 平均功率 ${s.avgPower} W` : ""}
            {s.avgHr !== null ? ` · 平均心率 ${s.avgHr} bpm` : ""}
          </p>
        )}

        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          <Badge kind={stage === "waiting_redispatch" ? "warn" : statusKind(record.status, record.held)}>
            {reportSummary.statusLabel}
          </Badge>
          <Badge kind={display.kind}>
            {display.kind === "ok" ? "✓" : display.kind === "warn" ? "⚠" : "✕"} {display.label}
          </Badge>
          {reportSummary.fixable > 0 && (
            <Badge kind={verdict === "fail" ? "bad" : "warn"}>
              待修复 {reportSummary.fixable}
            </Badge>
          )}
          {reportSummary.confirmationCount > 0 && (
            <Badge kind="info">待确认 {reportSummary.confirmationCount}</Badge>
          )}
          {reportSummary.fixable === 0 &&
            reportSummary.confirmationCount === 0 &&
            reportSummary.unfixableCount === 0 && (
              <Badge kind="ok">无需修复</Badge>
            )}
          {reportSummary.appliedCount > 0 && (
            <Badge kind="ok">已修复 {reportSummary.appliedCount}</Badge>
          )}
          {reportSummary.unfixableCount > 0 && (
            <Badge kind="dim">无法修复 {reportSummary.unfixableCount}</Badge>
          )}
          {reportSummary.gpsPassed && <Badge kind="dim">GPS 未改动</Badge>}
        </div>

        {handedScheduled && record.scheduledUploadAt && (
          <div className="mt-3 flex flex-col gap-1 rounded-lg px-3 py-2.5 sm:flex-row sm:items-baseline sm:justify-between sm:gap-3" style={{ background: "var(--surface-alt)" }}>
            <div className="min-w-0">
              <p className="text-xs font-semibold text-[var(--dim)]">自动上传</p>
              <p className="text-xs text-[var(--dim)]">北京时间 {record.scheduleTriggerBeijing ?? ""}</p>
            </div>
            <p className="shrink-0 text-base font-bold tabular-nums">
              {formatCountdown(new Date(record.scheduledUploadAt).getTime(), now)}
            </p>
          </div>
        )}
        {handedScheduled && verdict !== "pass" && (
          <p role="alert" className="mt-3 rounded-lg px-3 py-2.5 text-sm" style={badgeStyle(verdict === "fail" ? "bad" : "warn")}>
            当前检查：{VERDICT_LABEL[verdict]}。原交付状态：已交付 · 已定时，北京时间 {record.scheduleTriggerBeijing ?? ""} 触发。当前检查结论未改变原定时；到点仍会复验 GPS 与佳明 SDK 硬门，硬校验不过不会派发。
          </p>
        )}
        {stage === "waiting_redispatch" && (
          <p role="alert" className="mt-3 rounded-lg px-3 py-2.5 text-sm font-semibold" style={badgeStyle("warn")}>
            等待重新派发：已经交付，但导入任务当前没有派发，也还没有导入 iGPSport。
            {record.uploadError ? ` ${record.uploadError}` : ""}
          </p>
        )}
        {hardFailure && !isCancelled && record.status !== "uploaded" && (
          <p role="alert" className="mt-3 rounded-lg px-3 py-2.5 text-sm font-semibold" style={{ background: "var(--bad-bg)", color: "var(--bad)", border: "1px solid var(--bad)" }}>
            暂不能交付：{hardFailure}。所有交付入口已禁用，服务端也会硬校验。
          </p>
        )}
        {sdkNotDone && !hardFailure && !isCancelled && record.status !== "uploaded" && (
          <p role="alert" className="mt-3 rounded-lg px-3 py-2.5 text-sm" style={badgeStyle("warn")}>
            佳明 SDK 第二意见未完成，不能当通过，也不能批量交付；仍可逐条人工确认。
          </p>
        )}
        {record.status === "scheduled" && !record.handedOverAt && !isCancelled && (
          <p role="alert" className="mt-3 rounded-lg px-3 py-2.5 text-sm font-semibold" style={badgeStyle("warn")}>
            还没有交付，不会定时上传。
          </p>
        )}
        {(verdict !== "pass" || reportSummary.flagged > 0) && !isCancelled && (
          <div
            className="mt-3 rounded-lg px-3 py-2.5"
            style={{
              background: verdict === "fail" ? "var(--bad-bg)" : "var(--warn-bg)",
              color: verdict === "fail" ? "var(--bad)" : "var(--warn)",
            }}
          >
            <p className="text-sm font-bold">
              {verdict === "fail" ? "✕" : "⚠"} {reportSummary.conclusion}
            </p>
            <p className="mt-0.5 line-clamp-1 text-xs">
              {importantProblem ? `最重要：${importantProblem} · ` : ""}
              已通过 {reportSummary.passed} 项，详情第一屏看全部问题
            </p>
          </div>
        )}
        {record.duplicateOfId !== null && !isCancelled && (
          <p role="alert" className="mt-3 rounded-lg px-3 py-2.5 text-sm font-semibold" style={badgeStyle("warn")}>
            ⚠ 疑似与记录 #{record.duplicateOfId} 重复，交付前请确认。
          </p>
        )}
        {record.status === "upload_failed" && (
          <p role="alert" className="mt-3 line-clamp-2 rounded-lg px-3 py-2.5 text-sm" style={badgeStyle("bad")}>
            导入失败{record.uploadError ? `：${record.uploadError}` : ""}
          </p>
        )}
        {record.scheduleError && !handedScheduled && !isCancelled && (
          <p role="alert" className="mt-3 line-clamp-2 rounded-lg px-3 py-2.5 text-sm" style={badgeStyle("warn")}>
            {record.scheduleError}
          </p>
        )}
        {uploadMessage && (
          <p role="status" className="mt-3 rounded-lg px-3 py-2.5 text-sm" style={badgeStyle(stage === "waiting_redispatch" ? "warn" : "ok")}>
            {uploadMessage}
          </p>
        )}
        {actionError && (
          <p role="alert" className="mt-3 rounded-lg px-3 py-2.5 text-sm" style={badgeStyle("bad")}>
            {actionError}
          </p>
        )}

        <div className="mt-3 flex gap-2">
          {isCancelled ? (
            <>
              <button
                type="button"
                aria-label={`恢复记录：${record.originalFilename}`}
                className={primaryClass}
                style={primaryStyle}
                disabled={restore.isPending}
                onClick={() => restore.mutate()}
              >
                {restore.isPending ? "恢复中…" : "恢复记录"}
              </button>
              <button type="button" aria-label={`查看已取消记录详情：${record.originalFilename}`} className={secondaryClass} style={secondaryStyle} onClick={onOpenDetail}>
                查看详情
              </button>
            </>
          ) : record.status === "uploaded" ? (
            record.detailUrl ? (
              <>
                <a href={record.detailUrl} target="_blank" rel="noreferrer" aria-label={`打开 iGPSport 详情：${record.originalFilename}`} className={primaryClass} style={primaryStyle}>
                  iGPSport 详情
                </a>
                <button type="button" aria-label={`查看检查详情：${record.originalFilename}`} className={secondaryClass} style={secondaryStyle} onClick={onOpenDetail}>
                  检查详情
                </button>
              </>
            ) : detailButton()
          ) : record.status === "uploading" ? (
            detailButton("查看派发进度")
          ) : record.status === "upload_failed" ? (
            <>
              {handoverButton("交给小小v（重试）", true)}
              {verdict !== "pass" && repairButton(false)}
            </>
          ) : needsDecision ? (
            <>
              {verdict !== "pass" || reportSummary.hasPlan ? repairButton(true) : detailButton("查看并确认")}
              {handoverButton(verdict !== "pass" ? "确认交付" : "交给小小v", false)}
            </>
          ) : handedScheduled ? (
            due ? (
              handoverButton("已到点，立即处理", true)
            ) : (
              <>
                {detailButton()}
                {verdict !== "pass" && repairButton(false)}
              </>
            )
          ) : (
            <>
              {handoverButton("交给小小v", true)}
              {verdict !== "pass" && repairButton(false)}
            </>
          )}
        </div>
      </article>
    );
  }


  if (!("report" in record)) throw new Error("详情需要完整检查报告");
  const report = record.report;
  const flaggedChecks = report.checks.filter(c => c.status !== "pass");
  return (
    <section ref={detailRef} aria-label="处理与修复" className="mt-7 scroll-mt-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-lg font-bold">处理与修复</h2>
          <p className="mt-0.5 text-sm text-[var(--dim)]">
            {needsDecision
              ? "先决定修不修，再确认交付。"
              : handedScheduled
                ? "已交付并定时；仍可查看或修复标注问题。"
                : record.status === "uploaded"
                  ? "已导入 iGPSport，修复记录保留可查。"
                  : "当前状态和可执行操作如下。"}
          </p>
        </div>
        {moreMenu}
      </div>

      {handedScheduled && record.scheduledUploadAt && (
        <div role="status" className="mt-3 rounded-[var(--radius)] px-4 py-3" style={{ background: "var(--surface)", border: "1px solid var(--border)" }}>
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <p className="text-sm font-bold">已定时自动上传</p>
            <p className="text-lg font-bold tabular-nums">{formatCountdown(new Date(record.scheduledUploadAt).getTime(), now)}</p>
          </div>
          <p className="mt-0.5 text-sm text-[var(--dim)]">
            北京时间 {record.scheduleTriggerBeijing ?? ""} 触发
            {new Date(record.scheduledUploadAt).getTime() <= now ? "；已到点，若长时间没动静可立即处理" : "；不会提前传"}
          </p>
          <details className="mt-1.5">
            <summary aria-label="查看定时依据" className="cursor-pointer text-xs font-semibold text-[var(--dim)]">定时依据</summary>
            <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
              活动北京时间 {record.scheduleBeijingEnd ?? ""} 结束，缓冲 5 分钟后触发。
              {record.scheduleLocalEnd ? `当地 ${record.scheduleLocalEnd}${record.scheduleTimezone ? `（终点时区 ${record.scheduleTimezone}）` : ""} 结束${record.scheduleTriggerLocal ? `，当地 ${record.scheduleTriggerLocal} 触发` : ""}。` : ""}
              {record.scheduleSource ? `依据：${record.scheduleSource}。` : ""}
              空间内部到点自动触发。
            </p>
          </details>
        </div>
      )}
      {handedScheduled && verdict !== "pass" && (
        <div role="alert" className="mt-3 rounded-lg px-3 py-2.5 text-sm" style={badgeStyle(verdict === "fail" ? "bad" : "warn")}>
          <p><strong>当前检查：</strong>{VERDICT_LABEL[verdict]}</p>
          <p className="mt-0.5"><strong>原交付状态：</strong>已交付 · 已定时，北京时间 {record.scheduleTriggerBeijing ?? ""} 触发。</p>
          <p className="mt-0.5">当前检查结论未改变原定时；到点仍会复验 GPS 与佳明 SDK 硬门，硬校验不过不会派发。</p>
        </div>
      )}
      {record.status === "scheduled" && !record.handedOverAt && !isCancelled && (
        <p
          role="alert"
          className="mt-3 rounded-lg px-3 py-2 text-sm font-medium"
          style={badgeStyle("warn")}
        >
          这条还没有交给小小v，不会定时上传，也没有倒计时；确认没问题点下面「交给小小v」，之后才按结束+5分钟缓冲定时/上传。
        </p>
      )}
      {!handedScheduled && record.scheduleError && !isCancelled && (
        <p
          role="alert"
          className="mt-3 rounded-lg px-3 py-2 text-sm"
          style={badgeStyle("warn")}
        >
          {record.scheduleError}
        </p>
      )}

      {report.sdkCheck?.status === "fail" && !isCancelled && (
        <p
          role="alert"
          className="mt-3 rounded-lg px-3 py-2 text-sm font-semibold"
          style={{ background: "var(--bad-bg)", color: "var(--bad)", border: "1px solid var(--bad)" }}
        >
          暂不能交付：佳明 SDK 校验未通过
          {report.sdkCheck.mismatches.length > 0 ? `：${report.sdkCheck.mismatches.join("；")}` : ""}。所有交付入口已禁用，服务端也会硬校验；如有原定时，到点复验仍不过也不会派发。
        </p>
      )}
      {report.gpsCheck?.status === "fail" && !isCancelled && (
        <p
          role="alert"
          className="mt-3 rounded-lg px-3 py-2 text-sm font-semibold"
          style={{ background: "var(--bad-bg)", color: "var(--bad)", border: "1px solid var(--bad)" }}
        >
          暂不能交付：GPS 轨迹硬校验未通过：{report.gpsCheck.evidence}。所有交付入口已禁用，服务端也会硬校验；如有原定时，到点复验仍不过也不会派发。
        </p>
      )}
      {sdkNotDone && !hardFailure && !isCancelled && record.status !== "uploaded" && (
        <p role="alert" className="mt-3 rounded-lg px-3 py-2 text-sm font-semibold" style={badgeStyle("warn")}>
          佳明 SDK 第二意见未完成，不能当通过，也不能批量交付或全自动交付；现行逐条人工确认流程仍保留。
        </p>
      )}
      {isCancelled && (
        <div
          className="mt-3 rounded-lg px-3 py-3"
          style={{ background: "var(--surface-alt)", border: "1px solid var(--border)" }}
        >
          <p className="text-sm font-semibold">
            已取消，不再计入待确认/待交付，也不会上传。
          </p>
          <p className="mt-0.5 text-xs text-[var(--dim)]">
            {record.scheduledUploadAt
              ? `原定时（活动北京时间 ${record.scheduleBeijingEnd ?? ""} 结束、${record.scheduleTriggerBeijing ?? ""} 触发）已取消，不会自动上传。`
              : ""}
            文件和检查报告都还保留着。改主意了点「恢复」，会回到取消前的状态
            {record.statusBeforeCancel
              ? `（${STATUS_LABEL[record.statusBeforeCancel]}）`
              : ""}
            ；彻底不要了点下面的「删除」。
          </p>
          <button
            type="button"
            aria-label="恢复这条已取消的记录"
            className="mt-2 w-full rounded-full py-2.5 text-sm font-bold disabled:opacity-50"
            style={{ background: "var(--accent)", color: "var(--on-accent)" }}
            disabled={restore.isPending}
            onClick={() => restore.mutate()}
          >
            {restore.isPending ? "恢复中…" : "恢复这条记录"}
          </button>
        </div>
      )}

      {record.duplicateOfId !== null && !isCancelled && (
        <p
          role="alert"
          className="mt-3 rounded-lg px-3 py-2 text-sm font-semibold"
          style={{ background: "var(--warn-bg)", color: "var(--warn)", border: "1px solid var(--warn)" }}
        >
          ⚠ 疑似与记录 #{record.duplicateOfId} 重复：开始时间相同、距离差小于 0.05 km。传 iGPSport 前先确认别重复传。
        </p>
      )}

      {record.status === "uploading" && (
        <p
          role="status"
          className="mt-3 rounded-lg px-3 py-2 text-sm font-medium"
          style={badgeStyle("warn")}
        >
          已交付并已派发 · 导入中，尚未确认已导入 iGPSport（导入前按日期+开始时间±1分钟+距离+时长查重防重复）
          {record.uploadRetryCount > 0
            ? `，这是自动重试第 ${record.uploadRetryCount} 次`
            : ""}
          ，结果回写后这里才会显示已导入和详情链接。
        </p>
      )}

      {uploadMessage && record.status !== "uploading" && (
        <p role="status" className="mt-3 rounded-lg px-3 py-2 text-sm" style={badgeStyle(stage === "waiting_redispatch" ? "warn" : "ok")}>
          {uploadMessage}
        </p>
      )}

      {record.status === "uploaded" && (
        <p role="status" className="mt-2 text-xs text-[var(--dim)]">
          微信 {noticeStatus(record.successWechatNotifiedAt, record.successWechatNotifyError)}
          {" · "}骑行空间旁聊 {noticeStatus(record.sideChatNotifiedAt, record.sideChatNotifyError)}
        </p>
      )}
      {record.status === "uploaded" && record.detailUrl && (
        <p className="mt-3 text-sm">
          iGPSport：
          <a
            href={record.detailUrl}
            target="_blank"
            rel="noreferrer"
            className="font-medium underline"
            style={{ color: "var(--accent)" }}
          >
            查看这条记录
          </a>
        </p>
      )}
      {record.status === "upload_failed" && (
        <p className="mt-3 rounded-lg px-3 py-2 text-sm" style={badgeStyle("bad")}>
          导入失败{record.uploadError ? `：${record.uploadError}` : ""}
          {record.uploadRetryCount > 0
            ? `（已自动重试 ${record.uploadRetryCount} 次仍失败）`
            : ""}
          <br />微信 {noticeStatus(record.wechatNotifiedAt, record.wechatNotifyError)}
          {" · "}骑行空间旁聊 {noticeStatus(record.failureSideChatNotifiedAt, record.failureSideChatNotifyError)}
        </p>
      )}

      {needsDecision && !record.held && (
        <div
          role="alert"
          className="mt-3 rounded-[var(--radius)] px-4 py-3"
          style={{
            background: verdict === "fail" ? "var(--bad-bg)" : verdict === "warn" ? "var(--warn-bg)" : "var(--ok-bg)",
            border: `1px solid ${verdict === "fail" ? "var(--bad)" : verdict === "warn" ? "var(--warn)" : "var(--ok)"}`,
          }}
        >
          <p className="text-sm font-bold" style={{ color: verdict === "fail" ? "var(--bad)" : verdict === "warn" ? "var(--warn)" : "var(--ok)" }}>
            {slopeAlert
              ? "⚠ 坡度数据需要你确认"
              : verdict === "fail"
                ? "✕ 检查不通过，已停下"
                : verdict === "warn"
                  ? "⚠ 有警告，等你审核"
                  : "✓ 检查通过"}
          </p>
          <p className="mt-1 text-sm">
            {verdict === "pass"
              ? "确认后交给小小v，按结束时间加 5 分钟缓冲定时或立即上传。"
              : `${Math.max(flaggedChecks.length, report.repairPlan.length)} 项需要留意${importantProblem ? `，最重要的是「${importantProblem}」` : ""}。不会自动定时或上传。`}
          </p>
          {(report.slopeIssues.length > 0 || report.verdictReasons.length > 0) && (
            <details className="mt-2">
              <summary aria-label="查看判定依据" className="cursor-pointer text-xs font-bold">判定依据</summary>
              <ul className="mt-1.5 list-disc space-y-1 pl-5 text-sm">
                {[...report.slopeIssues, ...report.verdictReasons.filter((reason) => !report.slopeIssues.includes(reason))].map((reason, i) => (
                  <li key={i}>{reason}</li>
                ))}
              </ul>
              <p className="mt-2 text-xs text-[var(--dim)]">
                可勾选修复、中置信可选插值和仅标注原因都在下面的修复计划里；{hardFailure ? "硬校验未通过前不能交付。" : "普通警告确认不修也可以逐条交付。"}
              </p>
            </details>
          )}
        </div>
      )}
      {record.held && record.status === "pending_confirm" && (
        <p className="mt-3 rounded-lg px-3 py-2.5 text-sm" style={{ background: "var(--surface-alt)" }}>
          已暂缓，不会定时或上传。改主意时点「交给小小v」。
        </p>
      )}
      {record.status === "pending_upload" && !record.scheduleError && (
        <div
          className="mt-3 rounded-[var(--radius)] px-4 py-3"
          style={{
            background:
              stage === "waiting_redispatch" || verdict === "warn"
                ? "var(--warn-bg)"
                : verdict === "fail"
                  ? "var(--bad-bg)"
                  : "var(--ok-bg)",
            border: `1px solid ${stage === "waiting_redispatch" || verdict === "warn" ? "var(--warn)" : verdict === "fail" ? "var(--bad)" : "var(--ok)"}`,
          }}
        >
          <p
            className="text-sm font-bold"
            style={{
              color:
                stage === "waiting_redispatch" || verdict === "warn"
                  ? "var(--warn)"
                  : verdict === "fail"
                    ? "var(--bad)"
                    : "var(--ok)",
            }}
          >
            {stage === "waiting_redispatch"
              ? "等待重新派发"
              : verdict === "pass"
                ? "检查通过，待交付"
                : `当前检查${VERDICT_LABEL[verdict]}，待你逐条确认`}
          </p>
          <p className="mt-1 text-sm">
            {stage === "waiting_redispatch"
              ? record.uploadError ??
                "已经交付，但导入任务当前没有派发，也还没有导入 iGPSport；再点一次「交给小小v」可重新派发。"
              : "还没有定时、派发或导入。交付后按终点时区换算北京时间处理。"}
          </p>
        </div>
      )}

      <RepairStatusSummary
        record={record}
        showRepair={showRepair}
        onToggleRepair={() => {
          if (!showRepair) setSelectedRepairIds(null);
          setShowRepair((v) => !v);
        }}
        onUndo={() => undo.mutate()}
        undoPending={undo.isPending}
      />

      {repairResult && (
        <div
          role="status"
          className="mt-3 rounded-[var(--radius)] px-4 py-4"
          style={{ background: "var(--ok-bg)", border: "1px solid var(--ok)" }}
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <p className="text-base font-bold" style={{ color: "var(--ok)" }}>✓ 修复完成 · v{repairResult.version}</p>
            <p className="text-sm font-semibold">
              {VERDICT_LABEL[repairResult.beforeVerdict]} → {VERDICT_LABEL[repairResult.afterVerdict]}
            </p>
          </div>
          <dl className="mt-3 grid grid-cols-3 gap-2">
            {[
              ["总距离", `${repairResult.distanceBeforeKm ?? "—"} → ${repairResult.distanceAfterKm ?? "—"} km`, repairResult.distanceBeforeKm === repairResult.distanceAfterKm],
              ["总时长", fmtDuration(s.timerSec), true],
              ["均速", `${repairResult.avgSpeedBeforeKmh ?? "—"} → ${repairResult.avgSpeedAfterKmh ?? "—"} km/h`, repairResult.avgSpeedBeforeKmh === repairResult.avgSpeedAfterKmh],
            ].map(([label, value, same]) => (
              <div key={String(label)} className="min-w-0 rounded-lg px-2.5 py-2.5" style={{ background: "var(--surface)" }}>
                <dd className="break-words text-[13px] font-bold tabular-nums">{value}</dd>
                <dt className="mt-0.5 text-xs text-[var(--dim)]">{label}{same ? " · 守恒" : " · 已变化"}</dt>
              </div>
            ))}
          </dl>
          {(() => {
            const metrics = [
              ["可修问题", repairResult.beforeFixableCount, repairResult.afterFixableCount],
              ["问题米数", repairResult.beforeMetrics.problemMeters, repairResult.afterMetrics.problemMeters],
              ["坡度差>5 米数", repairResult.beforeMetrics.over5Meters, repairResult.afterMetrics.over5Meters],
              ["上坡功率0 米数", repairResult.beforeMetrics.uphillZeroPowerMeters, repairResult.afterMetrics.uphillZeroPowerMeters],
              ["心率跳变", repairResult.beforeMetrics.hrJumpCount, repairResult.afterMetrics.hrJumpCount],
              ["暂停段未归零", repairResult.beforeMetrics.pauseNonZeroCount, repairResult.afterMetrics.pauseNonZeroCount],
              ["起步瞬间峰值", repairResult.beforeMetrics.startJumpCount, repairResult.afterMetrics.startJumpCount],
            ] as [string, number | null, number | null][];
            const changed = metrics.filter(([, before, after]) => before !== after);
            return changed.length > 0 ? (
              <ul className="mt-3 divide-y" aria-label="修复后发生变化的指标">
                {changed.map(([label, before, after]) => (
                  <li key={label} className="flex items-baseline justify-between gap-3 py-1.5 text-sm" style={{ borderColor: "var(--border)" }}>
                    <span>{label}</span>
                    <strong className="tabular-nums">{before ?? "—"} → {after ?? "—"}</strong>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-3 text-sm">量化指标没有变化，逐段原值与新值见下方。</p>
            );
          })()}
          <p className="mt-2 text-sm">
            坡度门{repairResult.beforeGate ? (repairResult.afterGate ? "仍需你确认" : "已解除") : "原本未拦"}。
            {record.status === "pending_upload"
              ? "已回到待交付，还没有定时或上传。"
              : record.status === "pending_confirm" || (record.status === "scheduled" && !record.handedOverAt)
                ? "仍停在待我确认，还没有定时或上传，也不会出现倒计时。"
                : handedScheduled
                  ? "原定时保留。"
                  : ""}
          </p>
          <details className="mt-2">
            <summary aria-label="查看修复证据和没修项目" className="cursor-pointer text-xs font-bold">修复证据与没修项目</summary>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-sm">
              {repairResult.applied.map((a) => <li key={a.id}>{a.title}：{a.description}</li>)}
            </ul>
            <p className="mt-2 text-sm font-semibold">{repairResult.avgEvidence}</p>
            {report.gpsCheck && (
              <p className="mt-1 text-sm font-semibold" style={{ color: report.gpsCheck.status === "pass" ? "var(--ok)" : "var(--bad)" }}>
                {report.gpsCheck.evidence}
              </p>
            )}
            {repairResult.rolledBack.length > 0 && (
              <ul className="mt-2 list-disc space-y-1 pl-5 text-sm" style={{ color: "var(--warn)" }}>
                {repairResult.rolledBack.map((r, i) => <li key={i}>{r}</li>)}
              </ul>
            )}
            {repairResult.notFixed.length > 0 && (
              <div className="mt-2 text-sm">
                <p className="font-semibold">没修的及为什么</p>
                <ul className="mt-1 list-disc space-y-1 pl-5">
                  {repairResult.notFixed.map((n, i) => <li key={i}>{n.title}：{n.reason}</li>)}
                </ul>
              </div>
            )}
          </details>
          {/* Handover CTA right inside the repair result (2026-12-12,
              id=8): after a repair the button must be visible on the
              spot, not buried below the repair-detail/meter sections
              where it only reappeared after leaving and re-entering.
              Countdown text only when truly scheduled + handed over. */}
          {(record.status === "pending_confirm" ||
            record.status === "pending_upload" ||
            (record.status === "scheduled" && !record.handedOverAt)) &&
            record.hasCorrected && (
              <button
                type="button"
                aria-label={
                  hardFailure
                    ? `暂不能交付：${hardFailure}`
                    : verdict !== "pass"
                      ? "确认没问题，交给小小v"
                      : "交给小小v"
                }
                className="mt-3 w-full rounded-full py-3 text-base font-bold disabled:opacity-50"
                style={{ background: "var(--accent)", color: "var(--on-accent)" }}
                disabled={handoverBusy || hardFailure !== null}
                onClick={() => startUpload.mutate()}
              >
                {handoverBusy
                  ? "正在交给小小v，查看结束时间…"
                  : hardFailure
                    ? "暂不能交付"
                    : verdict !== "pass"
                      ? "确认没问题，交给小小v"
                      : "交给小小v"}
              </button>
            )}
          {handedScheduled && record.scheduledUploadAt && (
            <p className="mt-3 text-center text-sm font-bold">
              {`已交给小小v · ${formatCountdown(new Date(record.scheduledUploadAt).getTime(), now)}触发（北京时间 ${record.scheduleTriggerBeijing ?? ""}）`}
            </p>
          )}
        </div>
      )}

      {showRepair && (report.repairPlan.length > 0 || verdict !== "pass") && (
        <div
          ref={repairPlanRef}
          className="mt-3 scroll-mt-4 rounded-[var(--radius)] px-4 py-4"
          style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
        >
          <p className="text-base font-bold">修复计划</p>
          <p className="mt-1 text-xs font-semibold" style={{ color: "var(--ok)" }}>
            GPS 经纬度与海拔不改；确认后才应用，可撤销。
          </p>
          <p className="mt-1 text-xs text-[var(--dim)]">
            高置信默认勾选，中置信默认不勾，低置信仅标注。
          </p>
          {report.repairPlan.length === 0 && (
            <div className="mt-2 text-sm">
              <p className="font-semibold">
                当前修复计划没有可勾选或只标注的项——也就是说，没有能在不编造数据的前提下修复的问题。
              </p>
              <p className="mt-1 text-[var(--dim)]">
                检查仍是{VERDICT_LABEL[verdict]}，原因如下；{hardFailure ? "硬校验未通过前不能交付。" : "确认没问题就返回后点「交给小小v」，不确认就先别传。"}
              </p>
              <ul className="mt-1 list-disc space-y-1 pl-5">
                {report.verdictReasons.map((reason, i) => (
                  <li key={i}>{reason}</li>
                ))}
              </ul>
            </div>
          )}
          <ul className="mt-2 space-y-2.5">
            {report.repairPlan.map((item) => {
              const checked =
                selectedRepairIds === null
                  ? item.defaultSelected
                  : selectedRepairIds.includes(item.id);
              return (
              <li key={item.id} className="rounded-lg px-3 py-2.5 text-sm" style={{ background: "var(--surface-alt)" }}>
                <span className="flex flex-wrap items-center gap-2">
                  {item.fixable && (
                    <input
                      type="checkbox"
                      aria-label={`勾选修复：${item.title}`}
                      checked={checked}
                      onChange={(e) => {
                        const base =
                          selectedRepairIds ??
                          report.repairPlan
                            .filter((i) => i.fixable && i.defaultSelected)
                            .map((i) => i.id);
                        setPreview(null);
                        setSelectedRepairIds(
                          e.target.checked
                            ? [...base, item.id]
                            : base.filter((id) => id !== item.id),
                        );
                      }}
                      className="h-5 w-5 shrink-0"
                    />
                  )}
                  <Badge
                    kind={
                      item.confidence === "high"
                        ? "ok"
                        : item.confidence === "medium"
                          ? "warn"
                          : "dim"
                    }
                  >
                    {item.confidence === "high"
                      ? `高置信 · 可修复 ${item.count} 处`
                      : item.confidence === "medium"
                        ? `中置信 · 默认不勾选 · ${item.count} 处`
                        : `低置信 · 只标注不自动修 · ${item.count} 处`}
                  </Badge>
                  <span className="font-semibold">{item.title}</span>
                </span>
                <details className="mt-1">
                  <summary
                    className="cursor-pointer text-xs font-semibold text-[var(--dim)]"
                    aria-label={`展开修复依据：${item.title}`}
                  >
                    {item.fixable ? "为什么这样修" : "为什么不自动修"}{item.meterSegments.length > 0 ? ` · ${item.meterSegments.length} 段位置` : ""}
                  </summary>
                  <span className="mt-1 block leading-relaxed text-[var(--dim)]">{item.description}</span>
                  {item.meterSegments.length > 0 && (
                    <span className="mt-1 block space-y-0.5 font-mono text-[12px]">
                      {item.meterSegments.map((seg, i) => (
                        <span key={i} className="block">· {seg}</span>
                      ))}
                    </span>
                  )}
                </details>
              </li>
              );
            })}
          </ul>
          {confirmation && <p role="alert" className="mt-3 rounded-lg bg-[var(--warn-bg)] p-3 text-sm font-bold text-[var(--warn)]">
            {confirmation.text}
          </p>}
          <div className="mt-3 flex gap-2">
            <button
              type="button"
              aria-label={confirmation ? "同意距离和均速可能变化并修复" : "确认修复"}
              className="flex-1 rounded-full py-2.5 text-sm font-bold disabled:opacity-50"
              style={{ background: "var(--accent)", color: "var(--on-accent)" }}
              disabled={
                repair.isPending ||
                (selectedRepairIds ??
                  report.repairPlan.filter((i) => i.fixable && i.defaultSelected))
                  .length === 0
              }
              onClick={() => repair.mutate()}
            >
              {repair.isPending
                ? "修复中…"
                : confirmation ? "同意距离和均速可能变化，继续修复"
                : report.repairPlan.some((i) => i.fixable)
                  ? "确认修复"
                  : "没有可勾选的修复项"}
            </button>
            <button
              type="button"
              aria-label="返回，不修复"
              className="flex-1 rounded-full py-2.5 text-sm font-semibold"
              style={{ background: "var(--surface)", color: "var(--text)", border: "1px solid var(--border)" }}
              disabled={repair.isPending}
              onClick={() => setShowRepair(false)}
            >
              返回
            </button>
          </div>
          {!report.repairPlan.some((i) => i.fixable) ? (
            <p className="mt-2 text-xs text-[var(--dim)]">
              上面这些问题没法在不编造数据的前提下修复（每项都写了原因，也没有可选插值），只能标注后由你决定传不传；{hardFailure ? "但硬校验未通过前不能交付。" : "确认没问题返回后点「交给小小v」。"}
            </p>
          ) : (
            (selectedRepairIds ??
              report.repairPlan.filter((i) => i.fixable && i.defaultSelected))
              .length === 0 && (
              <p className="mt-2 text-xs" style={{ color: "var(--warn)" }}>
                没有勾选任何修复项，至少勾选一项才能修复（中置信项需要手动勾选）。
              </p>
            )
          )}
        </div>
      )}

      {/* Repaired-data view: before/after table, segments, chart */}
      {record.hasPrevious && (
        <RepairDetailView recordId={record.id} version={record.version} />
      )}

      {/* Main upload CTA: replaces download as the primary action */}
      {record.status !== "uploaded" && !isCancelled && record.hasCorrected && (
        <div className="mt-3">
          {handedScheduled ? (
            <div className="flex gap-2">
              {record.scheduledUploadAt &&
              new Date(record.scheduledUploadAt).getTime() <= now ? (
                <button
                  type="button"
                  aria-label={hardFailure ? `暂不能交付：${hardFailure}` : "已到定时时间，交给小小v立即处理"}
                  className="w-full rounded-full py-3 text-base font-bold disabled:opacity-50"
                  style={{ background: "var(--accent)", color: "var(--on-accent)" }}
                  disabled={handoverBusy || hardFailure !== null}
                  onClick={() => startUpload.mutate()}
                >
                  {handoverBusy
                    ? "正在交给小小v…"
                    : hardFailure
                      ? "暂不能交付"
                      : "已到点，交给小小v立即处理"}
                </button>
              ) : (
                <button
                  type="button"
                  aria-label={`已交给小小v，已定时，北京时间 ${record.scheduleTriggerBeijing ?? ""} 自动上传（活动 ${record.scheduleBeijingEnd ?? ""} 结束，缓冲5分钟）`}
                  className="w-full rounded-full py-3 text-base font-bold opacity-70"
                  style={{ background: "var(--accent)", color: "var(--on-accent)" }}
                  disabled
                >
                  {`已交给小小v · ${record.scheduledUploadAt ? formatCountdown(new Date(record.scheduledUploadAt).getTime(), now) : ""}触发（北京时间 ${record.scheduleTriggerBeijing ?? ""}）`}
                </button>
              )}
            </div>
          ) : record.status === "uploading" ? (
            <>
              <button
                type="button"
                aria-label="已交付并已派发，导入中，尚未确认已导入，请勿重复点击"
                className="w-full rounded-full py-3 text-base font-bold opacity-60"
                style={{ background: "var(--accent)", color: "var(--on-accent)" }}
                disabled
              >
                已派发 · 导入中，尚未确认已导入…
              </button>
              {record.uploadStartedAt &&
                now - new Date(record.uploadStartedAt).getTime() >
                  30 * 60 * 1000 && (
                  <button
                    type="button"
                    aria-label={hardFailure ? `暂不能交付：${hardFailure}` : "派发超过30分钟没有结果，重新交给小小v"}
                    className="mt-2 w-full rounded-full py-2.5 text-sm font-semibold"
                    style={{
                      background: "var(--surface)",
                      color: "var(--text)",
                      border: "1px solid var(--warn)",
                    }}
                    disabled={handoverBusy || hardFailure !== null}
                    onClick={() => startUpload.mutate()}
                  >
                    {hardFailure ? "暂不能交付" : handoverBusy ? "正在重新派发…" : "超过 30 分钟没结果，重新交给小小v"}
                  </button>
                )}
            </>
          ) : (
            <div className="flex gap-2">
              <button
                type="button"
                aria-label={
                  hardFailure
                    ? `暂不能交付：${hardFailure}`
                    : record.status === "upload_failed"
                    ? "交给小小v，重试"
                    : needsDecision && (slopeGateCurrent || verdict === "fail")
                      ? "确认没问题，交给小小v"
                      : "交给小小v"
                }
                className="w-full rounded-full py-3 text-base font-bold disabled:opacity-50"
                style={{ background: "var(--accent)", color: "var(--on-accent)" }}
                disabled={handoverBusy || hardFailure !== null}
                onClick={() => startUpload.mutate()}
              >
                {handoverBusy
                  ? "正在交给小小v，查看结束时间…"
                  : hardFailure
                    ? "暂不能交付"
                    : record.status === "upload_failed"
                    ? "交给小小v（重试）"
                    : needsDecision &&
                        (slopeGateCurrent || verdict === "fail")
                      ? "确认没问题，交给小小v"
                      : "交给小小v"}
              </button>
            </div>
          )}
          <p className="mt-1.5 text-center text-xs text-[var(--dim)]">
            {hardFailure
              ? `硬校验未通过前不会交付或派发：${hardFailure}`
              : "结束加 5 分钟缓冲到点自动派发；导入前四项查重，结果回写后才算已导入。"}
          </p>
        </div>
      )}
      {record.status === "uploaded" && (
        <p
          className="mt-3 rounded-lg px-3 py-2.5 text-center text-sm font-bold"
          style={badgeStyle("ok")}
        >
          已导入 iGPSport
          {record.detailUrl ? (
            <>
              {" · "}
              <a
                href={record.detailUrl}
                target="_blank"
                rel="noreferrer"
                className="underline"
                style={{ color: "var(--ok)" }}
              >
                查看详情
              </a>
            </>
          ) : null}
        </p>
      )}

      {actionError && (
        <p role="alert" className="mt-2 text-sm" style={{ color: "var(--bad)" }}>
          {actionError}
        </p>
      )}

      <button
        type="button"
        aria-label={expanded ? "收起活动与文件记录" : "查看活动与文件记录"}
        aria-expanded={expanded}
        className="mt-4 flex w-full items-center justify-between rounded-[var(--radius)] px-4 py-3 text-left text-sm font-bold"
        style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
        onClick={() => setExpanded((v) => !v)}
      >
        <span>活动与文件记录</span>
        <span aria-hidden className="text-xs text-[var(--dim)]">{expanded ? "收起" : "展开"}</span>
      </button>

      {expanded && <ReportDetail record={record} />}
    </section>
  );
}

type MeterSummary = NonNullable<RecordItem["report"]["meterSummary"]>;
type MeterRow = ApiResponse<typeof api, "getMeterDetail">["rows"][number];

const METER_PROBLEM_LABEL: Record<string, string> = {
  "grade-mismatch": "坡度差>5",
  "grade-jump": "坡度突变",
  "uphill-zero-power": "上坡功率0",
  "steep-fast": "陡坡高速",
};

function MeterSection({
  recordId,
  summary,
  derivedGrade,
}: {
  recordId: number;
  summary: MeterSummary;
  derivedGrade: boolean;
}) {
  const [selectedKm, setSelectedKm] = useState<number | null>(null);
  const worstKm =
    summary.perKm.length > 0
      ? summary.perKm.reduce((a, b) => (b.problemMeters > a.problemMeters ? b : a))
      : null;
  const selected = summary.perKm.find((row) => row.km === selectedKm) ?? null;
  const [previous, next] = problemNeighbours(summary.perKm, selectedKm);
  const nearby = selectedKm === null ? [] : kmWindow(summary.perKm, selectedKm);
  const W = 640;
  const H = 164;
  const padX = 18;
  const baseline = 126;
  const slot = (W - padX * 2) / Math.max(1, summary.perKm.length);
  const maxGrade = Math.max(2, ...summary.perKm.map((r) => Math.abs(r.avgGrade ?? 0)));
  const maxProblems = Math.max(1, ...summary.perKm.map((r) => r.problemMeters));
  const gradeColor = (grade: number | null) =>
    grade === null ? "#8a8f98" : grade < -2 ? "#2f7fd0" : grade <= 2 ? "#4c9a2a" : grade <= 6 ? "#e08a00" : "#d23b2e";

  return (
    <section aria-label="每公里坡度与问题" className="mt-7">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-lg font-bold">每公里坡度与问题</h2>
        <p className="text-xs font-semibold text-[var(--dim)]">
          {derivedGrade ? "海拔推算坡度" : `逐米检查 ${summary.checkedMeters} 米`} · 问题 {summary.perKm.reduce((sum, r) => sum + r.problemMeters, 0)} 米
        </p>
      </div>
      <div className="mt-3 rounded-[var(--radius)] px-4 py-4" style={{ background: "var(--surface)", border: "1px solid var(--border)" }}>
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="w-full cursor-pointer"
          role="img"
          aria-label={`每公里坡度热力条，共 ${summary.perKm.length} 公里；点任意位置或用下方选择器查看逐米明细`}
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const x = ((e.clientX - rect.left) / rect.width) * W;
            const index = Math.min(summary.perKm.length - 1, Math.max(0, Math.floor((x - padX) / slot)));
            const row = summary.perKm[index];
            if (row) setSelectedKm(row.km);
          }}
        >
          <line x1={padX} x2={W - padX} y1={baseline} y2={baseline} stroke="var(--border)" strokeWidth={1} />
          {summary.perKm.map((row, i) => {
            const height = 14 + (Math.abs(row.avgGrade ?? 0) / maxGrade) * 88;
            const x = padX + i * slot;
            const problemHeight = row.problemMeters > 0 ? 5 + (row.problemMeters / maxProblems) * 18 : 0;
            return (
              <g key={row.km}>
                <rect
                  x={x + Math.min(2, slot * 0.12)}
                  y={baseline - height}
                  width={Math.max(2, slot - Math.min(4, slot * 0.24))}
                  height={height}
                  rx={Math.min(4, slot / 3)}
                  fill={gradeColor(row.avgGrade)}
                  opacity={selectedKm === null || selectedKm === row.km ? 0.9 : 0.38}
                  stroke={selectedKm === row.km ? "var(--text)" : "none"}
                  strokeWidth={selectedKm === row.km ? 2 : 0}
                >
                  <title>{`${row.km}–${row.km + 1} km · 平均坡度 ${row.avgGrade ?? "—"}% · 问题 ${row.problemMeters} 米`}</title>
                </rect>
                {problemHeight > 0 && (
                  <rect x={x + Math.min(2, slot * 0.12)} y={baseline + 4} width={Math.max(2, slot - Math.min(4, slot * 0.24))} height={problemHeight} rx={2} fill="var(--bad)" />
                )}
              </g>
            );
          })}
          <text x={padX} y={H - 2} fontSize={11} fill="var(--dim)">0 km</text>
          <text x={W - padX} y={H - 2} textAnchor="end" fontSize={11} fill="var(--dim)">{(summary.totalMeters / 1000).toFixed(2)} km</text>
        </svg>
        <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-[var(--dim)]">
          <span><span aria-hidden className="mr-1 inline-block h-2 w-2 rounded-full" style={{ background: "#2f7fd0" }} />下坡</span>
          <span><span aria-hidden className="mr-1 inline-block h-2 w-2 rounded-full" style={{ background: "#4c9a2a" }} />平路</span>
          <span><span aria-hidden className="mr-1 inline-block h-2 w-2 rounded-full" style={{ background: "#e08a00" }} />缓坡</span>
          <span><span aria-hidden className="mr-1 inline-block h-2 w-2 rounded-full" style={{ background: "#d23b2e" }} />陡坡</span>
          <span>下方红条 = 问题米</span>
        </div>

        {maxProblems > 0 && summary.perKm.some(r => r.problemMeters > 0) && (
          <div className="mt-2 flex justify-between gap-1 text-xs font-semibold">
            <button type="button" className="disabled:opacity-40" disabled={!previous} onClick={() => previous && setSelectedKm(previous.km)}>‹ 上一问题公里</button>
            <button type="button" className="disabled:opacity-40" disabled={!next} onClick={() => next && setSelectedKm(next.km)}>下一问题公里 ›</button>
          </div>
        )}
        {nearby.length > 0 && (
          <div role="group" aria-label="附近公里放大，数字为起始公里" className="mt-2 grid grid-cols-5 gap-1">
            {nearby.map(row => <button key={row.km} type="button"
              aria-pressed={row.km === selectedKm}
              aria-label={`从 ${row.km} 公里起，平均坡度 ${row.avgGrade ?? "未知"}%，问题 ${row.problemMeters} 米`}
              onClick={() => setSelectedKm(row.km)}
              className="rounded-lg bg-[var(--surface-alt)] text-xs font-semibold"
              style={{ borderTop: "4px solid "+gradeColor(row.avgGrade), outline: row.km === selectedKm ? "2px solid var(--accent)" : undefined }}>
              {row.km}
              <span className="block text-[10px]" style={{color: row.problemMeters ? "var(--bad)" : "var(--dim)"}}>{row.problemMeters} m</span>
            </button>)}
          </div>
        )}
        <div className="mt-3 flex flex-col gap-2 sm:flex-row">
          <label className="min-w-0 flex-1 text-xs font-semibold text-[var(--dim)]">
            查看逐米明细
            <select
              aria-label="选择公里查看逐米明细"
              value={selectedKm ?? ""}
              onChange={(e) => setSelectedKm(e.target.value === "" ? null : Number(e.target.value))}
              className="mt-1 w-full min-w-0 rounded-lg px-3 py-2.5 text-base sm:text-sm"
              style={{ background: "var(--bg)", color: "var(--text)", border: "1px solid var(--border)" }}
            >
              <option value="">选择一公里</option>
              {summary.perKm.map((row) => (
                <option key={row.km} value={row.km}>
                  {row.km}–{row.km + 1} km · 坡度 {row.avgGrade ?? "—"}% · 问题 {row.problemMeters} 米
                </option>
              ))}
            </select>
          </label>
          {worstKm && worstKm.problemMeters > 0 && (
            <button
              type="button"
              aria-label={`查看问题最多的一公里，第 ${worstKm.km} 到 ${worstKm.km + 1} 公里`}
              className="self-end rounded-full px-4 py-2.5 text-sm font-bold"
              style={{ background: "var(--warn-bg)", color: "var(--warn)", border: "1px solid var(--warn)" }}
              onClick={() => setSelectedKm(worstKm.km)}
            >
              问题最多：{worstKm.km}–{worstKm.km + 1} km
            </button>
          )}
        </div>
        {selected && (
          <p className="mt-2 text-sm font-semibold">
            {selected.km}–{selected.km + 1} km · 平均坡度 {selected.avgGrade ?? "—"}% · 爬升 {selected.ascentM} m · 问题 {selected.problemMeters} 米
          </p>
        )}

        <details className="mt-3">
          <summary aria-label="查看逐米检查依据" className="cursor-pointer text-xs font-bold text-[var(--dim)]">逐米检查依据</summary>
          <p className="mt-1.5 text-sm leading-relaxed text-[var(--dim)]">
            {derivedGrade
              ? `记录里没有 grade，坡度由海拔逐米推算（${summary.totalMeters - summary.pauseMeters} 米，暂停段除外），与海拔同源、无法独立互核；每公里推算坡度、爬升/下降和逐米明细都按这个口径。`
              : `记录坡度与海拔推算平均差 ${summary.meanAbsDiff ?? "—"} 个百分点；差>5 共 ${summary.over5Meters} 米（${summary.over5Pct}%），差>10 共 ${summary.over10Meters} 米${summary.worstAtKm !== null ? `；最差在第 ${summary.worstAtKm.toFixed(3)} km 处差 ${summary.worstDiff} 个百分点` : ""}${summary.jumpMeters > 0 ? `；坡度突变 ${summary.jumpMeters} 米` : ""}${summary.uphillZeroPowerMeters > 0 ? `；上坡功率为 0 共 ${summary.uphillZeroPowerMeters} 米` : ""}${summary.pauseMeters > 0 ? `；停表暂停段 ${summary.pauseMeters} 米不参与逐米核对` : ""}${summary.driftSegments.length > 0 ? `；GPS 海拔漂移段 ${summary.driftSegments.length} 段（${summary.driftSegments.map((d) => `${d.startKm}–${d.endKm} km 漂移 ${d.driftM} 米`).join("、")}，只标注不修进坡度）` : ""}。`}
          </p>
          <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">{summary.smoothingNote}</p>
        </details>

        <details className="mt-2">
          <summary aria-label="展开每公里数据表" className="cursor-pointer text-xs font-bold text-[var(--dim)]">每公里数据表</summary>
          <div className="mt-2 max-h-72 overflow-y-auto rounded-lg" style={{ border: "1px solid var(--border)" }}>
            <table className="w-full text-[12px]" aria-label="每公里坡度表">
              <thead>
                <tr className="sticky top-0 text-left text-[11px] text-[var(--dim)]" style={{ background: "var(--surface)" }}>
                  <th className="px-2 py-1.5 font-medium">公里</th>
                  <th className="px-1 py-1.5 text-right font-medium">平均坡度</th>
                  <th className="px-1 py-1.5 text-right font-medium">最大坡度</th>
                  <th className="px-1 py-1.5 text-right font-medium">爬升</th>
                  <th className="px-1 py-1.5 text-right font-medium">下降</th>
                  <th className="px-2 py-1.5 text-right font-medium">问题米</th>
                </tr>
              </thead>
              <tbody>
                {summary.perKm.map((row) => (
                  <tr key={row.km} style={{ background: selectedKm === row.km ? "var(--ok-bg)" : row.problemMeters > 0 ? "var(--warn-bg)" : undefined, borderTop: "1px solid var(--border)" }}>
                    <td className="px-1 py-0.5">
                      <button type="button" aria-label={`查看第 ${row.km} 到 ${row.km + 1} 公里逐米明细`} className="min-h-9 px-1 font-mono font-bold" onClick={() => setSelectedKm(selectedKm === row.km ? null : row.km)}>
                        {row.km}–{row.km + 1}
                      </button>
                    </td>
                    <td className="px-1 py-1.5 text-right font-mono">{row.avgGrade === null ? "—" : `${row.avgGrade}%`}</td>
                    <td className="px-1 py-1.5 text-right font-mono">{row.maxGrade === null ? "—" : `${row.maxGrade}%`}</td>
                    <td className="px-1 py-1.5 text-right font-mono">{row.ascentM} m</td>
                    <td className="px-1 py-1.5 text-right font-mono">{row.descentM} m</td>
                    <td className="px-2 py-1.5 text-right font-mono font-semibold" style={{ color: row.problemMeters > 0 ? "var(--warn)" : "var(--dim)" }}>{row.problemMeters}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-1 text-[11px] text-[var(--dim)]">问题米 = 坡度差&gt;5、坡度突变、上坡功率 0、陡坡高速任一命中的米数。</p>
        </details>
        {selectedKm !== null && <MeterKmDetail recordId={recordId} km={selectedKm} />}
      </div>
    </section>
  );
}

function MeterKmDetail({ recordId, km }: { recordId: number; km: number }) {
  const [everyMeter, setEveryMeter] = useState(false);
  const detailQuery = useQuery({
    queryKey: ["meter-detail", recordId, km],
    queryFn: () => api.getMeterDetail({ id: recordId, km }),
  });
  const rows = detailQuery.isFetching || detailQuery.isError ? [] : detailQuery.data?.rows ?? [];
  const problemRows = rows.filter((r) => r.problems.length > 0);
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const shownRows = everyMeter
    ? rows
    : rows.filter((r) => r.meter % 10 === 0 || r.problems.length > 0);

  return (
    <div
      className="mt-2 rounded-lg px-2.5 py-2.5"
      style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
    >
      <p className="text-sm font-bold">
        第 {km}–{km + 1} 公里逐米明细
        {rows.length > 0 ? `（${rows.length} 米，问题 ${problemRows.length} 米）` : ""}
      </p>
      {(detailQuery.isPending || detailQuery.isFetching) && (
        <p className="mt-1 text-sm text-[var(--dim)]">正在计算这一公里的逐米数据…</p>
      )}
      {detailQuery.isError && (
        <p className="mt-1 text-sm" style={{ color: "var(--bad)" }}>
          逐米数据加载失败：
          {detailQuery.error instanceof Error ? detailQuery.error.message : "未知错误"}
          <button
            type="button"
            aria-label="重试加载逐米数据"
            className="ml-2 font-semibold underline"
            onClick={() => detailQuery.refetch()}
          >
            重试
          </button>
        </p>
      )}
      {rows.length > 0 && (
        <>
          <MeterKmChart rows={rows} km={km} />
          <div className="mt-2 flex items-center gap-1.5" role="group" aria-label="逐米明细密度切换">
            <button
              type="button"
              aria-label="每 10 米一行加全部问题米"
              aria-pressed={!everyMeter}
              className="shrink-0 whitespace-nowrap rounded-full px-3 py-1 text-xs font-semibold"
              style={
                !everyMeter
                  ? { background: "var(--text)", color: "var(--bg)" }
                  : { background: "var(--surface-alt)", color: "var(--dim)" }
              }
              onClick={() => setEveryMeter(false)}
            >
              每10米+问题米
            </button>
            <button
              type="button"
              aria-label="每一米一行"
              aria-pressed={everyMeter}
              className="rounded-full px-3 py-1 text-xs font-semibold"
              style={
                everyMeter
                  ? { background: "var(--text)", color: "var(--bg)" }
                  : { background: "var(--surface-alt)", color: "var(--dim)" }
              }
              onClick={() => setEveryMeter(true)}
            >
              每一米
            </button>
            <span className="ml-auto text-[11px] text-[var(--dim)]">
              位置 海拔 记录坡度 推算坡度 差 速度 功率 心率
            </span>
          </div>
          <div className="mt-1.5 max-h-64 overflow-y-auto">
            <table className="w-full font-mono text-[10px]" aria-label={`第 ${km} 公里逐米数据`}>
              <tbody>
                {meterRuns(shownRows).map(run => {
                  const start = run[0]!;
                  const folded = !everyMeter && run.length > 1;
                  const open = expanded.has(start.meter);
                  return <Fragment key={start.meter}>
                    {folded && <tr><td colSpan={9}>
                      <button type="button" aria-expanded={open}
                        className="w-full rounded-lg bg-[var(--warn-bg)] px-2 text-left text-xs text-[var(--warn)]"
                        onClick={() => setExpanded(prev => {
                          const updated = new Set(prev);
                          if (open) updated.delete(start.meter); else updated.add(start.meter);
                          return updated;
                        })}>
                        {(start.meter/1000).toFixed(3)}–{(run[run.length-1]!.meter/1000).toFixed(3)} km · {run.length} 米 · {start.problems.map(id => METER_PROBLEM_LABEL[id] ?? id).join("、")} · {open ? "收起" : "展开"}
                      </button>
                    </td></tr>}
                    {(!folded || open) && run.map((row) => (
                  <tr
                    key={row.meter}
                    style={{
                      background:
                        row.problems.length > 0 ? "var(--warn-bg)" : undefined,
                      borderTop: "1px solid var(--border)",
                    }}
                  >
                    <td className="px-0.5 py-0.5 whitespace-nowrap">
                      {(row.meter / 1000).toFixed(3)}km
                    </td>
                    <td className="px-0.5 py-0.5 text-right">{row.altitude ?? "—"}m</td>
                    <td className="px-0.5 py-0.5 text-right">
                      {row.recordedGrade ?? "—"}%
                    </td>
                    <td className="px-0.5 py-0.5 text-right">
                      {row.derivedGrade ?? "—"}%
                    </td>
                    <td
                      className="px-0.5 py-0.5 text-right font-semibold"
                      style={{
                        color:
                          row.diff !== null && row.diff > 5
                            ? "var(--bad)"
                            : "var(--dim)",
                      }}
                    >
                      {row.diff ?? "—"}
                    </td>
                    <td className="px-0.5 py-0.5 text-right">{row.speedKmh ?? "—"}</td>
                    <td className="px-0.5 py-0.5 text-right">{row.power ?? "—"}W</td>
                    <td className="px-0.5 py-0.5 text-right">{row.hr ?? "—"}</td>
                    <td
                      className="px-0.5 py-0.5 leading-tight"
                      style={{ color: "var(--warn)" }}
                    >
                      {row.problems
                        .map((p) => METER_PROBLEM_LABEL[p] ?? p)
                        .join(" ")}
                    </td>
                  </tr>
                    ))}
                  </Fragment>;
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

function MeterKmChart({ rows, km }: { rows: MeterRow[]; km: number }) {
  const W = 640;
  const H = 220;
  const padL = 40;
  const padR = 10;
  const padT = 12;
  const padB = 26;
  const grades = rows.flatMap((r) =>
    [r.recordedGrade, r.derivedGrade].filter(
      (v): v is number => v !== null,
    ),
  );
  if (grades.length === 0) return null;
  let yMin = Math.min(0, ...grades);
  let yMax = Math.max(0, ...grades);
  const yPad = (yMax - yMin || 1) * 0.1;
  yMin -= yPad;
  yMax += yPad;
  const x0 = km * 1000;
  const sx = (meter: number) =>
    padL + ((meter - x0) / 1000) * (W - padL - padR);
  const sy = (g: number) =>
    padT + (1 - (g - yMin) / (yMax - yMin)) * (H - padT - padB);
  const pathOf = (get: (r: MeterRow) => number | null) => {
    let d = "";
    let pen = false;
    for (const r of rows) {
      const v = get(r);
      if (v === null) {
        pen = false;
        continue;
      }
      d += `${pen ? "L" : "M"}${sx(r.meter).toFixed(1)},${sy(v).toFixed(1)} `;
      pen = true;
    }
    return d;
  };
  return (
    <div className="mt-1.5">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full"
        role="img"
        aria-label={`第 ${km} 公里记录坡度与海拔推算坡度逐米曲线，问题米已标记`}
      >
        {[0, 0.5, 1].map((f) => {
          const y = yMin + f * (yMax - yMin);
          return (
            <g key={f}>
              <line
                x1={padL}
                x2={W - padR}
                y1={sy(y)}
                y2={sy(y)}
                stroke="var(--border)"
                strokeWidth={1}
              />
              <text
                x={padL - 5}
                y={sy(y) + 4}
                textAnchor="end"
                fontSize={11}
                fill="var(--dim)"
              >
                {Math.round(y)}%
              </text>
            </g>
          );
        })}
        {yMin < 0 && yMax > 0 && (
          <line
            x1={padL}
            x2={W - padR}
            y1={sy(0)}
            y2={sy(0)}
            stroke="var(--dim)"
            strokeWidth={1}
            strokeDasharray="4 3"
          />
        )}
        {[0, 250, 500, 750, 1000].map((m) => (
          <text
            key={m}
            x={sx(x0 + m)}
            y={H - 8}
            textAnchor="middle"
            fontSize={11}
            fill="var(--dim)"
          >
            {((x0 + m) / 1000).toFixed(2)}km
          </text>
        ))}
        {/* problem metres: red ticks along the bottom */}
        {rows
          .filter((r) => r.problems.length > 0)
          .map((r) => (
            <line
              key={r.meter}
              x1={sx(r.meter)}
              x2={sx(r.meter)}
              y1={H - padB - 10}
              y2={H - padB}
              stroke="var(--bad)"
              strokeWidth={1.6}
            />
          ))}
        <path
          d={pathOf((r) => r.derivedGrade)}
          fill="none"
          stroke="var(--dim)"
          strokeWidth={1.4}
          strokeDasharray="5 3"
        />
        <path
          d={pathOf((r) => r.recordedGrade)}
          fill="none"
          stroke="var(--accent)"
          strokeWidth={1.8}
        />
      </svg>
      <p className="text-[11px] text-[var(--dim)]">
        实线=记录坡度，虚线=海拔推算坡度，底部红刻度=问题米。两条线分开的地方就是坡度与海拔对不上的米。
      </p>
    </div>
  );
}

type ChartMetric = "power" | "hr" | "speedKmh" | "grade";

const CHART_METRICS: { key: ChartMetric; label: string; unit: string }[] = [
  { key: "power", label: "功率", unit: "W" },
  { key: "hr", label: "心率", unit: "bpm" },
  { key: "speedKmh", label: "速度", unit: "km/h" },
  { key: "grade", label: "坡度", unit: "%" },
];

function fmtVals(values: (number | null)[], unit: string): string {
  const shown = values.slice(0, 8).map((v) => (v === null ? "—" : `${v}`));
  const suffix = values.length > 8 ? `…共${values.length}点` : "";
  return `${shown.join("、")}${suffix} ${unit}`;
}

function RepairDetailView({
  recordId,
  version,
}: {
  recordId: number;
  version: number;
}) {
  const [open, setOpen] = useState(true);
  const detailQuery = useQuery({
    queryKey: ["repair-detail", recordId, version],
    queryFn: () => api.getRepairDetail({ id: recordId }),
    enabled: open,
  });
  const detail = detailQuery.isFetching || detailQuery.isError ? null : detailQuery.data?.detail ?? null;
  const rows: {
    label: string;
    before: number | null;
    after: number | null;
    unit: string;
  }[] = detail
    ? [
        { label: "总距离", before: detail.beforeSummary.distanceKm, after: detail.afterSummary.distanceKm, unit: "km" },
        { label: "总时长", before: detail.beforeSummary.timerSec, after: detail.afterSummary.timerSec, unit: "" },
        { label: "均速", before: detail.beforeSummary.avgSpeedKmh, after: detail.afterSummary.avgSpeedKmh, unit: "km/h" },
        { label: "平均功率", before: detail.beforeSummary.avgPower, after: detail.afterSummary.avgPower, unit: "W" },
        { label: "最大功率", before: detail.beforeSummary.maxPower, after: detail.afterSummary.maxPower, unit: "W" },
        { label: "平均心率", before: detail.beforeSummary.avgHr, after: detail.afterSummary.avgHr, unit: "bpm" },
        { label: "最高心率", before: detail.beforeSummary.maxHr, after: detail.afterSummary.maxHr, unit: "bpm" },
        { label: "平均踏频", before: detail.beforeSummary.avgCadence, after: detail.afterSummary.avgCadence, unit: "rpm" },
        { label: "爬升", before: detail.beforeSummary.ascentM, after: detail.afterSummary.ascentM, unit: "m" },
      ]
    : [];
  const conservation = rows.slice(0, 3);
  const changedRows = rows.slice(3).filter((row) => row.before !== row.after);
  const formatValue = (row: (typeof rows)[number], value: number | null) =>
    value === null ? "—" : row.label === "总时长" ? fmtDuration(value) : `${value}${row.unit ? ` ${row.unit}` : ""}`;
  const segmentGroups = detail
    ? [...new Set(detail.segments.flatMap((seg) => seg.changes.map((c) => c.field)))].map((field) => {
        const items = detail.segments.flatMap((seg, index) =>
          seg.changes.filter((c) => c.field === field).map((change) => ({ seg, index, change })),
        );
        return { field, label: items[0]?.change.label ?? field, items };
      })
    : [];

  return (
    <div
      className="mt-3 rounded-[var(--radius)] px-4 py-4"
      style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
    >
      <button
        type="button"
        aria-label={open ? "收起修复后数据" : "查看修复后数据"}
        aria-expanded={open}
        className="flex w-full items-center justify-between text-left"
        onClick={() => setOpen((v) => !v)}
      >
        <span className="text-base font-bold">修复前 → 修复后</span>
        <span className="text-xs font-semibold text-[var(--dim)]">
          v{Math.max(1, version - 1)} → v{version} · {open ? "收起" : "展开"}
        </span>
      </button>

      {open && (detailQuery.isPending || detailQuery.isFetching) && (
        <p className="mt-3 text-sm text-[var(--dim)]">正在对比修复前后的数据…</p>
      )}
      {open && detailQuery.isError && (
        <p className="mt-3 text-sm" style={{ color: "var(--bad)" }}>
          修复后数据加载失败：{detailQuery.error instanceof Error ? detailQuery.error.message : "未知错误"}
          <button type="button" aria-label="重试加载修复后数据" className="ml-2 font-semibold underline" onClick={() => detailQuery.refetch()}>
            重试
          </button>
        </p>
      )}
      {open && detail && (
        <>
          <p className="mt-1 text-xs text-[var(--dim)]">
            改了 {detail.changedPointCount} 个采样点、{detail.segments.length} 段。
          </p>
          <dl className="mt-3 grid grid-cols-3 gap-2" aria-label="距离时长均速守恒结果">
            {conservation.map((row) => (
              <div key={row.label} className="min-w-0 rounded-lg px-2.5 py-2.5" style={{ background: row.before === row.after ? "var(--ok-bg)" : "var(--warn-bg)" }}>
                <dd className="break-words text-[13px] font-bold tabular-nums">
                  {formatValue(row, row.before)} → {formatValue(row, row.after)}
                </dd>
                <dt className="mt-0.5 text-xs text-[var(--dim)]">{row.label} · {row.before === row.after ? "守恒" : "已变化"}</dt>
              </div>
            ))}
          </dl>

          {changedRows.length > 0 ? (
            <ul className="mt-3 divide-y" aria-label="发生变化的修复指标">
              {changedRows.map((row) => (
                <li key={row.label} className="flex items-baseline justify-between gap-3 py-2 text-sm" style={{ borderColor: "var(--border)" }}>
                  <span className="font-medium">{row.label}</span>
                  <strong className="text-right tabular-nums">
                    {formatValue(row, row.before)} → {formatValue(row, row.after)}
                    {row.before !== null && row.after !== null ? `（${row.after > row.before ? "+" : ""}${Math.round((row.after - row.before) * 100) / 100}）` : ""}
                  </strong>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-3 text-sm text-[var(--dim)]">汇总指标没有其他变化。</p>
          )}
          <details className="mt-2">
            <summary aria-label="查看全部修复前后指标" className="cursor-pointer text-xs font-semibold text-[var(--dim)]">全部指标</summary>
            <ul className="mt-1.5 space-y-1 text-sm text-[var(--dim)]">
              {rows.map((row) => (
                <li key={row.label} className="flex justify-between gap-3">
                  <span>{row.label}</span>
                  <span className="tabular-nums">{formatValue(row, row.before)} → {formatValue(row, row.after)}</span>
                </li>
              ))}
            </ul>
          </details>

          <RepairChart detail={detail} />

          <h4 className="mt-4 text-sm font-bold">逐段原值 → 新值</h4>
          {detail.segments.length === 0 ? (
            <p className="mt-1 text-sm text-[var(--dim)]">逐点对比没有发现功率、心率、坡度、速度或踏频变化。</p>
          ) : (
            <div className="mt-2 space-y-2">
              {segmentGroups.map((group) => (
                <details key={group.field} className="rounded-lg px-3 py-2.5" style={{ background: "var(--surface-alt)" }}>
                  <summary aria-label={`展开${group.label}修复段`} className="cursor-pointer text-sm font-bold">
                    {group.label} · {group.items.length} 段
                  </summary>
                  <ul className="mt-2 space-y-2">
                    {group.items.map(({ seg, index, change }) => (
                      <li key={`${index}-${change.field}`} className="rounded-lg px-3 py-2 text-sm" style={{ background: "var(--surface)" }}>
                        <p className="font-semibold">
                          第 {index + 1} 段
                          {seg.startKm !== null ? ` · ${seg.startKm.toFixed(2)}${seg.endKm !== null && seg.endKm !== seg.startKm ? `–${seg.endKm.toFixed(2)}` : ""} km` : ""}
                          <span className="font-normal text-[var(--dim)]"> · {fmtDuration(seg.startElapsedSec)} 起，{seg.durationSec} 秒，{seg.pointCount} 点</span>
                        </p>
                        <p className="mt-0.5 break-words font-mono text-[12px]">
                          {fmtVals(change.before, change.unit)} → <strong>{fmtVals(change.after, change.unit)}</strong>
                        </p>
                      </li>
                    ))}
                  </ul>
                </details>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function RepairChart({ detail }: { detail: RepairDetail }) {
  const [metric, setMetric] = useState<ChartMetric>("power");
  const [picked, setPicked] = useState<number | null>(null);
  const series = detail.series;
  const meta = CHART_METRICS.find((m) => m.key === metric) ?? CHART_METRICS[0];
  const unit = meta?.unit ?? "";

  const W = 640;
  const H = 250;
  const padL = 44;
  const padR = 10;
  const padT = 12;
  const padB = 28;

  const kms = series.map((pt) => pt.km).filter((v): v is number => v !== null);
  const useKm = kms.length > series.length / 2;
  const xOf = (pt: RepairDetail["series"][number]) =>
    useKm ? (pt.km ?? 0) : pt.elapsedSec / 60;
  const xs = series.map(xOf);
  const xMin = Math.min(0, ...xs);
  const xMax = Math.max(...xs, xMin + 1);

  const values = series
    .map((pt) => pt[metric])
    .filter((v): v is number => v !== null);
  const beforeKey =
    metric === "power"
      ? "powerBefore"
      : metric === "hr"
        ? "hrBefore"
        : metric === "grade"
          ? "gradeBefore"
          : metric === "speedKmh"
            ? "speedBefore"
            : null;
  const beforeValues = beforeKey
    ? series.map((pt) => pt[beforeKey]).filter((v): v is number => v !== null)
    : [];
  const allValues = [...values, ...beforeValues];
  let yMin = allValues.length ? Math.min(...allValues) : 0;
  let yMax = allValues.length ? Math.max(...allValues) : 1;
  if (metric === "grade") {
    yMin = Math.min(yMin, 0);
    yMax = Math.max(yMax, 0);
  } else {
    yMin = Math.min(yMin, 0);
  }
  const yPad = (yMax - yMin || 1) * 0.08;
  yMin -= yPad;
  yMax += yPad;

  const sx = (x: number) => padL + ((x - xMin) / (xMax - xMin)) * (W - padL - padR);
  const sy = (y: number) => padT + (1 - (y - yMin) / (yMax - yMin)) * (H - padT - padB);

  // Polyline path, breaking at nulls.
  let path = "";
  let pen = false;
  for (const pt of series) {
    const v = pt[metric];
    if (v === null) {
      pen = false;
      continue;
    }
    path += `${pen ? "L" : "M"}${sx(xOf(pt)).toFixed(1)},${sy(v).toFixed(1)} `;
    pen = true;
  }

  const xTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => xMin + f * (xMax - xMin));
  const yTicks = [0, 0.5, 1].map((f) => yMin + f * (yMax - yMin));
  const pickedPt = picked !== null ? series[picked] : undefined;

  const onPick = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * W;
    let best = -1;
    let bestDist = Infinity;
    series.forEach((pt, i) => {
      const d = Math.abs(sx(xOf(pt)) - px);
      if (d < bestDist) {
        bestDist = d;
        best = i;
      }
    });
    if (best >= 0) setPicked(best);
  };

  return (
    <div className="mt-3">
      <div className="flex items-center gap-1.5" role="group" aria-label="曲线指标切换">
        {CHART_METRICS.map((m) => (
          <button
            key={m.key}
            type="button"
            aria-label={`查看${m.label}曲线`}
            aria-pressed={metric === m.key}
            className="rounded-full px-3 py-1 text-xs font-semibold"
            style={
              metric === m.key
                ? { background: "var(--text)", color: "var(--bg)" }
                : {
                    background: "var(--surface)",
                    color: "var(--dim)",
                    border: "1px solid var(--border)",
                  }
            }
            onClick={() => setMetric(m.key)}
          >
            {m.label}
          </button>
        ))}
        <span className="ml-auto text-right text-[11px] text-[var(--dim)]">红点=修复点<br className="sm:hidden" /> 黄带=修复段</span>
      </div>

      {values.length === 0 ? (
        <p className="mt-2 text-sm text-[var(--dim)]">这条记录没有{meta?.label}数据。</p>
      ) : (
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="mt-1.5 w-full"
          role="img"
          aria-label={`${meta?.label}随${useKm ? "距离" : "时间"}变化曲线，修复点已标记`}
          onClick={onPick}
          style={{ touchAction: "manipulation" }}
        >
          {/* repaired segment bands */}
          {detail.segments.map((seg, i) => {
            const a = useKm ? seg.startKm : seg.startElapsedSec / 60;
            const b = useKm
              ? seg.endKm
              : (seg.startElapsedSec + seg.durationSec) / 60;
            if (a === null || b === null) return null;
            const x1 = sx(a);
            const x2 = Math.max(sx(b), x1 + 4);
            return (
              <rect
                key={i}
                x={x1}
                y={padT}
                width={x2 - x1}
                height={H - padT - padB}
                fill="var(--warn)"
                opacity={0.22}
              />
            );
          })}
          {/* grid + y labels */}
          {yTicks.map((y, i) => (
            <g key={i}>
              <line
                x1={padL}
                x2={W - padR}
                y1={sy(y)}
                y2={sy(y)}
                stroke="var(--border)"
                strokeWidth={1}
              />
              <text x={padL - 5} y={sy(y) + 4} textAnchor="end" fontSize={11} fill="var(--dim)">
                {Math.round(y)}
              </text>
            </g>
          ))}
          {metric === "grade" && yMin < 0 && yMax > 0 && (
            <line
              x1={padL}
              x2={W - padR}
              y1={sy(0)}
              y2={sy(0)}
              stroke="var(--dim)"
              strokeWidth={1}
              strokeDasharray="4 3"
            />
          )}
          {/* x labels */}
          {xTicks.map((x, i) => (
            <text
              key={i}
              x={sx(x)}
              y={H - 8}
              textAnchor="middle"
              fontSize={11}
              fill="var(--dim)"
            >
              {useKm ? `${x.toFixed(0)}km` : `${x.toFixed(0)}分`}
            </text>
          ))}
          <path d={path} fill="none" stroke="var(--accent)" strokeWidth={1.8} />
          {/* before values (hollow) + repaired points (red) */}
          {series.map((pt, i) => {
            if (!pt.repaired) return null;
            const v = pt[metric];
            const bv = beforeKey ? pt[beforeKey] : null;
            return (
              <g key={i}>
                {bv !== null && (
                  <circle
                    cx={sx(xOf(pt))}
                    cy={sy(bv)}
                    r={3.5}
                    fill="none"
                    stroke="var(--bad)"
                    strokeWidth={1.5}
                  />
                )}
                {v !== null && (
                  <circle
                    cx={sx(xOf(pt))}
                    cy={sy(v)}
                    r={4}
                    fill="var(--bad)"
                    stroke="var(--surface)"
                    strokeWidth={1.2}
                  />
                )}
              </g>
            );
          })}
          {pickedPt && pickedPt[metric] !== null && (
            <circle
              cx={sx(xOf(pickedPt))}
              cy={sy(pickedPt[metric] ?? 0)}
              r={6}
              fill="none"
              stroke="var(--text)"
              strokeWidth={2}
            />
          )}
        </svg>
      )}

      <p className="text-xs text-[var(--dim)]">
        {pickedPt
          ? `${pickedPt.km !== null ? `第 ${pickedPt.km.toFixed(2)} km` : ""} · 开始后 ${fmtDuration(pickedPt.elapsedSec)} · 速度 ${pickedPt.speedKmh ?? "—"} km/h · 功率 ${pickedPt.power ?? "—"} W · 心率 ${pickedPt.hr ?? "—"} bpm · 坡度 ${pickedPt.grade ?? "—"}%${pickedPt.repaired ? " · ★修复点" : ""}`
          : `点曲线任意位置看该点数据。空心红圈是修复前的值，实心红点是修复后的值（${unit}）。`}
      </p>
    </div>
  );
}

function KeyStat({
  label,
  value,
  unit,
  color,
}: {
  label: string;
  value: string;
  unit: string;
  color?: string;
}) {
  return (
    <div className="min-w-0">
      <dd className="truncate text-[21px] font-bold leading-tight tracking-tight tabular-nums sm:text-2xl">
        {value}
        {unit && (
          <span className="ml-1 text-xs font-medium text-[var(--dim)]">
            {unit}
          </span>
        )}
      </dd>
      <dt className="text-xs font-semibold" style={{ color: color ?? "var(--dim)" }}>{label}</dt>
    </div>
  );
}

function ReportDetail({ record }: { record: RecordItem }) {
  const downloadOriginal = useMutation({
    mutationFn: async () => {
      const file = await api.getOriginalFile({ id: record.id });
      const binary = atob(file.dataBase64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      const url = URL.createObjectURL(
        new Blob([bytes], { type: "application/octet-stream" }),
      );
      const a = document.createElement("a");
      a.href = url;
      a.download = file.filename;
      a.click();
      URL.revokeObjectURL(url);
    },
    onError: () => {},
  });
  const s = record.summary;
  const report = record.report;
  const rows: [string, string][] = [
    ["开始时间", s.startTimeBeijing ?? "—"],
    ["UTC 时间", s.startTimeUtc ?? "—"],
    ...(s.localOffsetNote ? [["时区口径", s.localOffsetNote] as [string, string]] : []),
    ["距离 / 计时 / 总时长", `${num(s.distanceKm, " km")} / ${fmtDuration(s.timerSec)} / ${fmtDuration(s.elapsedSec)}`],
    ["均速 / 最高速", `${num(s.avgSpeedKmh, " km/h")} / ${num(s.maxSpeedKmh, " km/h")}`],
    ["爬升 / 下降", `${num(s.ascentM, " m")} / ${num(s.descentM, " m")}`],
    ["平均 / 最高心率", `${num(s.avgHr, " bpm")} / ${num(s.maxHr, " bpm")}`],
    ["平均 / 最高功率", `${num(s.avgPower, " W")} / ${num(s.maxPower, " W")}`],
    ["平均踏频", num(s.avgCadence, " rpm")],
    ["逐秒记录 / 圈数", `${s.recordCount} / ${s.lapCount}`],
    [
      "设备名",
      s.deviceNameBefore
        ? s.deviceNameBefore === s.deviceNameAfter
          ? s.deviceNameBefore
          : `${s.deviceNameBefore} → ${s.deviceNameAfter ?? "—"}`
        : "文件未带",
    ],
    ["厂商编号", String(s.manufacturer ?? "文件未带")],
    ["产品编号", String(s.garminProduct ?? "文件未带")],
    ...(report.gpsCheck
      ? [[
          "GPS 轨迹（硬校验）",
          report.gpsCheck.status === "pass"
            ? `${report.gpsCheck.gpsPointCountBefore} 点逐点一致，最大偏差 0`
            : report.gpsCheck.evidence,
        ] as [string, string]]
      : []),
  ];

  return (
    <div className="mt-2 rounded-[var(--radius)] px-4 py-4" style={{ background: "var(--surface)", border: "1px solid var(--border)" }}>
      <h3 className="text-sm font-bold">活动概要</h3>
      <dl className="mt-2 space-y-1 text-sm">
        {rows.map(([label, value]) => (
          <div key={label} className="flex justify-between gap-3">
            <dt className="shrink-0 text-[var(--dim)]">{label}</dt>
            <dd className="min-w-0 break-words text-right font-mono text-[13px]">{value}</dd>
          </div>
        ))}
      </dl>

      {report.simChanges.length > 0 && (
        <>
          <h3 className="mt-4 text-sm font-bold">历史设备及来源字段变更</h3>
          <ul className="mt-2 space-y-1 text-sm">
            {report.simChanges.map((c, i) => (
              <li key={i} className="break-words font-mono text-[13px]">
                {c.where}：「{c.before}」→「{c.after}」
              </li>
            ))}
          </ul>
        </>
      )}

      {record.repairLog.length > 0 && (
        <>
          <h3 className="mt-4 text-sm font-bold">修复记录</h3>
          <ul className="mt-2 space-y-1 text-sm">
            {record.repairLog.map((entry, i) => (
              <li key={i}>
                <span className="text-[var(--dim)]">
                  {new Date(entry.at).toLocaleString("zh-CN", { hour12: false })}
                </span>{" "}
                {isAutoMisuseEntry(entry) ? (
                  <span className="font-bold" style={{ color: "var(--warn)" }}>
                    自动修复误用（升级前高置信自动修复误应用中置信可选项，非你勾选）：
                  </span>
                ) : null}
                {entry.summary}
              </li>
            ))}
          </ul>
        </>
      )}

      <p className="mt-4 text-xs text-[var(--dim)]">
        原文件 {record.originalFilename}（{(record.fileSize / 1024).toFixed(0)} KB）保留不动；当前版本{" "}
        {record.correctedFilename}
        {record.version > 1 ? `（修复版 v${record.version}）` : ""}，
        设备和来源字段保留原样。数据修复后重算 CRC 并重新解析校验，修复前版本保留可撤销。
        {" "}
        <button
          type="button"
          aria-label="下载原文件"
          className="underline"
          disabled={downloadOriginal.isPending}
          onClick={() => downloadOriginal.mutate()}
        >
          {downloadOriginal.isPending ? "下载中…" : "下载原文件"}
        </button>
      </p>
    </div>
  );
}
