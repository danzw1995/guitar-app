import { Fragment, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import {
  addDays,
  dateKeyOf,
  dayNumberOf,
  DRILLS,
  FEELS,
  hardestTally,
  heatmapOf,
  isValidDateKey,
  lastNDays,
  practiceStats,
  PROGRESSIONS,
  segmentPaceOf,
  segmentSeriesOf,
  minutesInDays,
  SONGS,
  sparklineOf,
  stageOf,
  streakOf,
  summarizeProgress,
  THEORY_LEVEL_IDS,
  weekdayIndex,
  weekSummaryOf,
  goalProgress,
  weekPace,
  weekReportOf,
  weekStreak,
  mondayOf,
  type EarKind,
} from "@guitar/core";
import { LEVELS, LEVEL_IDS, MAX_TOTAL_STARS } from "../lib/levels";
import { loadChords, loadDaily, loadEar, loadGoals, loadPauses, loadPractice, loadProgress, loadRhythm, loadSettings, loadSkips, removePause, saveGoals, savePauses, saveSettings, skipsOf, type DailyMap, type SegPoint } from "../lib/storage";
import {
  dropSegment,
  restoreSegment,
  snapshotRecord,
  unmuteSegment,
  visibleSegHistory,
  writeRecord,
  type DroppedSegment,
} from "../lib/segments";
import { bestRun, compareRunOf, downloadAudio, downloadDataUrl, downloadText, loadLoops, loadRuns, restoreRuns, runMetaMarkdown, worstClipOf, steadyTrend, steadyWindow, type SteadyRun } from "../lib/steady";
import { addMakeup, loadMakeups, makeupsBetween, setMakeupDone } from "../lib/makeup";
import { decodeWave, waveShapePath } from "../lib/wave";
import { saveTuningAll, saveTuning, parseShiftInput, tunedBeatsOf, tuningEntriesOf, tuningOf } from "../lib/beat-tuning";
import { loadRounds } from "../lib/rounds";
import { JUDGE_LEVEL_LABEL, clearJudgeLevel, loadJudgeLevels, setJudgeLevel } from "../lib/judge-levels";
import { goTo, parseHash } from "../lib/nav";
import { earTrendOf } from "../lib/ear-trend";
import { RHYTHM_GROUPS, RHYTHM_ITEMS, rhythmItemById, rhythmItemsOf } from "../lib/rhythm-index";
import { loadPatterns } from "../lib/patterns";
import { loadExtras } from "../lib/plan";
import { loadSets } from "../lib/plan-sets";
import { fmt, fmtSpan } from "../lib/format";
import {
  loadViews,
  promoteView,
  removeView,
  saveView,
  viewLabel,
  viewShortLabel,
  type StatsView,
} from "../lib/stats-views";
import { degreeName } from "../lib/degrees";
import { useMediaQuery } from "../hooks/useMediaQuery";
import Stars from "../components/Stars";
import BeatRuler from "../components/BeatRuler";
import WaveRuler from "../components/WaveRuler";
import UndoToast from "../components/UndoToast";

/** 统计页：全部来自本机 localStorage，没有账号也没有上报。 */
const WEEKDAYS = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
const WEEK_KIND_LABEL = { practice: "练习页的关卡", follow: "跟练", rhythm: "节奏页的条目" } as const;
/** 「按级数筛」的那一个数字存在哪儿（v0.109.0）：地址栏 + 一个会话级的备份键。 */
const DEGREE_FILTER_KEY = "guitar.stats.degree";
/** 按阶段筛的值（v0.111.0）：和级数一样两头都写，`?s=1`。 */
const STAGE_FILTER_KEY = "guitar.stats.stage";
/** 「单独练过几次」那排（v0.115.0）：`?p=3`。 */
const SPOT_FILTER_KEY = "guitar.stats.spot";
/** 只看某一套组合（v0.119.0）：`?g=早课`。存名字不存 id——记录里是运行时生成的。 */
const SET_FILTER_KEY = "guitar.stats.set";
/** 「卡了几次」那排（v0.123.0）：`?c=2`，只认 2 / 4 两档。 */
const COUNT_FILTER_KEY = "guitar.stats.count";

/** 读「卡了几次」：只认 2 / 4，其余一律当「全部」。 */
function readCountFilter(): 0 | 2 | 4 {
  const value = readFilter("c", COUNT_FILTER_KEY, 2, 4);
  return value === 2 || value === 4 ? value : 0;
}

/** 读「单独练过几次」：只认 1 / 3，其余一律当「全部」。 */
function readSpotFilter(): 0 | 1 | 3 {
  const value = readFilter("p", SPOT_FILTER_KEY, 1, 3);
  return value === 1 || value === 3 ? value : 0;
}

/** 读「只看这套」：地址栏 `?g=` 优先，否则读这次会话留下的。 */
function readSetFilter(): string | null {
  const clean = (raw: string | null | undefined): string | null => {
    const text = (raw ?? "").trim().slice(0, 12);
    return text ? text : null;
  };
  return (
    clean(parseHash(window.location.hash)?.query.g) ??
    clean(window.sessionStorage.getItem(SET_FILTER_KEY))
  );
}

/** 读筛选：地址栏 `#stats?d=5&s=1` 优先（刷新 / 分享都还在），否则读这次会话留下的数。 */
function readFilter(param: string, sessionKey: string, min: number, max: number): number | null {
  // 注意不能直接 Number(...)：阶段的最小值是 0，而 Number("") === 0，
  // 「没存过」会被读成「按第 1 阶段筛」，点一下那个 chip 反而把筛选关掉（v0.111.0 踩过）。
  const pick = (raw: string | null | undefined): number | null => {
    if (raw === null || raw === undefined || raw.trim() === "") return null;
    const value = Number(raw);
    return Number.isInteger(value) && value >= min && value <= max ? value : null;
  };
  return pick(parseHash(window.location.hash)?.query[param]) ?? pick(window.sessionStorage.getItem(sessionKey));
}

/**
 * 写筛选（v0.109.0 / v0.111.0 加了阶段）。
 *
 * 地址栏用 `replaceState`：点 chip 不该往历史里塞一条记录（后退键会变成一步步退筛选）。
 * 地址栏不是统计页时（说明用户已经在别的页面）就不动它，只更新 sessionStorage——
 * 从练习页点回「统计」时 Tab 会把 hash 换成 `#stats`，那时靠这两个数还原。
 */
function saveFilters(
  degree: number | null,
  stage: number | null,
  spot: 0 | 1 | 3 = 0,
  set: string | null = null,
  count: 0 | 2 | 4 = 0,
): void {
  if (degree === null) window.sessionStorage.removeItem(DEGREE_FILTER_KEY);
  else window.sessionStorage.setItem(DEGREE_FILTER_KEY, String(degree));
  if (stage === null) window.sessionStorage.removeItem(STAGE_FILTER_KEY);
  else window.sessionStorage.setItem(STAGE_FILTER_KEY, String(stage));
  if (spot === 0) window.sessionStorage.removeItem(SPOT_FILTER_KEY);
  else window.sessionStorage.setItem(SPOT_FILTER_KEY, String(spot));
  if (set) window.sessionStorage.setItem(SET_FILTER_KEY, set);
  else window.sessionStorage.removeItem(SET_FILTER_KEY);
  if (count === 0) window.sessionStorage.removeItem(COUNT_FILTER_KEY);
  else window.sessionStorage.setItem(COUNT_FILTER_KEY, String(count));

  const route = parseHash(window.location.hash);
  if (!route || route.tab !== "stats") return;
  const query = { ...route.query };
  if (degree === null) delete query.d;
  else query.d = String(degree);
  if (stage === null) delete query.s;
  else query.s = String(stage);
  if (spot === 0) delete query.p;
  else query.p = String(spot);
  if (set) query.g = set;
  else delete query.g;
  if (count === 0) delete query.c;
  else query.c = String(count);
  const search = new URLSearchParams(query).toString();
  const next = `#stats${route.target ? `/${route.target}` : ""}${search ? `?${search}` : ""}`;
  if (window.location.hash !== next) window.history.replaceState(null, "", next);
}

const EAR_KINDS: { id: EarKind; label: string }[] = [
  { id: "position", label: "听音辨位" },
  { id: "interval", label: "音程判断" },
  { id: "degree", label: "级数判断" },
  { id: "progression", label: "级数走向" },
  { id: "quality", label: "和弦性质" },
];
/** 一轮听辨有几题（和扒谱页的 `ROUND` 保持一致）。 */
const EAR_ROUND = 8;

/** 循环轮数的折线（v0.157.0）：横轴是最近几次、越高说明那次转的轮数越多 */
function loopSparkPath(rounds: number[]): string {
  const values = rounds.slice(-6);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  return values
    .map((value, index) => {
      const x = 4 + (index * 72) / Math.max(1, values.length - 1);
      const y = 20 - ((value - min) / span) * 14;
      return `${index === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`;
    })
    .join(" ");
}

export default function Stats() {
  const progress = loadProgress();
  const daily = loadDaily() as DailyMap;
  const practiceLog = loadPractice();
  const practice = practiceStats(practiceLog, dateKeyOf(new Date()));
  const today = dateKeyOf(new Date());
  // 这一周 vs 上周同期（周一起算，core 的 weekSummaryOf）
  const weekStats = weekSummaryOf(practiceLog, today);
  // 周报：这周练了几天、最勤哪天、哪块落下了（只读练习日志）
  const weekReport = weekReportOf(practiceLog, today);
  // 每周目标：存在设置里，0 = 不设（进度条不出现）
  const [goal, setGoal] = useState(() => loadSettings().weeklyGoal);
  const goalState = goalProgress(weekStats.minutes, goal);
  const pace = weekPace(weekStats, today, goal);
  // 每周目标的历史（周一 → 分钟）：改目标不重判过去几周，连续达成才数得对
  const [goalLog, setGoalLog] = useState(() => loadGoals());
  const goalStreak = weekStreak(practiceLog, goalLog, today);
  const setGoalTo = (minutes: number) => {
    saveSettings({ ...loadSettings(), weeklyGoal: minutes });
    setGoal(minutes);
    const next = { ...goalLog };
    const week = mondayOf(today);
    if (minutes > 0) next[week] = minutes;
    else delete next[week];
    saveGoals(next);
    setGoalLog(next);
  };
  // 热力图：宽屏放一整年（52 周），中等屏幕半年，手机上 18 周，免得横向塞不下
  const narrow = useMediaQuery("(max-width: 900px)");
  const wide = useMediaQuery("(min-width: 1100px)");
  const heat = heatmapOf(practiceLog, today, narrow ? 18 : wide ? 52 : 26);

  // 点热力图里的一格 → 展开那天练了什么。键盘用方向键在格子间走（左右一周、上下一天）。
  const drillNames = useMemo(() => new Map(DRILLS.map((drill) => [drill.id, drill.name])), []);

  // 跳过表：「今天跳过的」与「最近一周最常跳过的」（表里本来就只留 7 天）
  const skips = loadSkips(today);
  /** 和弦谱跟练的 id 是 `seq:C-Am-G`（v0.89.0），不是节奏页的条目，得自己翻译一下。 */
  const nameOf = (id: string) =>
    id.startsWith("seq:")
      ? `和弦谱 ${id.slice(4).split("-").join("–")}`
      : (drillNames.get(id.replace(/^p:/, "")) ?? rhythmItemById(id)?.label ?? id);
  const skipName = nameOf;

  /** 「我存的进行」的 id 是 `pattern-…`，名字存在 `guitar.patterns.v1` 里，不在节奏页的条目表里。 */
  const patternNames = useMemo(() => new Map(loadPatterns().map((item) => [item.id, item.title])), []);
  const titleOf = (id: string) => rhythm[id]?.title ?? patternNames.get(id) ?? nameOf(id);

  /**
   * 点「最卡的地方」里的一条 → 跳回那一段（v0.102.0）。
   *
   * 三种来源各回各的家：和弦谱跟练回扒谱页、我存的进行回节奏页那张卡、
   * 练习页的关卡回练习库那条；剩下的（我的谱、节奏页条目）回节奏页顶上。
   */
  const jumpTo = (id: string) => {
    if (id.startsWith("seq:")) {
      goTo("ear", "chord-listen");
      return;
    }
    if (id.startsWith("pattern-")) {
      goTo("rhythm", id);
      return;
    }
    if (DRILLS.some((drill) => drill.id === id.replace(/^p:/, ""))) {
      goTo("practice", `drill-${id.replace(/^p:/, "")}`);
      return;
    }
    goTo("rhythm");
  };
  const todaySkips = [...skipsOf(skips, today)];
  const skipCounts = new Map<string, number>();
  for (const ids of Object.values(skips)) {
    for (const id of ids) skipCounts.set(id, (skipCounts.get(id) ?? 0) + 1);
  }
  const topSkips = [...skipCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);

  // 压后表：「这一周先不练」的那几条，按回来的日子排；点「恢复」立刻放回来
  const [pauses, setPauses] = useState(() => loadPauses(today));
  const pausedItems = Object.entries(pauses)
    .filter(([, until]) => until >= today)
    .sort((a, b) => a[1].localeCompare(b[1]));
  const resume = (id: string) => {
    const next = removePause(pauses, id);
    savePauses(next);
    setPauses(next);
  };
  const [day, setDay] = useState<string | null>(null);
  const [cursor, setCursor] = useState<number | null>(null);
  const gridRef = useRef<HTMLDivElement | null>(null);
  const todayIndex = heat.weeks.length * 7 - 7 + weekdayIndex(today);
  const activeIndex = Math.min(cursor ?? todayIndex, heat.weeks.length * 7 - 1);
  const dayLog = day ? practiceLog[day] : undefined;

  useEffect(() => {
    if (cursor === null) return;
    gridRef.current
      ?.querySelector<HTMLButtonElement>(`[data-heat-index="${cursor}"]`)
      ?.focus();
  }, [cursor]);

  const moveCursor = (delta: number) => {
    const from = cursor ?? todayIndex;
    setCursor(Math.max(0, Math.min(todayIndex, from + delta)));
  };

  const onGridKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const delta =
      event.key === "ArrowLeft"
        ? -7
        : event.key === "ArrowRight"
          ? 7
          : event.key === "ArrowUp"
            ? -1
            : event.key === "ArrowDown"
              ? 1
              : 0;
    if (delta !== 0) {
      event.preventDefault();
      moveCursor(delta);
      return;
    }
    if (event.key === "Home") {
      event.preventDefault();
      setCursor(0);
    } else if (event.key === "End") {
      event.preventDefault();
      setCursor(todayIndex);
    }
  };

  // 节奏页的跟练成绩：每条练习最快练到多少 BPM、练过几次、上次是哪天。
  // 练习页的跟练用 `p:` 前缀存在同一张表里，这里只数节奏页那 103 条。
  // v0.194.0：划掉一段之后要重读一遍存储（`segBump`），这一块才跟着少一行。
  const [segBump, setSegBump] = useState(0);
  /** 划掉的那一段（v0.194.0）：撤销要把整条记录原样放回去，所以存整个 DroppedSegment。 */
  const [segUndo, setSegUndo] = useState<DroppedSegment | null>(null);
  /** 恢复错了能退回（v0.198.0）：恢复前那条记录整条留着，撤销时原样写回。 */
  const [restoreUndo, setRestoreUndo] = useState<{
    songId: string;
    title: string;
    from: number;
    to: number;
    record: ReturnType<typeof snapshotRecord>;
  } | null>(null);
  const rhythm = useMemo(() => loadRhythm(), [segBump]);
  const rhythmItems = Object.entries(rhythm).filter(([id]) => !id.startsWith("p:"));
  // 只跟「稳不稳」进来过的那条也会留记录（v0.142.0），没跟练过就不算一条
  const practiceFollows = Object.keys(rhythm).filter(
    (id) => id.startsWith("p:") && ((rhythm[id]?.sessions ?? 0) > 0 || (rhythm[id]?.bestBpm ?? 0) > 0),
  );
  const rhythmMinutes = Math.round(rhythmItems.reduce((sum, [, item]) => sum + item.minutes, 0));
  const rhythmSessions = rhythmItems.reduce((sum, [, item]) => sum + item.sessions, 0);
  const topRhythm = rhythmItems
    .map(([id, item]) => ({ id, ...item }))
    .sort((a, b) => b.bestBpm - a.bestBpm || b.sessions - a.sessions)
    .slice(0, 5);

  // 曲目（v0.176.0）：六首各自旋律 / 伴奏的最高速度。曲目页不另开键，
  // 所以这里直接从 `guitar.rhythm.v1` 的 `song-<id>-melody` / `-strum` 读。
  // v0.179.0：整首连弹（`-run`）也算进「这一首」的速度与次数，并标出各条用的判稳档位。
  const [judgeBump, setJudgeBump] = useState(0);
  const [judgeHint, setJudgeHint] = useState("");
  /** 曲目列表按走通次数排（v0.184.0）：默认按练过的时间/速度，点一下换成「走通多的在前」。 */
  const [songSortRan, setSongSortRan] = useState(false);
  /** 点了哪一首的走通折线（v0.185.0）：展开那几次的日期、速度、稳度。 */
  const [wholePickId, setWholePickId] = useState<string | null>(null);
  /** 点明细里「判过稳」那格，只看量过的几次（v0.188.0）。 */
  /** 「只看判过稳」——跨曲目的全局筛子（v0.189.0）；点任意一枚「判过稳」或上面的 chip 都能切。 */
  const [judgeOnly, setJudgeOnly] = useState(() => loadSettings().songJudgeOnly);
  /** 长按最稳那枚圈，摊开那一天的判稳细节（v0.188.0）。 */
  const [bestNote, setBestNote] = useState<{ songId: string; text: string } | null>(null);
  const bestHoldRef = useRef<{ timer: number | null; fired: boolean }>({ timer: null, fired: false });
  // 长按摊开的那行说明点别处就收（v0.189.0）
  useEffect(() => {
    if (bestNote === null) return;
    const dismiss = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Element && target.closest(".whole-best-hit, .whole-best-note")) return;
      setBestNote(null);
    };
    document.addEventListener("pointerdown", dismiss, true);
    return () => document.removeEventListener("pointerdown", dismiss, true);
  }, [bestNote]);
  const judgeLevels = useMemo(() => loadJudgeLevels(), [judgeBump]);
  /**
   * 点一下那颗小标签换一档（v0.180.0）：默认 → 宽松 → 标准 → 严格 → 默认。
   *
   * 统计页是被问「这一条为什么判得松/严」的地方，改档位要能就地改，
   * 不用再回曲目页点进跟练面板。
   */
  const cycleJudge = (id: string): void => {
    const order: ("wide" | "normal" | "tight")[] = ["wide", "normal", "tight"];
    const current = judgeLevels[id];
    const index = current === undefined ? -1 : order.indexOf(current);
    const next = order[index + 1];
    if (next === undefined) clearJudgeLevel(id);
    else setJudgeLevel(id, next);
    setJudgeBump((value) => value + 1);
    // 改完说一句（v0.181.0）：光换个药丸看不出「下一次判稳会变」
    setJudgeHint(
      next === undefined
        ? "这一条回到默认档位：下一遍判稳按「标准」算。"
        : `下一遍跟练会按「${JUDGE_LEVEL_LABEL[next]}」判这一条。`,
    );
  };
  const songRows = SONGS.map((song) => {
    const melodyId = `${song.id}-melody`;
    const strumId = `${song.id}-strum`;
    const runId = `${song.id}-run`;
    const melody = rhythm[melodyId];
    const strum = rhythm[strumId];
    const run = rhythm[runId];
    const best = Math.max(melody?.bestBpm ?? 0, strum?.bestBpm ?? 0, run?.bestBpm ?? 0);
    const sessions = (melody?.sessions ?? 0) + (strum?.sessions ?? 0) + (run?.sessions ?? 0);
    const lastAt =
      [melody?.lastAt ?? "", strum?.lastAt ?? "", run?.lastAt ?? ""].sort().slice(-1)[0] ?? "";
    return {
      song,
      melodyBest: melody?.bestBpm ?? 0,
      strumBest: strum?.bestBpm ?? 0,
      runBest: run?.bestBpm ?? 0,
      melodyJudge: judgeLevels[melodyId] ?? null,
      strumJudge: judgeLevels[strumId] ?? null,
      runJudge: judgeLevels[runId] ?? null,
      wholeRuns: run?.wholeRuns ?? 0,
      // 走通那几遍最近一次的速度（v0.183.0）：卡片上「走通最多 · 最近 90 BPM」读它
      wholeLastBpm: run?.wholeHistory?.slice(-1)[0]?.bpm ?? 0,
      wholeHistory: run?.wholeHistory ?? [],
      runSteady: run?.steadyHistory ?? [],
      runSeg: run?.seg,
      /** 圈着练过的每一段（v0.192.0），带练过几次（v0.193.0）。划掉过的不进列表（v0.195.0）。 */
      segHistory: visibleSegHistory(run),
      /** 划掉的段（v0.196.0）：统计页给一个「恢复」入口，不用非得抓住撤销提示条。 */
      muteSegs: run?.muteSegs ?? [],
      /** 这一首每天练了多久（v0.195.0）：分组小标题算「这周练了多少分钟」。 */
      days: run?.days ?? [],
      /** 上次停在第几小节（v0.211.0）：补账里「没走完」的那几笔可以直接说。 */
      lastBar: run?.lastBar,
      best,
      sessions,
      lastAt,
    };
  });
  const songPracticed = songRows.filter((row) => row.best > 0 || row.sessions > 0);
  /** 走通次数最多的那一首（v0.182.0）：安慰一下「走通过几遍」这件事本身。 */
  const songTopWhole = [...songRows].sort((a, b) => b.wholeRuns - a.wholeRuns)[0];
  /** 走通次数 ≥2 的曲目才画曲线（v0.184.0）：一个点看不出走势。 */
  const wholeCurves = songRows
    .filter((row) => row.wholeHistory.length >= 2)
    .sort((a, b) => b.wholeHistory.length - a.wholeHistory.length)
    .slice(0, 4);
  /** 判过稳的曲子有几首（v0.189.0）：没有的话「只看判过稳」这枚 chip 不显示。
   *  v0.191.0 起跟曲目页同一套口径：判过稳还得**走完整首**才算，两边数字才对得上。 */
  const judgeOnlyCount = songRows.filter((row) => row.runSteady.length > 0 && row.wholeRuns > 0).length;
  const shownWholeCurves = judgeOnly
    ? wholeCurves.filter((row) => row.runSteady.length > 0 && row.wholeRuns > 0)
    : wholeCurves;
  /** 行内要画哪几个点：全局筛子开着时只留判过稳的那几次（v0.189.0）。 */
  const pointsOf = (row: (typeof shownWholeCurves)[number]) =>
    judgeOnly
      ? row.wholeHistory.filter((point) => row.runSteady.some((item) => item.date === point.date))
      : row.wholeHistory;
  const songTop = [...songPracticed].sort((a, b) => b.best - a.best || b.sessions - a.sessions);
  const shownSongRows = songSortRan
    ? [...songTop].sort((a, b) => b.wholeRuns - a.wholeRuns || b.best - a.best)
    : songTop;
  /**
   * 最常圈着练的几段（v0.193.0）：按次数排，一样多取更近的。
   * v0.194.0：按曲目分组——六首混在一起，看不出「哪一首的哪一段」最该练；
   * 每组最多三段、最多五首，免得这一块比整页还长。
   * v0.195.0：每组写「这周练了多久」，每段给一条逐次速度的小折线。
   */
  const weekStart = addDays(today, -6);
  // 这周补了几首（v0.203.0）：从「没练的那天」点进去练整首，记的是一笔账，不算练习分钟
  // v0.204.0：点开看补的是哪几首；没走完的还能接着补
  const [makeupBump, setMakeupBump] = useState(0);
  const [openMakeups, setOpenMakeups] = useState(false);
  const weekMakeups = useMemo(
    () => makeupsBetween(loadMakeups(), weekStart, today).slice().reverse(),
    [makeupBump, weekStart, today],
  );
  const makeupCount = weekMakeups.length;
  const makeupLeft = weekMakeups.filter((item) => item.done !== true).length;
  // 点小结里那句「补完 K 首」只看没补完的那几天（v0.207.0）——补账不是清单，
  // 缺的那几笔才要催
  const [onlyMakeupLeft, setOnlyMakeupLeft] = useState(false);
  const shownMakeups = onlyMakeupLeft
    ? weekMakeups.filter((item) => item.done !== true)
    : weekMakeups;
  // 本周最该补的一天（v0.208.0）：这七天里过去、且一分钟都没记的最早那天；
  // 补哪首挑最近练得最多的那首，练熟了再换
  const weekDates = Array.from({ length: 7 }, (_, index) => addDays(weekStart, index));
  const weekGap =
    weekDates.find((date) => date <= today && (practiceLog[date]?.minutes ?? 0) <= 0) ?? null;
  const gapSong =
    [...songRows].sort((a, b) => b.sessions - a.sessions)[0]?.song ?? SONGS[0];
  const makeupDone = makeupCount - makeupLeft;
  // 补账按「天」数（v0.209.0）：一天补两首也只算一天，跟热力图那边的口径一致
  const makeupDays = new Set(weekMakeups.map((item) => item.date)).size;
  const songSegGroups = songRows
    .map((row) => {
      const rows = [...row.segHistory]
        .sort((a, b) => (b.times ?? 1) - (a.times ?? 1) || b.at.localeCompare(a.at))
        .slice(0, 3)
        .map((seg) => {
          // 这一段逐次的速度（v0.195.0）：两个点以上才画得出折线
          const series = segmentSeriesOf(row.runSteady, seg.from, seg.to);
          return {
            seg,
            pace: segmentPaceOf(row.runSteady, seg.from, seg.to),
            series,
            // 这一段里最快的那一遍（v0.198.0）：跟走通速度曲线一样画一枚蓝色方块
            fastRun: series.reduce<{ date: string; bpm: number } | null>(
              (fast, item) => (fast === null || item.bpm >= fast.bpm ? item : fast),
              null,
            ),
            // 这一段里最稳的那一遍（v0.197.0）：跟走通速度曲线一样画一枚空心圈
            bestStdev:
              row.runSteady
                .filter((item) => item.fromBar === seg.from && item.toBar === seg.to)
                .reduce<{ date: string; stdevMs: number } | null>(
                  (best, item) =>
                    best === null || item.stdevMs < best.stdevMs
                      ? { date: item.date, stdevMs: item.stdevMs }
                      : best,
                  null,
                ),
            // 这一段逐次的判稳记录（v0.203.0）：点「N 次」列出来，看是哪几天、多稳
            runs: row.runSteady
              .filter((item) => item.fromBar === seg.from && item.toBar === seg.to)
              .slice()
              .sort((a, b) => a.date.localeCompare(b.date)),
          };
        });
      const total = row.segHistory.reduce((sum, seg) => sum + (seg.times ?? 1), 0);
      // 这一首最近七天练了多久（v0.195.0）：只在练过的日子上累加
      const week = minutesInDays(row.days, weekStart, today);
      // 点开「这周 X 分钟」看的那几条（v0.196.0）；没练的日子也列出来（v0.201.0），看得出断了哪几天
      const weekDays = Array.from({ length: 7 }, (_, index) => addDays(weekStart, index)).map(
        (date) => {
          const dayPoint = row.days.find((item) => item.date === date);
          const minutes = dayPoint?.minutes ?? 0;
          // 那天最快的一条（v0.198.0）：点「圈回」直接按它那一段走，不用先去热力图看
          const sameDay = row.runSteady.filter((point) => point.date === date);
          const fastest = sameDay.reduce<{ bpm: number; from?: number; to?: number } | null>(
            (fast, point) =>
              fast === null || point.bpm >= fast.bpm
                ? { bpm: point.bpm, from: point.fromBar, to: point.toBar }
                : fast,
            null,
          );
          // 那天跑的是哪一段（v0.198.0）：有区间就照那段圈；没区间说明那天走的是整首，
          // 就按整首带着速度进去（v0.200.0：不再借「最常练」那段，否则区间和速度对不上）
          const hasRange =
            fastest !== null &&
            typeof fastest.from === "number" &&
            typeof fastest.to === "number" &&
            fastest.from <= fastest.to;
          const fallback = row.segHistory[0];
          const range = hasRange
            ? { from: fastest.from as number, to: fastest.to as number }
            : fastest !== null
              ? undefined
              : fallback === undefined
                ? undefined
                : { from: fallback.from, to: fallback.to };
          return {
            date,
            minutes,
            fastest,
            range,
            whole: fastest !== null && !hasRange,
            // 没练的日子（v0.201.0）：灰着列出来，但点不进去也不给「圈回」
            rest: minutes <= 0 && fastest === null,
          };
        },
      );
      return { song: row.song, rows, total, week, weekDays };
    })
    .filter((group) => group.rows.length > 0)
    .sort((a, b) => b.total - a.total || b.rows[0].seg.at.localeCompare(a.rows[0].seg.at))
    .slice(0, 5);

  /** 「这周练了多久」点开看每天（v0.196.0）：一次只开一首，不然页面更长。 */
  const [openWeek, setOpenWeek] = useState<string | null>(null);
  /** 刚恢复的那一段（v0.197.0）：标一下「刚恢复」，六秒后自己消失。 */
  const [justRestored, setJustRestored] = useState<string | null>(null);
  /** 只画一种标记（v0.201.0）：「both」两个都画；「best」只画空心圈；「fast」只画蓝方块。 */
  const [markFilter, setMarkFilter] = useState<"both" | "best" | "fast">(
    // 记住上次选的那种（v0.202.0）：每次进来都要重挑就太烦了
    () => loadSettings().segMark,
  );
  /** 点开哪一段的逐次记录（v0.203.0）：一次只开一段，不然行之间全是列表。 */
  const [openRuns, setOpenRuns] = useState<string | null>(null);
  // 点「最慢一遍」展开那一遍的逐拍（v0.209.0）：判稳时存过 offsets 才有，
  // 这些数据一直在 guitar.steady.v1 里，只是以前没人看
  const [openBeats, setOpenBeats] = useState<string | null>(null);
  /** 切图例并写回设置（v0.202.0）：再点一次同一枚就回到两个都画。 */
  const toggleMark = (which: "best" | "fast"): void => {
    const next: "both" | "best" | "fast" = markFilter === which ? "both" : which;
    setMarkFilter(next);
    saveSettings({ ...loadSettings(), segMark: next });
  };
  useEffect(() => {
    if (justRestored === null) return;
    const timer = window.setTimeout(() => setJustRestored(null), 6000);
    return () => window.clearTimeout(timer);
  }, [justRestored]);
  /** 划掉的段（v0.196.0）：撤销提示条会消失，这里给一个长期在的「恢复」入口。 */
  const mutedSegRows = songRows
    .flatMap((row) => row.muteSegs.map((seg) => ({ song: row.song, seg })))
    .slice(0, 8);
  /** 折线上点一下听那一遍（v0.196.0）：判稳时勾过「录下来」的才有音频。 */
  const [segAudioNote, setSegAudioNote] = useState<string | null>(null);
  const segAudioRef = useRef<HTMLAudioElement | null>(null);
  /** 每次点折线换一个号（v0.196.0）：上一遍的 play/ended 回调晚到时别改掉这一遍的文案。 */
  const segAudioToken = useRef(0);
  /** 正在循环的那一拍（v0.211.0）：键是 `${song.id}-${date}`，切面板时一起停。 */
  const [beatLoop, setBeatLoop] = useState<{ key: string; beat: number } | null>(null);
  const beatLoopRef = useRef<HTMLAudioElement | null>(null);
  // 循环时把这一拍的波形放大（v0.212.0）：光有药丸高亮看不出来这一拍是抢是拖
  // v0.213.0：再把「这一拍该落的位置」和「你实际落的位置」画上去
  const [beatWave, setBeatWave] = useState<{
    key: string;
    path: string;
    /** 「该落」那根线的原始像素位（未调过目标偏移） */
    gridBase: number;
    /** 「实际落」那根线；没有逐拍数据时是 null */
    hitBase: number | null;
    /** 每秒多少像素：拖线时把毫秒换算回像素 */
    scale: number;
    /** 调过之后存哪天的哪一拍（v0.214.0） */
    run: { date: string; bpm: number; beat: number };
    shiftMs: number;
    tolMs: number;
  } | null>(null);
  const [beatPlayhead, setBeatPlayhead] = useState(0);
  /** 「整套都挪」之后的回执（v0.215.0）：一句话，换拍就清掉 */
  const [beatTuneNote, setBeatTuneNote] = useState<string | null>(null);
  /** 「这周」里点开的「调过 N 拍」（v0.216.0）：一列展开看改的是哪几拍。 */
  const [tunedDay, setTunedDay] = useState<string | null>(null);
  /** 整套挪的精确输入（v0.216.0）：拖是粗调，这里填毫秒。 */
  const [beatExact, setBeatExact] = useState("0");
  const loopWindowRef = useRef<{ start: number; end: number } | null>(null);
  /** 上一次循环过的那一拍（v0.213.0）：空格停掉之后再按一下，从同一拍接着循环。 */
  const lastBeatRef = useRef<{
    key: string;
    title: string;
    date: string;
    bpm: number;
    beatIndex: number;
    /** 这一遍有几拍（v0.214.0）：[ ] 换拍时要知道边界 */
    beatCount: number;
  } | null>(null);
  const stopBeatLoop = (): void => {
    beatLoopRef.current?.pause();
    beatLoopRef.current = null;
    loopWindowRef.current = null;
    setBeatLoop(null);
  };
  // 循环时跟一根竖线（v0.212.0）：波形放大以后要能看出这一拍走到哪儿了
  useEffect(() => {
    if (beatLoop === null) {
      setBeatPlayhead(0);
      return;
    }
    let frame = 0;
    const tick = (): void => {
      const audio = beatLoopRef.current;
      const range = loopWindowRef.current;
      if (audio !== null && range !== null) {
        const span = Math.max(0.001, range.end - range.start);
        const ratio = (audio.currentTime - range.start) / span;
        setBeatPlayhead(Math.min(1, Math.max(0, ratio)));
      }
      frame = window.requestAnimationFrame(tick);
    };
    frame = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(frame);
  }, [beatLoop]);
  // 空格开始/停循环（v0.213.0）：跟跟练面板一套手感；焦点在输入框/按钮上时不动
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent): void => {
      const modifiable = event.ctrlKey || event.metaKey || event.altKey;
      const target = event.target as HTMLElement | null;
      const inField =
        target !== null &&
        target.closest("input, select, textarea, button, a, [contenteditable='true']") !== null;
      // [ ] 换拍（v0.214.0）：循环着的时候不用回面板点药丸
      const step =
        event.code === "BracketLeft" || event.code === "ArrowLeft"
          ? -1
          : event.code === "BracketRight" || event.code === "ArrowRight"
            ? 1
            : 0;
      if (step !== 0 && beatLoop !== null && !modifiable && !inField) {
        const last = lastBeatRef.current;
        if (last === null || last.beatCount < 2) return;
        event.preventDefault();
        const next = Math.min(last.beatCount - 1, Math.max(0, beatLoop.beat + step));
        if (next === beatLoop.beat) return;
        stopBeatLoop();
        toggleBeatLoop(last.key, last.title, last.date, last.bpm, next);
        return;
      }
      if (event.code !== "Space" || modifiable) return;
      if (inField) return;
      if (beatLoop !== null) {
        event.preventDefault();
        stopBeatLoop();
        return;
      }
      const last = lastBeatRef.current;
      if (last === null) return;
      event.preventDefault();
      toggleBeatLoop(last.key, last.title, last.date, last.bpm, last.beatIndex);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // stopBeatLoop / toggleBeatLoop 都是每次渲染重建的普通函数，跟着 beatLoop 走就够
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [beatLoop]);
  useEffect(
    () => () => {
      segAudioRef.current?.pause();
      beatLoopRef.current?.pause();
    },
    [],
  );
  /** 点某一天跳到那天的练习记录（v0.197.0）：热力图那块能按天展开明细。 */
  const openDay = (date: string): void => {
    setDay(date);
    window.requestAnimationFrame(() => {
      document.getElementById("heat-detail")?.scrollIntoView({ block: "center", behavior: "smooth" });
    });
  };
  /** 折线上点的一点落在第几个（v0.196.0）：64×18 的小图，按横向比例取最近的。 */
  const segmentIndexAt = (count: number, element: SVGSVGElement, clientX: number): number => {
    if (count <= 1) return 0;
    const box = element.getBoundingClientRect();
    const ratio = box.width > 0 ? (clientX - box.left) / box.width : 1;
    return Math.max(0, Math.min(count - 1, Math.round(ratio * (count - 1))));
  };
  /** 放这一段第 index 那一遍的录音（v0.196.0）：没有录音就说清楚为什么。 */
  const playSegmentRun = (
    title: string,
    range: string,
    series: { date: string; bpm: number }[],
    index: number,
  ): void => {
    const point = series[index];
    if (point === undefined) return;
    const token = segAudioToken.current + 1;
    segAudioToken.current = token;
    const run = loadRuns().find(
      (item) => item.date === point.date && Math.round(item.bpm) === point.bpm,
    );
    segAudioRef.current?.pause();
    segAudioRef.current = null;
    if (run?.audio === undefined) {
      setSegAudioNote(
        `「${title} 第 ${range} 小节 · ${point.date.slice(5)}」那一遍没存录音——判稳时在面板里勾上「录下来」才有。`,
      );
      return;
    }
    const audio = new Audio(run.audio);
    segAudioRef.current = audio;
    audio.onended = () => {
      if (segAudioToken.current === token) setSegAudioNote(null);
    };
    setSegAudioNote(`正在放「${title} 第 ${range} 小节 · ${point.date.slice(5)}」那一遍的录音。`);
    void audio.play().catch(() => {
      // 浏览器没让放（自动播放策略、格式不支持）也别留个假的「正在放」
      if (segAudioToken.current !== token) return;
      setSegAudioNote(
        `「${title} 第 ${range} 小节 · ${point.date.slice(5)}」那一遍的录音放不出来——浏览器没让放。`,
      );
    });
  };

  /**
   * 只听这一拍（v0.210.0）：从那一遍的录音里截一小段——前 0.25 秒起，
   * 放一拍多一点。没有录音就直说，别给人一个没声音的按钮。
   */
  const playBeatAudio = (title: string, date: string, bpm: number, beatIndex: number): void => {
    stopBeatLoop();
    const token = segAudioToken.current + 1;
    segAudioToken.current = token;
    const run = loadRuns().find((item) => item.date === date && Math.round(item.bpm) === bpm);
    segAudioRef.current?.pause();
    segAudioRef.current = null;
    const where = `「${title} · ${date.slice(5)}」`;
    if (run?.audio === undefined) {
      setSegAudioNote(`${where}那一遍没存录音——判稳时在面板里勾上「录下来」才有。`);
      return;
    }
    const audio = new Audio(run.audio);
    segAudioRef.current = audio;
    const beatSeconds = 60 / Math.max(40, bpm);
    const start = Math.max(0, beatIndex * beatSeconds - 0.25);
    const stop = window.setTimeout(() => {
      audio.pause();
      if (segAudioToken.current === token) setSegAudioNote(null);
    }, Math.round((beatSeconds + 0.5) * 1000));
    audio.onended = () => {
      window.clearTimeout(stop);
      if (segAudioToken.current === token) setSegAudioNote(null);
    };
    const seek = (): void => {
      try {
        audio.currentTime = start;
      } catch {
        // 元数据还没到时设不了 currentTime：下面的 play 会从头放，不影响判稳数字
      }
    };
    if (audio.readyState >= 1) seek();
    else audio.addEventListener("loadedmetadata", seek, { once: true });
    setSegAudioNote(`${where}正在放第 ${beatIndex + 1} 拍。`);
    void audio.play().catch(() => {
      window.clearTimeout(stop);
      if (segAudioToken.current !== token) return;
      setSegAudioNote(`${where}的录音放不出来——浏览器没让放。`);
    });
  };

  /**
   * 循环那一拍（v0.211.0）：同一拍反复放，手上跟着摆，不用一下一下点。
   * 到结尾就把播放头拨回起点，比 `audio.loop` 精确（loop 会把整段文件循环）。
   */
  const toggleBeatLoop = (
    key: string,
    title: string,
    date: string,
    bpm: number,
    beatIndex: number,
  ): void => {
    const looping = beatLoop?.key === key && beatLoop.beat === beatIndex;
    stopBeatLoop();
    if (looping) return;
    const run = loadRuns().find((item) => item.date === date && Math.round(item.bpm) === bpm);
    const where = `「${title} · ${date.slice(5)}」`;
    if (run?.audio === undefined) {
      setSegAudioNote(`${where}那一遍没存录音——判稳时在面板里勾上「录下来」才有。`);
      return;
    }
    const token = segAudioToken.current + 1;
    segAudioToken.current = token;
    // 取出来存一份：闭包里用 `run.audio` 会丢掉类型收窄（v0.212.0）
    const audioSource = run.audio;
    const audio = new Audio(audioSource);
    const beatSeconds = 60 / Math.max(40, bpm);
    const start = Math.max(0, beatIndex * beatSeconds - 0.25);
    const end = start + beatSeconds + 0.45;
    audio.addEventListener("timeupdate", () => {
      if (audio.currentTime >= end) audio.currentTime = start;
    });
    audio.addEventListener("loadedmetadata", () => {
      audio.currentTime = start;
    }, { once: true });
    beatLoopRef.current = audio;
    audio.play().catch(() => {
      if (segAudioToken.current !== token) return;
      setBeatLoop(null);
      setSegAudioNote(`${where}的录音放不出来——浏览器没让放。`);
    });
    setBeatLoop({ key, beat: beatIndex });
    lastBeatRef.current = { key, title, date, bpm, beatIndex, beatCount: run.offsets?.length ?? 0 };
    setSegAudioNote(`${where}正在循环第 ${beatIndex + 1} 拍。`);
    // 精确输入框跟着这一拍现有的微调走（v0.216.0）：拖完再手输，不该从 0 开始
    setBeatExact(String(tuningOf(date, bpm, beatIndex).shiftMs));
    // 放大这一拍的波形（v0.212.0）：从整段录音的峰值里截这一段再重采样成 110 列
    loopWindowRef.current = { start, end };
    setBeatWave(null);
    void (async () => {
      const wave = await decodeWave(audioSource, 900);
      if (wave === null || segAudioToken.current !== token) return;
      if (wave.seconds <= 0) return;
      const perColumn = wave.seconds / wave.peaks.length;
      const from = Math.max(0, Math.floor(start / perColumn));
      const to = Math.min(wave.peaks.length, Math.ceil(end / perColumn));
      const slice = wave.peaks.slice(from, Math.max(from + 2, to));
      const columns = 110;
      const step = slice.length / columns;
      const resampled = Array.from({ length: columns }, (_, index) => {
        const begin = Math.floor(index * step);
        const finish = Math.max(begin + 1, Math.floor((index + 1) * step));
        let peak = 0;
        for (let cursor = begin; cursor < finish && cursor < slice.length; cursor += 1) {
          peak = Math.max(peak, slice[cursor]);
        }
        return peak;
      });
      if (segAudioToken.current !== token) return;
      // 这一拍该落的位置（正中间那 0.25 秒之后）和你实际落的位置（v0.213.0）
      const span = Math.max(0.001, end - start);
      const offsetMs = run.offsets?.[beatIndex];
      const scale = 220 / span;
      const gridBase = Math.min(218, Math.max(2, (0.25 / span) * 220));
      const hitBase =
        offsetMs === undefined
          ? null
          : Math.min(218, Math.max(2, ((0.25 + offsetMs / 1000) / span) * 220));
      // 手动微调过的目标位置与容差（v0.214.0）：拖过就按拖过的算
      const tuning = tuningOf(date, bpm, beatIndex);
      setBeatWave({
        key,
        path: waveShapePath(resampled),
        gridBase,
        hitBase,
        scale,
        run: { date, bpm, beat: beatIndex },
        shiftMs: tuning.shiftMs,
        tolMs: tuning.tolMs,
      });
    })();
  };

  /**
   * 波形上的两根线能拖（v0.214.0）。
   *
   * 拖「该落」那根改目标位置：录音里这一拍本来就晚一点的时候，按死拍点算会一直判你拖。
   * 拖容差带的边改容差：宽一点，前后多少毫秒以内都算在拍上。
   * 改完按「哪天 + 速度 + 第几拍」存起来，下次循环同一拍还是这个设置。
   */
  const clampX = (value: number): number => Math.min(218, Math.max(2, value));
  const beatWaveRef = useRef(beatWave);
  beatWaveRef.current = beatWave;
  const startTune = (event: React.PointerEvent<SVGRectElement>, kind: "target" | "tol"): void => {
    if (beatWave === null) return;
    const svg = event.currentTarget.ownerSVGElement;
    if (svg === null) return;
    event.preventDefault();
    const move = (moveEvent: PointerEvent): void => {
      const box = svg.getBoundingClientRect();
      if (box.width <= 0) return;
      const x = ((moveEvent.clientX - box.left) / box.width) * 220;
      setBeatWave((current) => {
        if (current === null) return current;
        if (kind === "target") {
          const shiftMs = Math.round(((x - current.gridBase) / current.scale) * 1000);
          return { ...current, shiftMs: Math.max(-300, Math.min(300, shiftMs)) };
        }
        const tolMs = Math.round((Math.abs(x - clampX(current.gridBase + (current.shiftMs / 1000) * current.scale)) / current.scale) * 1000);
        return { ...current, tolMs: Math.max(10, Math.min(300, tolMs)) };
      });
    };
    const finish = (): void => {
      window.removeEventListener("pointermove", move);
      const current = beatWaveRef.current;
      if (current !== null) {
        saveTuning(current.run.date, current.run.bpm, current.run.beat, {
          shiftMs: current.shiftMs,
          tolMs: current.tolMs,
        });
      }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", finish, { once: true });
  };
  /** 这一拍按调过的目标算出来的样子：位置、容差带、早/晚。 */
  const waved = (() => {
    if (beatWave === null) return null;
    const gridX = clampX(beatWave.gridBase + (beatWave.shiftMs / 1000) * beatWave.scale);
    const tolPx = (beatWave.tolMs / 1000) * beatWave.scale;
    const bandLeft = clampX(gridX - tolPx);
    const bandRight = clampX(gridX + tolPx);
    return {
      ...beatWave,
      gridX,
      bandLeft,
      bandWidth: Math.max(2, bandRight - bandLeft),
      late: beatWave.hitBase !== null && beatWave.hitBase > gridX,
    };
  })();
  // 和弦转换：四组进行各自练到多快（`guitar.chords.v1`，v0.59.0 起）
  const chords = loadChords();
  const chordDone = PROGRESSIONS.filter((progression) => chords[progression.id]).length;
  const chordBest = Math.max(0, ...Object.values(chords).map((item) => item.bestBpm));
  const chordMinutes = Math.round(Object.values(chords).reduce((sum, item) => sum + item.minutes, 0));

  // 跟练进步：只有两天以上记录的条目才画得出曲线（练习页的 p: 条目也算）
  const curves = Object.entries(rhythm)
    .map(([id, item]) => ({ id, points: item.history ?? [] }))
    .filter((item) => item.points.length >= 2)
    .sort((a, b) => b.points.length - a.points.length)
    .slice(0, 6);
  // 「今天自己加的」（v0.103.0）：跟练里切出来的一小节、或练习库里手动加的。
  // 它们不进计划的分母，但既然记在同一个 done 表里，就该在这儿看得出练没练。
  const todayExtras = loadExtras(today);
  const todayDoneIds = new Set(practiceLog[today]?.done ?? []);
  const extrasDone = todayExtras.filter((extra) => todayDoneIds.has(extra.id)).length;
  /**
   * 加餐的完成度按阶段拆一行（v0.111.0）。
   *
   * 总数 `1/3` 说明不了「哪一块还欠着」；阶段取 `PlanExtra.stage`（当天有效），
   * 老计划里没这个字段的用名字回查 `DRILLS`，再查不到就归「其他」。
   */
  const extrasByStage = (() => {
    const map = new Map<number | "other", { done: number; total: number }>();
    for (const extra of todayExtras) {
      const stage =
        typeof extra.stage === "number"
          ? extra.stage
          : DRILLS.find((drill) => drill.name === extra.title)?.stage;
      const key = stage === undefined ? "other" : stage;
      const cell = map.get(key) ?? { done: 0, total: 0 };
      cell.total += 1;
      if (todayDoneIds.has(extra.id)) cell.done += 1;
      map.set(key, cell);
    }
    return [...map.entries()]
      .sort((a, b) => {
        if (a[0] === "other") return 1;
        if (b[0] === "other") return -1;
        return a[0] - b[0];
      })
      .map(([stage, cell]) => ({
        stage,
        done: cell.done,
        total: cell.total,
        label: stage === "other" ? "其他" : `第 ${stage + 1} 阶段`,
      }));
  })();

  /**
   * 加餐一共练了多久、分在哪些阶段（v0.107.0）。
   *
   * 分阶段的依据是名字对回练习库（`DRILLS`）：计划表第二天就清空，`PlanExtra.stage` 留不下来；
   * 名字是当初加计划时存下的（v0.104.0 起跟着记录走），对不上练习库的就归「其他」。
   */
  const extraRows = Object.entries(rhythm)
    .filter(([id]) => id.startsWith("p:extra-"))
    .map(([, record]) => ({
      title: record.title ?? "",
      minutes: record.minutes ?? 0,
      stage: DRILLS.find((drill) => drill.name === record.title)?.stage,
    }))
    .filter((row) => row.minutes > 0);
  const extraTotalMinutes = extraRows.reduce((sum, row) => sum + row.minutes, 0);
  const extraByStage = (() => {
    const map = new Map<number | "other", number>();
    for (const row of extraRows) {
      const key = row.stage === undefined ? "other" : row.stage;
      map.set(key, (map.get(key) ?? 0) + row.minutes);
    }
    return [...map.entries()].sort((a, b) => {
      if (a[0] === "other") return 1;
      if (b[0] === "other") return -1;
      return a[0] - b[0];
    });
  })();
  const extraStageLine = extraByStage
    .map(([key, minutes]) => `${key === "other" ? "其他" : `第 ${key + 1} 阶段`} ${minutes} 分钟`)
    .join(" · ");

  /**
   * 加餐按「组合」分组（v0.114.0）：同一套里的条目今天加进来几条、勾了几条。
   *
   * 只算今天确实在计划里的那些（`total` 是加进来的条数，不是这一套存了几条）——
   * 一套里有 6 条、今天只加进来 2 条，写成 1/2 才对；写成 1/6 等于怪用户没加。
   */
  const setProgress = loadSets()
    .map((set) => {
      const inPlan = todayExtras.filter((extra) =>
        set.items.some((item) => item.title === extra.title),
      );
      return {
        name: set.name,
        done: inPlan.filter((extra) => todayDoneIds.has(extra.id)).length,
        total: inPlan.length,
      };
    })
    .filter((row) => row.total > 0);

  // 按级数筛「最卡的条目」（v0.107.0）：null = 全部
  // 筛选状态写进地址栏（`#stats?d=5&s=1`，v0.109.0 起、v0.111.0 加了阶段），另外在 sessionStorage
  // 里留一份——从统计页跳到练习页再点回来时地址栏被 Tab 用 replaceState 换成了 `#stats`，
  // 只靠 hash 会丢；两处都写，回来时先读 hash、退回去读 sessionStorage。
  const [degreeFilter, setDegreeFilter] = useState<number | null>(() =>
    readFilter("d", DEGREE_FILTER_KEY, 1, 7),
  );
  const [stageFilter, setStageFilter] = useState<number | null>(() =>
    readFilter("s", STAGE_FILTER_KEY, 0, 5),
  );
  // 单独练过几次（v0.114.0）：0 = 全部，1 / 3 = 至少那么多次。
  // v0.115.0 起它也算视角的一部分，跟着一起进地址栏（`?p=3`）和 sessionStorage。
  const [spotFilter, setSpotFilter] = useState<0 | 1 | 3>(() => readSpotFilter());
  // 按组合筛（v0.118.0）：点「组合 · 早课」那一行小标题，只看这一套的条目。
  // v0.119.0 起它也进地址栏（`?g=早课`）和视角——既然能存，就该跟着一起存。
  const [setFilter, setSetFilter] = useState<string | null>(() => readSetFilter());
  // 卡了几次（v0.123.0）：0 = 全部，2 / 4 = 至少卡过那么多次。跟「单独练过几次」不是一回事——
  // 那个数是跟练里主动点「只练这一处」的次数，这个是跟练时卡住被记下来的次数。
  const [countFilter, setCountFilter] = useState<0 | 2 | 4>(() => readCountFilter());
  useEffect(() => {
    saveFilters(degreeFilter, stageFilter, spotFilter, setFilter, countFilter);
  }, [degreeFilter, stageFilter, spotFilter, setFilter, countFilter]);
  // 曲线上的某一天（v0.128.0）：点曲线选中一个点，下面多一行那天的日期 / BPM / 跟上次差多少。
  const [curvePoint, setCurvePoint] = useState<{ id: string; index: number } | null>(null);
  // 放宽一档之后有多少条（v0.128.0）：空列表点一下「放宽到 ≥2 次」，得立刻知道现在剩几条。
  // 提示跟着筛选快照走——再动别的筛选就自动失效，不会留下一句过期的话。
  const [relaxNotice, setRelaxNotice] = useState<{ text: string; key: string } | null>(null);
  // 存下的视角（v0.111.0）：把「第 5 级 · 第 1 阶段」这种组合存一排，一键复原
  const [views, setViews] = useState<StatsView[]>(() => loadViews());

  // 最卡的地方（v0.100.0）：跟练时点级数方块单练过的那一小节，按级数归堆。
  // 只看最近 7 天练过的条目——一个月前那条不该影响这周的结论。
  const hardTally = hardestTally(rhythm, addDays(today, -6));
  // 同一份数据按「条目」再排一遍（v0.101.0）：哪一段最卡、卡在哪一小节
  // 最卡的地方按条目排（v0.105.0）：今天计划里的那几条按练习页的顺序排在最前（v0.106.0），
  // 计划和统计页两份列表顺序对得上；剩下的才按「单独练过几次」排。
  const planOrder = new Map(todayExtras.map((extra, index) => [extra.id, index]));
  // 同属一套组合的条目也挨在一起（v0.116.0）：练习页按「组合 · 早课」分组，统计页这里跟着排，
  // 两边的相对顺序才不打架。序号取组合今天第一次出现在计划里的位置。
  // 注意两套键：`setRankById` 给还在计划里的加餐用，`setRankByTitle` 给记录用——
  // 记录的 id 是 `p:extra-…` 运行时生成的，跟计划里的 id 对不上，只能靠标题回查。
  const setRankById = new Map<string, number>();
  const setRankByName = new Map<string, number>();
  const setRankByTitle = new Map<string, number>();
  const setNameByTitle = new Map<string, string>();
  for (const extra of todayExtras) {
    if (!extra.setName) continue;
    if (!setRankByName.has(extra.setName)) setRankByName.set(extra.setName, setRankByName.size);
    const rank = setRankByName.get(extra.setName)!;
    setRankById.set(extra.id, rank);
    if (!setRankByTitle.has(extra.title)) setRankByTitle.set(extra.title, rank);
    if (!setNameByTitle.has(extra.title)) setNameByTitle.set(extra.title, extra.setName);
  }
  // 按阶段筛（v0.110.0）：练习库里的直接按 id 查，加餐 / 跟练里切出来的记录靠 `title` 回查 DRILLS。
  const stageById = new Map(DRILLS.map((drill) => [drill.id, drill.stage]));
  const stageByName = new Map(DRILLS.map((drill) => [drill.name, drill.stage]));
  const hardSorted = Object.entries(rhythm)
    .filter(([, record]) => record.hardest && record.lastAt && record.lastAt >= addDays(today, -6))
    .map(([id, record]) => {
      const bare = id.replace(/^p:/, "");
      return {
        id,
        hardest: record.hardest!,
        order: planOrder.get(bare),
        setRank:
          setRankById.get(bare) ?? (record.title ? setRankByTitle.get(record.title) : undefined),
        setName: record.title ? setNameByTitle.get(record.title) : undefined,
        // 「单独练过几次」（v0.114.0）：跟练里点「只练这一处」的次数合计，和 hardest.count 不是一回事
        spots: (record.spots ?? []).reduce((sum, spot) => sum + spot.times, 0),
        bpm: record.bestBpm ?? 0,
        stage: stageById.get(bare) ?? (record.title ? stageByName.get(record.title) ?? null : null),
      };
    })
    .sort((a, b) => {
      // 先按组合归堆：同一套的条目相邻，组合之间按它们今天进计划的先后
      const setA = a.setRank ?? Number.MAX_SAFE_INTEGER;
      const setB = b.setRank ?? Number.MAX_SAFE_INTEGER;
      if (setA !== setB) return setA - setB;
      if (a.order !== undefined && b.order !== undefined && a.order !== b.order) {
        return a.order - b.order;
      }
      if (a.order !== undefined && b.order === undefined) return -1;
      if (b.order !== undefined && a.order === undefined) return 1;
      // 卡得一样狠的时候，先看练得快的（v0.122.0）：同样的次数，快的说明这一步已经吃透了
      if (b.hardest.count !== a.hardest.count) return b.hardest.count - a.hardest.count;
      return b.bpm - a.bpm;
    });
  const stageOptions = [...new Set(hardSorted.map((item) => item.stage))]
    .filter((stage): stage is number => typeof stage === "number")
    .sort((a, b) => a - b);
  const hardItems = hardSorted
    .filter(
      (item) =>
        (degreeFilter === null || item.hardest.degree === degreeFilter) &&
        (stageFilter === null || item.stage === stageFilter) &&
        (spotFilter === 0 || item.spots >= spotFilter) &&
        (countFilter === 0 || item.hardest.count >= countFilter) &&
        (setFilter === null || item.setName === setFilter),
    )
    .slice(0, 4);
  /** 只看「练过只弹某几小节」的那些（v0.145.0） */
  const [steadyPartialOnly, setSteadyPartialOnly] = useState(false);
  // 只看某一套时，「跟练进步」也只留这一套的曲线（v0.128.0）：
  // 上面筛了、下面还列别人的曲线，等于两处说的不是一件事。
  // 按练习的「稳度」曲线（v0.143.0）：只有从练习页「顺手弹一遍」进去弹的才留点；
  // 同一条练习里「整段」和「只弹某几小节」分开画（v0.147.0）——两种练法不是一条线，
  // 混着画会把局部的进步藏进整段的抖动里。两半都得有两个点才分，只有一个点的那半并回原线。
  const steadyCurves = Object.entries(rhythm)
    .flatMap(([id, item]) => {
      const points = item.steadyHistory ?? [];
      const groups = new Map<string, typeof points>();
      for (const point of points) {
        const key = point.fromBar && point.toBar ? `${point.fromBar}-${point.toBar}` : "full";
        const bucket = groups.get(key);
        if (bucket) bucket.push(point);
        else groups.set(key, [point]);
      }
      const split = groups.size > 1 && [...groups.values()].every((group) => group.length >= 2);
      if (!split) return [{ id, key: id, range: "", points }];
      return [...groups.entries()].map(([range, group]) => ({
        id,
        key: `${id}|${range}`,
        range,
        points: group,
      }));
    })
    .filter((item) => item.points.length >= 2)
    .sort((a, b) => b.points.length - a.points.length)
    .slice(0, 6);
  const visibleCurves = setFilter
    ? curves.filter((curve) => {
        const title = rhythm[curve.id]?.title;
        return !!title && setNameByTitle.get(title) === setFilter;
      })
    : curves;
  const visibleSteadyCurves = setFilter
    ? steadyCurves.filter((curve) => {
        const title = rhythm[curve.id]?.title;
        return !!title && setNameByTitle.get(title) === setFilter;
      })
    : steadyCurves;
  // 只看「练过只弹某几小节」的那些（v0.145.0）：局部练习的进和退，
  // 混在整段里看不出来，想单独盯着就筛一下。
  const steadyPartialCurves = visibleSteadyCurves.filter((curve) =>
    curve.points.some((point) => point.fromBar && point.toBar),
  );
  const shownSteadyCurves = steadyPartialOnly ? steadyPartialCurves : visibleSteadyCurves;

  // 循环流水（v0.157.0）：按「哪几小节」归堆——这一段练过几次、一共转了多少轮、最近几次的轮数
  // 长按循环流水那一行（v0.159.0）：带着这一组上次的轮数 + 三秒后自动开弹，直接进面板
  const loopHoldRef = useRef<{ timer: number | null; fired: boolean }>({ timer: null, fired: false });
  const clearLoopHold = () => {
    if (loopHoldRef.current.timer !== null) {
      window.clearTimeout(loopHoldRef.current.timer);
      loopHoldRef.current.timer = null;
    }
  };
  const startLoopHold = (group: {
    bpm: number;
    fromBar: number;
    toBar: number;
    lastRounds: number;
  }) => {
    clearLoopHold();
    loopHoldRef.current.fired = false;
    loopHoldRef.current.timer = window.setTimeout(() => {
      loopHoldRef.current.timer = null;
      loopHoldRef.current.fired = true;
      goTo("practice", "steady", {
        ...replayArgs(group.bpm, group.fromBar, group.toBar),
        auto: "1",
        srounds: String(group.lastRounds),
      });
    }, 420);
  };

  const loopGroups = useMemo(() => {
    const groups = new Map<
      string,
      {
        key: string;
        fromBar: number;
        toBar: number;
        count: number;
        rounds: number;
        last: string;
        recent: number[];
        bpm: number;
        /** 最近那一次转了几轮（长按带过去当循环轮数，v0.159.0） */
        lastRounds: number;
        /** 最近那一次「比同速上一遍稳/散多少毫秒」（v0.160.0，没有就 null） */
        lastDelta: number | null;
      }
    >();
    for (const entry of loadLoops()) {
      const key = `${entry.fromBar}-${entry.toBar}`;
      const next = groups.get(key) ?? {
        key,
        fromBar: entry.fromBar,
        toBar: entry.toBar,
        count: 0,
        rounds: 0,
        last: "",
        recent: [] as number[],
        bpm: entry.bpm,
        lastRounds: entry.rounds,
        lastDelta: null,
      };
      next.count += 1;
      next.rounds += entry.rounds;
      next.recent.push(entry.rounds);
      if (entry.date >= next.last) {
        next.last = entry.date;
        next.bpm = entry.bpm;
        next.lastRounds = entry.rounds;
        next.lastDelta = entry.deltaMs ?? null;
      }
      groups.set(key, next);
    }
    return [...groups.values()].sort((a, b) => b.last.localeCompare(a.last)).slice(0, 4);
  }, []);
  // 跟练轮次流水（v0.171.0）：有「不加码」的那几轮的条目才列出来——速度不动时，
  // 看的就是「这几轮还在不在这个速度上」。
  const roundItems = useMemo(() => {
    const log = loadRounds();
    return Object.entries(log)
      .map(([id, rows]) => ({
        id,
        rows: rows.slice(-8),
        holdCount: rows.filter((row) => row.hold).length,
      }))
      .filter((item) => item.rows.length >= 2 && item.holdCount > 0)
      .sort((a, b) => b.rows.length - a.rows.length)
      .slice(0, 4);
  }, []);
  // 每套组合「整体卡在哪一级」（v0.119.0）：把这一套所有条目的「卡了几次」按级数加总，
  // 加总最多的那一级就是这套的短板。它是「这套要不要一起补」的线索，不是单条的结论。
  const setWeak = new Map<string, { degree: number; count: number }>();
  {
    const buckets = new Map<string, Map<number, number>>();
    for (const item of hardSorted) {
      if (!item.setName) continue;
      const bucket = buckets.get(item.setName) ?? new Map<number, number>();
      bucket.set(item.hardest.degree, (bucket.get(item.hardest.degree) ?? 0) + item.hardest.count);
      buckets.set(item.setName, bucket);
    }
    for (const [name, bucket] of buckets) {
      let best: { degree: number; count: number } | null = null;
      for (const [degree, count] of bucket) {
        if (!best || count > best.count) best = { degree, count };
      }
      if (best) setWeak.set(name, best);
    }
  }
  // 每套组合「练了几次 / 平均 BPM / 最近一次」（v0.120.0 / v0.123.0）：只算有记录的条目，
  // 没练过的不拉低平均；「最近一次」取这一套里最新的那个 lastAt。
  const setMeta = new Map<
    string,
    { sessions: number; bpmSum: number; bpmCount: number; lastAt: string }
  >();
  for (const record of Object.values(rhythm)) {
    const name = record.title ? setNameByTitle.get(record.title) : undefined;
    if (!name) continue;
    const stat = setMeta.get(name) ?? { sessions: 0, bpmSum: 0, bpmCount: 0, lastAt: "" };
    stat.sessions += record.sessions ?? 0;
    if (record.bestBpm > 0) {
      stat.bpmSum += record.bestBpm;
      stat.bpmCount += 1;
    }
    if (record.lastAt && record.lastAt > stat.lastAt) stat.lastAt = record.lastAt;
    setMeta.set(name, stat);
  }
  // 这套比上周快还是慢（v0.124.0 / 加权 v0.126.0）：跟练曲线里一天一个点，
  // 近 7 天跟前 7 天各算一个平均；**每个条目按它的练习次数加权**——
  // 一条练了 6 次的和一条练了 1 次的，不该各自占一半。
  const todayNumber = dayNumberOf(today);
  const setPace = new Map<
    string,
    { recentSum: number; recentWeight: number; beforeSum: number; beforeWeight: number }
  >();
  for (const record of Object.values(rhythm)) {
    const name = record.title ? setNameByTitle.get(record.title) : undefined;
    if (!name) continue;
    const stat = setPace.get(name) ?? { recentSum: 0, recentWeight: 0, beforeSum: 0, beforeWeight: 0 };
    const weight = Math.max(1, record.sessions ?? 0);
    let recentSum = 0;
    let recentCount = 0;
    let beforeSum = 0;
    let beforeCount = 0;
    for (const point of record.history ?? []) {
      if (!isValidDateKey(point.date) || point.bpm <= 0) continue;
      const daysAgo = todayNumber - dayNumberOf(point.date);
      if (daysAgo >= 0 && daysAgo <= 6) {
        recentSum += point.bpm;
        recentCount += 1;
      } else if (daysAgo >= 7 && daysAgo <= 13) {
        beforeSum += point.bpm;
        beforeCount += 1;
      }
    }
    if (recentCount > 0) {
      stat.recentSum += (recentSum / recentCount) * weight;
      stat.recentWeight += weight;
    }
    if (beforeCount > 0) {
      stat.beforeSum += (beforeSum / beforeCount) * weight;
      stat.beforeWeight += weight;
    }
    setPace.set(name, stat);
  }
  /** 这套的「比上周」详情（v0.126.0 起按练习次数加权）；两个窗口缺一个就返回 null（不硬比）。 */
  const setPaceInfoOf = (
    name: string,
  ): { delta: number; recentBpm: number; beforeBpm: number; recentWeight: number; beforeWeight: number } | null => {
    const stat = setPace.get(name);
    if (!stat || stat.recentWeight === 0 || stat.beforeWeight === 0) return null;
    const recentBpm = stat.recentSum / stat.recentWeight;
    const beforeBpm = stat.beforeSum / stat.beforeWeight;
    return {
      delta: Math.round(recentBpm - beforeBpm),
      recentBpm: Math.round(recentBpm),
      beforeBpm: Math.round(beforeBpm),
      recentWeight: stat.recentWeight,
      beforeWeight: stat.beforeWeight,
    };
  };
  /** 这套的「比上周快 / 慢 N BPM」；没得比就是 null。 */
  const setPaceOf = (name: string): number | null => setPaceInfoOf(name)?.delta ?? null;
  /** 点「练了 7 次」跳到下面「跟练进步」里这一套的那条曲线（v0.127.0）：
   *  光看数字不知道它长什么样，能跳过去看一眼趋势才算闭环。 */
  const jumpToCurve = (name: string) => {
    const first = Object.entries(rhythm).find(
      ([, record]) =>
        record.title &&
        setNameByTitle.get(record.title) === name &&
        (record.history ?? []).length >= 2,
    )?.[0];
    const row = first
      ? document.querySelector<HTMLElement>(`[data-curve-id="${CSS.escape(first)}"]`)
      : null;
    // 这一套还没有曲线（比如只练过一次）：退回到整块「跟练进步」
    const target = row ?? document.querySelector<HTMLElement>(".curve-list");
    if (!target) return;
    target.scrollIntoView({ block: "center", behavior: "smooth" });
    target.classList.add("flash");
    window.setTimeout(() => target.classList.remove("flash"), 1200);
  };
  /** 点曲线：选中离点击位置最近的那个点（v0.128.0）。再点同一个点就收起来。 */
  const pickCurvePoint = (
    event: { currentTarget: SVGSVGElement; clientX: number },
    id: string,
    count: number,
  ) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const ratio = rect.width > 0 ? (event.clientX - rect.left) / rect.width : 1;
    const index = Math.max(0, Math.min(count - 1, Math.round(ratio * (count - 1))));
    setCurvePoint((prev) => (prev?.id === id && prev.index === index ? null : { id, index }));
  };
  /** 键盘上按回车 / 空格：往后翻一天（v0.128.0）——曲线是画出来的，键盘也得有一条路。 */
  const cycleCurvePoint = (id: string, count: number) => {
    setCurvePoint((prev) =>
      prev?.id === id ? { id, index: (prev.index + 1) % count } : { id, index: count - 1 },
    );
  };
  /**
   * 双击某一天：去练那天的小节（v0.129.0），并且在那天有多条记录时挑「速度最接近」的那一条
   * （v0.130.0——同一套里两条曲线常在同一天都有点，双击的是哪条得看那天的速度）。
   *
   * 记录里只有「最卡的是第几小节、第几级」，谱子在本页拿不到（`RhythmRecord` 不存 tab），
   * 所以交给条目所在的页面：带 `?follow=1&bar=N&item=<id>` 过去，那边挂上跟练面板、
   * 直接圈住那一小节。只有「那天的点正好是最卡的那天」才带小节，别的日子只把人送到条目上。
   */
  /** 按已经算好的那一天跳过去（曲线双击、圈上的小字点一下都走这里）。 */
  const jumpToDay = (id: string, index: number) => {
    const day = rhythm[id]?.history?.[index];
    if (!day) return;
    // 同一天可能有好几条记录都留了点：去「那天最快」的那条——双击的用意是「我想复现那天」，
    // 一天里最快的那次最值得复现；一样快就留在你点的这条上。
    // 只在「有套」的前提下跨条目找：没套的条目彼此无关，乱跳会把人送到别的练习上。
    const setName = rhythm[id]?.title ? (setNameByTitle.get(rhythm[id].title ?? "") ?? "") : "";
    const candidates = (setName
      ? Object.entries(rhythm).map(([key, record]) => ({ key, record }))
      : [{ key: id, record: rhythm[id] }])
      .map((entry) => {
        if (!entry.record) return null;
        if (setName && setNameByTitle.get(entry.record.title ?? "") !== setName) return null;
        const point = entry.record.history?.find((item) => item.date === day.date);
        if (!point) return null;
        return { key: entry.key, record: entry.record, bpm: point.bpm };
      })
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
      .sort((left, right) => right.bpm - left.bpm || (left.key === id ? -1 : right.key === id ? 1 : 0));
    const chosen = candidates[0] ?? { key: id, record: rhythm[id] };
    const practice = chosen.key.startsWith("p:");
    const bare = practice ? chosen.key.slice(2) : chosen.key;
    const targetBar =
      chosen.record?.hardest?.bar && chosen.record.hardest.at === day.date
        ? chosen.record.hardest.bar
        : undefined;
    if (practice) {
      const query: Record<string, string> = { item: bare };
      if (targetBar) {
        query.follow = "1";
        query.bar = String(targetBar);
      }
      // 不传锚点：`#practice/<id>` 会把页面滚到下面那张卡上，而人是奔着面板来的（v0.129.0）
      goTo("practice", undefined, query);
      return;
    }
    goTo("rhythm", bare);
  };

  /** 曲线上的双击：按指针位置取最近的一天，再交给 `jumpToDay`。 */
  const openCurveDay = (
    event: { currentTarget: SVGSVGElement; clientX: number },
    id: string,
    count: number,
  ) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const ratio = rect.width > 0 ? (event.clientX - rect.left) / rect.width : 1;
    jumpToDay(id, Math.max(0, Math.min(count - 1, Math.round(ratio * (count - 1)))));
  };
  // 「卡了几次」那排 chip 上写「有 N 条」（v0.124.0）：点之前就知道能筛出几条，
  // 数的是「如果现在点它」会剩几条——即先套上其它几排筛选，再按次数数。
  const countPool = hardSorted.filter(
    (item) =>
      (degreeFilter === null || item.hardest.degree === degreeFilter) &&
      (stageFilter === null || item.stage === stageFilter) &&
      (spotFilter === 0 || item.spots >= spotFilter) &&
      (setFilter === null || item.setName === setFilter),
  );
  const countTally = ([2, 4] as const).map(
    (times) => countPool.filter((item) => item.hardest.count >= times).length,
  );
  // 存下的视角（v0.111.0）：现在这组筛选有没有存过 / 能不能存
  const currentWeak = setFilter ? (setWeak.get(setFilter)?.degree ?? 0) : 0;
  const currentMeta = setFilter ? setMeta.get(setFilter) : undefined;
  const currentSessions = currentMeta?.sessions ?? 0;
  const currentAvgBpm =
    currentMeta && currentMeta.bpmCount > 0
      ? Math.round(currentMeta.bpmSum / currentMeta.bpmCount)
      : 0;
  // 存这一套时它「比上周快 / 慢几 BPM」（v0.125.0）——7 天窗口会滚，这个差值得跟着视角一起存
  const currentPace = setFilter ? (setPaceOf(setFilter) ?? 0) : 0;
  const hasFilter =
    degreeFilter !== null ||
    stageFilter !== null ||
    spotFilter !== 0 ||
    countFilter !== 0 ||
    setFilter !== null;
  /** 筛空时给一个「放宽一步」的按钮（v0.127.0）：空列表里最需要的是下一步怎么走，
   *  一次只放宽一档——直接「看全部」会把用户刚选的那几排一起清掉。
   *  v0.128.0：点完顺手报一句「放宽之后有几条」，别让人再自己数。 */
  const filterKeyOf = (
    degree: number | null,
    stage: number | null,
    spot: 0 | 1 | 3,
    count: 0 | 2 | 4,
    set: string | null,
  ) => [degree ?? "-", stage ?? "-", spot, count, set ?? "-"].join("|");
  const filterKey = filterKeyOf(degreeFilter, stageFilter, spotFilter, countFilter, setFilter);
  /** 换一组筛选之后还剩几条（只数「最卡的地方」那张列表）。 */
  const countWith = (
    degree: number | null,
    stage: number | null,
    spot: 0 | 1 | 3,
    count: 0 | 2 | 4,
    set: string | null,
  ) =>
    hardSorted.filter(
      (item) =>
        (degree === null || item.hardest.degree === degree) &&
        (stage === null || item.stage === stage) &&
        (spot === 0 || item.spots >= spot) &&
        (count === 0 || item.hardest.count >= count) &&
        (set === null || item.setName === set),
    ).length;
  const relaxStep = (() => {
    if (!hasFilter) return null;
    const relax = (
      label: string,
      next: { degree: number | null; stage: number | null; spot: 0 | 1 | 3; count: 0 | 2 | 4; set: string | null },
      apply: () => void,
    ) => ({
      label,
      run: () => {
        apply();
        const left = countWith(next.degree, next.stage, next.spot, next.count, next.set);
        setRelaxNotice({
          text: `${label}之后有 ${left} 条。`,
          key: filterKeyOf(next.degree, next.stage, next.spot, next.count, next.set),
        });
      },
    });
    if (countFilter === 4)
      return relax(
        "放宽到 ≥2 次",
        { degree: degreeFilter, stage: stageFilter, spot: spotFilter, count: 2, set: setFilter },
        () => setCountFilter(2),
      );
    if (countFilter === 2)
      return relax(
        "不限次数",
        { degree: degreeFilter, stage: stageFilter, spot: spotFilter, count: 0, set: setFilter },
        () => setCountFilter(0),
      );
    if (spotFilter !== 0)
      return relax(
        "不限「单独练过」",
        { degree: degreeFilter, stage: stageFilter, spot: 0, count: countFilter, set: setFilter },
        () => setSpotFilter(0),
      );
    return relax("看全部", { degree: null, stage: null, spot: 0, count: 0, set: null }, () => {
      setDegreeFilter(null);
      setStageFilter(null);
      setSpotFilter(0);
      setCountFilter(0);
      setSetFilter(null);
    });
  })();
  const currentSaved = views.some(
    (view) =>
      view.degree === degreeFilter &&
      view.stage === stageFilter &&
      (view.spot ?? 0) === spotFilter &&
      (view.count ?? 0) === countFilter &&
      (view.set ?? "") === (setFilter ?? "") &&
      (view.weak ?? 0) === currentWeak &&
      (view.pace ?? 0) === currentPace,
  );
  // 起名字（v0.112.0）：点「存下这组筛选」先出一个输入框，名字可以不填（不填就用拼出来的那串）
  const [namingView, setNamingView] = useState(false);
  const [viewName, setViewName] = useState("");
  function applyView(view: StatsView): void {
    setDegreeFilter(view.degree);
    setStageFilter(view.stage);
    setSpotFilter(view.spot ?? 0);
    setCountFilter(view.count ?? 0);
    setSetFilter(view.set ?? null);
    // 用过的视角挪到最后 = 渲染时排在最前（v0.113.0）
    setViews(promoteView(view.id));
  }
  function storeCurrentView(): void {
    setViews(
      saveView(
        degreeFilter,
        stageFilter,
        spotFilter,
        viewName,
        setFilter ?? "",
        currentWeak,
        setFilter ? (setWeak.get(setFilter)?.count ?? 0) : 0,
        currentSessions,
        currentAvgBpm,
        countFilter,
        currentPace,
      ),
    );
    setNamingView(false);
    setViewName("");
  }
  function cancelNaming(): void {
    setNamingView(false);
    setViewName("");
  }
  function dropView(id: string): void {
    setViews(removeView(id));
  }

  // 听辨（扒谱页「练」）：`guitar.ear.v1` 存最好成绩、轮数与四种题型各自的正确率
  // 清空 / 撤销之后要让这一块重新读一遍存储
  const [steadyBump, setSteadyBump] = useState(0);
  const [steadyPick, setSteadyPick] = useState<number | null>(null);
  const [steadyUndo, setSteadyUndo] = useState<SteadyRun[] | null>(null);
  /** 清掉多少遍：`all` 或者最近 N 遍（v0.141.0） */
  const [steadyClear, setSteadyClear] = useState<"all" | 5 | 10>(() => loadSettings().steadyClear);
  const [steadyRemoved, setSteadyRemoved] = useState(0);
  const steadyRuns = useMemo(() => loadRuns(), [steadyBump]);
  const steadyBest = bestRun(steadyRuns);
  const steadyLast = steadyRuns[steadyRuns.length - 1] ?? null;
  const steadyPoints = steadyTrend(steadyRuns);
  const steadySpark = steadyPoints.length >= 2 ? sparklineOf(steadyPoints, 120, 30) : null;
  const steadyWindowRuns = steadyWindow(steadyRuns);
  const steadyWinRuns = steadyWindowRuns;
  // 趋势窗里最稳的一遍（标准差最小）和最快的一遍（BPM 最高）
  const steadyBestIndex = steadyPoints.length
    ? steadyPoints.reduce((best, value, index) => (value < steadyPoints[best] ? index : best), 0)
    : -1;
  /** 点趋势线：按横坐标取最近的那一遍（和跟练曲线的点法保持一致） */
  function pickSteadyPoint(event: { currentTarget: SVGSVGElement; clientX: number }): void {
    if (steadyWinRuns.length === 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = (event.clientX - rect.left) / rect.width;
    const index = Math.max(0, Math.min(steadyWinRuns.length - 1, Math.round(ratio * (steadyWinRuns.length - 1))));
    setSteadyPick((current) => (current === index ? null : index));
  }

  const steadyPicked =
    steadyPick !== null && steadyWinRuns[steadyPick] ? steadyWinRuns[steadyPick] : null;
  // 这一遍跟上一遍比（v0.142.0）：速度快慢 + 同速时标准差的变化
  const steadyPickedIndex = steadyPicked ? steadyPick ?? -1 : -1;
  const steadyPrev = steadyPickedIndex > 0 ? steadyWinRuns[steadyPickedIndex - 1] : undefined;
  const steadyBpmDelta = steadyPicked && steadyPrev ? steadyPicked.bpm - steadyPrev.bpm : null;
  const steadySameBpm =
    steadyPicked && steadyPickedIndex > 0
      ? [...steadyWinRuns.slice(0, steadyPickedIndex)].reverse().find((run) => run.bpm === steadyPicked.bpm)
      : undefined;
  const steadyCompare = !steadyPicked
    ? ""
    : [
        steadyBpmDelta === null || steadyBpmDelta === 0
          ? steadyBpmDelta === null
            ? ""
            : "和上一遍同速"
          : steadyBpmDelta > 0
            ? `比上一遍快 ${steadyBpmDelta} BPM`
            : `比上一遍慢 ${-steadyBpmDelta} BPM`,
        steadySameBpm
          ? (() => {
              const diff = Math.round(steadySameBpm.stdevMs - steadyPicked.stdevMs);
              const tail = diff === 0 ? "一样稳" : diff > 0 ? `稳了 ${diff} 毫秒` : `散了 ${-diff} 毫秒`;
              return `同速的那遍 ±${Math.round(steadySameBpm.stdevMs)} 毫秒 → 这次 ±${Math.round(steadyPicked.stdevMs)} 毫秒（${tail}）`;
            })()
          : "",
      ]
        .filter(Boolean)
        .join(" · ");
  const steadyFastIndex = steadyWindowRuns.length
    ? steadyWindowRuns.reduce((fast, run, index) => (run.bpm > steadyWindowRuns[fast].bpm ? index : fast), 0)
    : -1;

  /** 点稳度曲线上的某一天（v0.144.0）：按横坐标取最近的那个点，再点一次收起来 */
  const [steadyCurvePick, setSteadyCurvePick] = useState<{ id: string; index: number } | null>(null);
  function pickSteadyCurve(
    id: string,
    count: number,
    event: { currentTarget: SVGSVGElement; clientX: number },
  ): void {
    if (count <= 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = (event.clientX - rect.left) / rect.width;
    const index = Math.max(0, Math.min(count - 1, Math.round(ratio * (count - 1))));
    setSteadyCurvePick((current) =>
      current && current.id === id && current.index === index ? null : { id, index },
    );
  }
  /** 键盘：Enter / 空格往后翻一个点，翻到头收起来 */
  function stepSteadyCurve(id: string, count: number): void {
    setSteadyCurvePick((current) => {
      if (!current || current.id !== id) return { id, index: 0 };
      return current.index >= count - 1 ? null : { id, index: current.index + 1 };
    });
  }
  /** 那个点对应的那一遍（有就补上小节数、漂移、次数） */
  const steadyRunOf = (date: string, bpm: number) =>
    [...steadyRuns].reverse().find((run) => run.date === date && run.bpm === bpm);
  // 前后半段各自偏多少（v0.149.0）：整段中位数会把「前抢后拖」抵消成 0，两条线分开画才看得出来
  const steadyHalfRuns = steadyWinRuns.filter(
    (run) => run.medianFirstHalfMs !== undefined && run.medianSecondHalfMs !== undefined,
  );
  const steadyHalves =
    steadyHalfRuns.length >= 2
      ? (() => {
          const values = steadyHalfRuns.flatMap((run) => [
            run.medianFirstHalfMs ?? 0,
            run.medianSecondHalfMs ?? 0,
          ]);
          // 上下共用一把尺：0 在中间，往上 = 拖（正），往下 = 抢（负）
          const span = Math.max(8, ...values.map((value) => Math.abs(value)));
          const x = (index: number) => 4 + (index * 112) / Math.max(1, steadyHalfRuns.length - 1);
          const y = (value: number) => 15 - (value / span) * 11;
          const line = (pick: (run: (typeof steadyHalfRuns)[number]) => number) =>
            steadyHalfRuns
              .map(
                (run, index) =>
                  `${index === 0 ? "M" : "L"}${x(index).toFixed(1)} ${y(pick(run)).toFixed(1)}`,
              )
              .join(" ");
          const last = steadyHalfRuns[steadyHalfRuns.length - 1];
          return {
            first: line((run) => run.medianFirstHalfMs ?? 0),
            second: line((run) => run.medianSecondHalfMs ?? 0),
            midY: y(0).toFixed(1),
            lastFirst: Math.round(last.medianFirstHalfMs ?? 0),
            lastSecond: Math.round(last.medianSecondHalfMs ?? 0),
          };
        })()
      : null;
  /**
   * 「按这个速度再弹一遍」要带过去的参数（v0.148.0）：只弹过局部的，把绝对小节号一起带上，
   * 落地就是「共 4 小节 · 只弹 2 到 3」，而不是从第 1 小节开始的 2 小节。
   * 面板的小节数是 2/4/6/8 档位，取不小于 toBar 的那一档。
   */
  const replayArgs = (
    bpmValue: number,
    fromBar?: number,
    toBar?: number,
    totalBars?: number,
  ): Record<string, string> => {
    const partial = !!fromBar && !!toBar;
    const span = partial ? (toBar as number) - (fromBar as number) + 1 : (totalBars ?? 4);
    const need = partial ? Math.max(toBar as number, span) : span;
    const total = totalBars && totalBars >= need ? totalBars : need;
    const barsParam = [2, 4, 6, 8].includes(total)
      ? total
      : ([2, 4, 6, 8].find((value) => value >= total) ?? 8);
    return {
      sb: String(bpmValue),
      sbar: String(barsParam),
      ...(partial ? { sfrom: String(fromBar), sto: String(toBar) } : {}),
    };
  };

  const ear = loadEar();
  const earKinds = EAR_KINDS.map((kind) => {
    const item = ear.byKind[kind.id];
    return {
      ...kind,
      correct: item?.correct ?? 0,
      total: item?.total ?? 0,
      rate: item && item.total > 0 ? Math.round((item.correct / item.total) * 100) : null,
    };
  });
  const earTotal = earKinds.reduce((sum, item) => sum + item.total, 0);
  const earCorrect = earKinds.reduce((sum, item) => sum + item.correct, 0);
  const earRate = earTotal > 0 ? Math.round((earCorrect / earTotal) * 100) : null;

  // 正确率按天记的那份：只画最近 14 个练过的日子（有空档就跳过，不补 0）
  const earTrend = earTrendOf(ear);
  const earDays = earTrend.days;
  const earRates = earTrend.rates;
  const earSpark = earTrend.spark;

  const summary = summarizeProgress(LEVEL_IDS, progress);
  const theory = summarizeProgress(THEORY_LEVEL_IDS, progress);
  const streak = streakOf(Object.keys(daily), today);
  const week = lastNDays(today, 7);

  const dailyDone = Object.values(daily).filter((d) => d.completed).length;
  const dailyStars = Object.values(daily).reduce((n, d) => n + Math.max(0, Math.min(3, d.stars)), 0);

  return (
    <section className="panel">
      <div className="panel-head">
        <h2>统计</h2>
        <p>只记录在这台设备上，清浏览器数据会一起清掉。</p>
      </div>

      {summary.attempts === 0 && (
        <p className="empty-hint">
          还没有记录。去「音阶游戏」玩第一关，这里就会出现星级、正确率和练习时长。
        </p>
      )}

      <div className="stat-grid">
        <div className="stat-card">
          <b>
            {summary.completed}/{summary.total}
          </b>
          <span>已通关关卡</span>
        </div>
        <div className="stat-card">
          <b>
            ★ {summary.stars}/{MAX_TOTAL_STARS}
          </b>
          <span>星星合计</span>
        </div>
        <div className="stat-card">
          <b>{summary.completed ? summary.averageStars.toFixed(1) : "—"}</b>
          <span>平均星级（按已通关）</span>
        </div>
        <div className="stat-card">
          <b>{summary.attempts}</b>
          <span>提交次数</span>
        </div>
        <div className="stat-card">
          <b>{summary.perfectCount}</b>
          <span>全对过的关卡</span>
        </div>
        <div className="stat-card">
          <b>{fmtSpan(summary.bestSumMs)}</b>
          <span>最佳成绩合计</span>
        </div>
        <div className="stat-card">
          <b>{fmtSpan(summary.totalMs)}</b>
          <span>累计练习时长</span>
        </div>
      </div>

      <h3 className="stat-sub">每日挑战</h3>
      <div className="stat-grid">
        <div className="stat-card">
          <b>{streak.current} 天</b>
          <span>当前连续{streak.todayDone ? " · 今天已完成" : " · 今天还没做"}</span>
        </div>
        <div className="stat-card">
          <b>{streak.longest} 天</b>
          <span>历史最长连续</span>
        </div>
        <div className="stat-card">
          <b>{dailyDone}</b>
          <span>完成过的每日挑战</span>
        </div>
        <div className="stat-card">
          <b>★ {dailyStars}</b>
          <span>每日挑战星星合计</span>
        </div>
      </div>

      <h3 className="stat-sub">乐理挑战</h3>
      <div className="stat-grid">
        <div className="stat-card">
          <b>
            {theory.completed}/{theory.total}
          </b>
          <span>已通关的乐理关</span>
        </div>
        <div className="stat-card">
          <b>
            ★ {theory.stars}/{theory.maxStars}
          </b>
          <span>乐理星星合计</span>
        </div>
        <div className="stat-card">
          <b>{theory.bestSumMs > 0 ? fmtSpan(theory.bestSumMs) : "—"}</b>
          <span>最快成绩合计</span>
        </div>
      </div>

      <div className="week">
        {week.map((date) => {
          const rec = daily[date];
          const done = !!rec?.completed;
          return (
            <div key={date} className={done ? "week-day done" : "week-day"} title={date}>
              <div>{date.slice(5)}</div>
              {done ? <Stars n={rec.stars} /> : <div className="week-empty">—</div>}
            </div>
          );
        })}
      </div>

      <h3 className="stat-sub">练习（练习页的打卡）</h3>
      <div className="stat-grid">
        <div className="stat-card">
          <b>{practice.streak} 天</b>
          <span>连续练习{practice.todayMinutes > 0 ? " · 今天已练" : " · 今天还没练"}</span>
        </div>
        <div className="stat-card">
          <b>{practice.longest} 天</b>
          <span>历史最长连续</span>
        </div>
        <div className="stat-card">
          <b>{practice.weekTotal} 分钟</b>
          <span>最近 7 天</span>
        </div>
        <div className="stat-card">
          <b className={weekStats.deltaMinutes > 0 ? "stat-up" : undefined}>
            {weekStats.deltaMinutes > 0 ? "+" : ""}
            {weekStats.deltaMinutes} 分钟
          </b>
          <span>比上周同期（{weekStats.prevMinutes} → {weekStats.minutes}）</span>
        </div>
        <div className="stat-card">
          <b>{practice.totalMinutes} 分钟</b>
          <span>累计练习</span>
        </div>
        <div className="stat-card">
          <b>{practice.days}</b>
          <span>练过的天数</span>
        </div>
        <div className="stat-card">
          <b>{practiceFollows.length}</b>
          <span>练习页跟练过的条目</span>
        </div>
        {todayExtras.length > 0 && (
          <button
            type="button"
            className="stat-card stat-card-link"
            onClick={() =>
              // 多条时直接落到还没勾的那一条（v0.105.0），全勾完了就落到那一块标题
              goTo(
                "practice",
                todayExtras.find((extra) => !todayDoneIds.has(extra.id))?.id ?? "practice-extras",
              )
            }
            title="去练习页看看今天自己加的那几条"
            aria-label={`今天自己加的 ${todayExtras.length} 条，已勾 ${extrasDone} 条；点一下去练习页`}
          >
            <b>
              {extrasDone}/{todayExtras.length}
            </b>
            <span>今天自己加的（加餐）</span>
          </button>
        )}
      </div>
      {/* 加餐的完成度按阶段 / 按组合各拆一行（v0.111.0 / v0.114.0）。
          不塞进那张卡里：卡只有一百多像素宽，两行小字会被折成「第 1 阶段 1/1 · 第 2 / 阶段 1/2」这样。 */}
      {(extrasByStage.length > 1 || setProgress.length > 0) && (
        <p className="hint extra-by">
          {extrasByStage.length > 1 && (
            <span>
              按阶段：
              {extrasByStage.map((row) => `${row.label} ${row.done}/${row.total}`).join(" · ")}
            </span>
          )}
          {setProgress.length > 0 && (
            <span>
              按组合：
              {setProgress.map((row) => `「${row.name}」${row.done}/${row.total}`).join(" · ")}
            </span>
          )}
        </p>
      )}
      <p className="hint week-hint">
        这一周从 {weekStats.from.slice(5).replace("-", "/")} 起算：练了 {weekStats.days} 天、{weekStats.items} 条；
        上周同期 {weekStats.prevDays} 天、{weekStats.prevMinutes} 分钟。
      </p>
      {extraTotalMinutes > 0 && (
        <p className="hint extra-time">
          <b>加餐练了 {extraTotalMinutes} 分钟</b>
          {extraStageLine ? ` · ${extraStageLine}` : ""}
        </p>
      )}
      <div className="goal">
        <div className="goal-head">
          <b>本周目标</b>
          {goal > 0 && goalStreak.weeks >= 2 && (
            <span className="goal-streak">连续 {goalStreak.weeks} 周达成</span>
          )}
          {goal > 0 && goalStreak.weeks === 0 && goalStreak.lastWeeks >= 2 && (
            <span className="goal-last" title={`上一串到 ${goalStreak.lastUntil}`}>
              上次连续 {goalStreak.lastWeeks} 周
            </span>
          )}
          <span className="goal-num">
            {goal > 0 ? `${goalState.done} / ${goalState.goal} 分钟` : "还没设"}
          </span>
        </div>
        {goal > 0 && (
          <div
            className="goal-bar"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={goalState.percent}
            aria-label={`本周目标 ${goalState.goal} 分钟，已完成 ${goalState.percent}%`}
          >
            <span style={{ width: `${goalState.percent}%` }} />
          </div>
        )}
        <div className="goal-foot">
          <span className="muted">
            {goal === 0
              ? weekStats.minutes > 0
                ? `按现在的节奏，这周大约 ${pace.projected} 分钟 · 设一个数，进度条就出来了`
                : "设一个数，进度条就出来了"
              : goalState.reached
                ? "这周目标达成了"
                : pace.left === 0
                  ? `这周就剩今天了，还差 ${goalState.remaining} 分钟`
                  : `还差 ${goalState.remaining} 分钟 · 接下来每天 ${pace.perDayNeeded} 分钟就够`}
          </span>
          <div className="goal-chips">
            {[30, 60, 90, 120].map((minutes) => (
              <button
                key={minutes}
                type="button"
                className={`chip${goal === minutes ? " on" : ""}`}
                aria-pressed={goal === minutes}
                onClick={() => setGoalTo(minutes)}
              >
                {minutes} 分钟
              </button>
            ))}
            {goal > 0 && (
              <button type="button" className="chip" onClick={() => setGoalTo(0)}>
                不设
              </button>
            )}
          </div>
        </div>
      </div>
      <div
        className="heat"
        role="img"
        aria-label={`练习热力图：最近 ${heat.weeks.length} 周练了 ${heat.days} 天，共 ${heat.total} 分钟`}
      >
        <div className="heat-days" aria-hidden="true">
          {["一", "", "三", "", "五", "", "日"].map((label, index) => (
            <span key={index}>{label}</span>
          ))}
        </div>
        <div className="heat-col">
          <div
            className="heat-months"
            aria-hidden="true"
            style={{ gridTemplateColumns: `repeat(${heat.weeks.length}, var(--heat-cell))` }}
          >
            {heat.months.map((month) => (
              <span key={month.week} style={{ gridColumn: month.week + 1 }}>
                {month.label}
              </span>
            ))}
          </div>
          <div
            className="heat-grid"
            ref={gridRef}
            role="group"
            aria-label="点一格看那天练了什么；方向键移动，左右一周、上下一天"
            onKeyDown={onGridKey}
          >
            {heat.weeks.flatMap((column, week) =>
              column.map((cell, weekday) => {
                const index = week * 7 + weekday;
                const on = cell.date === day;
                return (
                  <button
                    key={cell.date}
                    type="button"
                    data-heat-index={index}
                    tabIndex={cell.future || index !== activeIndex ? -1 : 0}
                    disabled={cell.future}
                    aria-pressed={on}
                    aria-current={on ? "date" : undefined}
                    aria-label={`${cell.date}，${cell.minutes > 0 ? `${cell.minutes} 分钟` : "没练"}`}
                    className={`heat-cell lv${cell.level}${cell.future ? " future" : ""}${on ? " on" : ""}`}
                    onClick={() => {
                      setCursor(index);
                      setDay(on ? null : cell.date);
                    }}
                  />
                );
              }),
            )}
          </div>
        </div>
        <p className="heat-legend">
          <span>
            最近 {heat.weeks.length} 周 · {heat.days} 天 · {heat.total} 分钟
            {/* 补一首的账也写在这行（v0.206.0）：热力图看「哪天有空」，补账看「哪天空的那天补上了」 */}
            {makeupCount > 0 && (
              // 点这一句只看没补完的（v0.207.0）；手机没有 hover，所以把状态写进文字里
              <button
                type="button"
                className={`heat-makeup${onlyMakeupLeft ? " on" : ""}`}
                aria-pressed={onlyMakeupLeft}
                title={onlyMakeupLeft ? "点一下看全部补账" : "点一下只看没补完的那几天"}
                onClick={() => {
                  setOnlyMakeupLeft((value) => !value);
                  setOpenMakeups(true);
                }}
              >
                {" "}
                · 这周补完 {makeupDone} 首 / 补了 {makeupCount} 首
                {onlyMakeupLeft ? "（只看没补完）" : ""}
              </button>
            )}
          </span>
          <span className="heat-scale" aria-hidden="true">
            少
            {[0, 1, 2, 3, 4].map((level) => (
              <i key={level} className={`heat-cell lv${level}`} />
            ))}
            多
          </span>
        </p>
        <p className="heat-hint">点一格看那天练了什么</p>
        {/* 本周最该补的一天（v0.208.0）：热力图空着的那几天和补账连起来说一句话，
            省得自己一格一格找「哪天没练」 */}
        {weekGap !== null && (
          <p className="heat-gap">
            本周最该补的一天：
            <button
              type="button"
              className="heat-gap-day"
              title="看那天练了什么"
              onClick={() => openDay(weekGap)}
            >
              {weekGap.slice(5)} {WEEKDAYS[weekdayIndex(weekGap)]}
            </button>
            <button
              type="button"
              className="heat-gap-go"
              title={`补一首「${gapSong.title}」整首连弹`}
              onClick={() => {
                addMakeup(gapSong.id, weekGap);
                setMakeupBump((value) => value + 1);
                goTo("songs", undefined, { run: gapSong.id });
              }}
            >
              补一首
            </button>
          </p>
        )}

        {day && (
          <div className="heat-detail" id="heat-detail">
            <div className="heat-detail-head">
              <b>{day}</b>
              <span>{WEEKDAYS[weekdayIndex(day)]}</span>
              <button type="button" className="btn-quiet" onClick={() => setDay(null)}>
                关掉
              </button>
            </div>
            {dayLog && dayLog.minutes > 0 ? (
              <>
                <p className="heat-detail-meta">
                  {dayLog.minutes} 分钟 · 第 {dayLog.stage + 1} 阶段「{stageOf(dayLog.stage).name}」
                  {dayLog.feel
                    ? ` · 感觉：${FEELS.find((feel) => feel.id === dayLog.feel)?.label ?? ""}`
                    : ""}
                </p>
                <ul className="heat-detail-list">
                  {dayLog.done.map((id) => (
                    <li key={id}>
                      {drillNames.get(id.replace(/^p:/, "")) ?? id}
                      {id.startsWith("p:") && <em>跟练</em>}
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              // 没练的那天：直接给「补一首」（v0.209.0）——先点格子再跑回上面那句太绕
              <div className="heat-detail-empty">
                <span className="heat-detail-meta">那天没练。</span>
                <button
                  type="button"
                  className="btn-quiet heat-detail-go"
                  title={`补一首「${gapSong.title}」整首连弹`}
                  onClick={() => {
                    addMakeup(gapSong.id, day);
                    setMakeupBump((value) => value + 1);
                    goTo("songs", undefined, { run: gapSong.id });
                  }}
                >
                  补一首 →
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      <p className="heat-note">最近 7 天（分钟）</p>
      <div className="practice-week">
        {practice.weekMinutes.map((minutes, index) => (
          <div key={index} className={minutes > 0 ? "practice-day done" : "practice-day"}>
            <span
              className="practice-day-bar"
              style={{ height: `${Math.min(100, (minutes / 120) * 100)}%` }}
            />
            <span className="practice-day-label">{minutes > 0 ? `${minutes}` : "—"}</span>
          </div>
        ))}
      </div>

      <h3 className="stat-sub">这周</h3>
      <div className="report">
        <p className="report-line">
          <b>
            练了 {weekReport.days} 天 · {weekReport.minutes} 分钟 · {weekReport.items} 条
          </b>{" "}
          <span className={weekReport.deltaMinutes >= 0 ? "muted" : "muted"}>
            比上周同期 {weekReport.deltaMinutes >= 0 ? "+" : ""}
            {weekReport.deltaMinutes} 分钟
          </span>
        </p>
        <p className="report-line">
          {weekReport.busiest
            ? `最勤的是${WEEKDAYS[weekdayIndex(weekReport.busiest.date)]}（${weekReport.busiest.minutes} 分钟）`
            : "这周还没有练习记录"}
        </p>
        <p className="report-line">
          练习 {weekReport.kinds.practice} 条 · 跟练 {weekReport.kinds.follow} 条 · 节奏{" "}
          {weekReport.kinds.rhythm} 条
        </p>
        {weekReport.weak && (
          <p className="report-line report-next">
            下周先补：{WEEK_KIND_LABEL[weekReport.weak]}
          </p>
        )}
        {weekReport.missed.length > 0 && (
          <p className="report-line muted">
            这周还没练：
            {weekReport.missed.map((date) => WEEKDAYS[weekdayIndex(date)]).join("、")}
          </p>
        )}
      </div>

      {(todaySkips.length > 0 || topSkips.length > 0) && (
        <div className="skip-summary">
          <p className="skip-line">
            <b>今天跳过的</b>{" "}
            {todaySkips.length === 0
              ? "一条也没跳过"
              : `${todaySkips.length} 条：${todaySkips.map(skipName).join("、")}`}
          </p>
          {topSkips.length > 0 && (
            <p className="skip-line muted">
              最近一周最常跳过：{topSkips.map(([id, count]) => `${skipName(id)} ×${count}`).join(" · ")}
            </p>
          )}
        </div>
      )}

      {pausedItems.length > 0 && (
        <div className="pause-summary">
          <p className="skip-line">
            <b>先不练的</b> {pausedItems.length} 条：
          </p>
          <ul className="pause-list">
            {pausedItems.map(([id, until]) => (
              <li className="pause-item" key={id} data-pause={id}>
                <span className="pause-name">{skipName(id)}</span>
                <span className="pause-until">{until.slice(5).replace("-", "/")} 回来</span>
                <button type="button" className="btn-quiet pause-resume" onClick={() => resume(id)}>
                  恢复
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <h3 className="stat-sub">节奏与伴奏</h3>
      <div className="stat-grid">
        <div className="stat-card">
          <b>
            {rhythmItems.length}/{RHYTHM_ITEMS.length}
          </b>
          <span>跟练过的条目</span>
        </div>
        <div className="stat-card">
          <b>{rhythmSessions}</b>
          <span>跟练次数</span>
        </div>
        <div className="stat-card">
          <b>{rhythmMinutes} 分钟</b>
          <span>跟练累计</span>
        </div>
        <div className="stat-card">
          <b>{topRhythm[0] ? `${topRhythm[0].bestBpm} BPM` : "—"}</b>
          <span>最高速度</span>
        </div>
      </div>

      <div className="stat-groups">
        {RHYTHM_GROUPS.map((group) => {
          const items = rhythmItemsOf(group);
          const done = items.filter((item) => rhythm[item.id]).length;
          const percent = items.length > 0 ? (done / items.length) * 100 : 0;
          return (
            <div className="stat-group" key={group}>
              <span className="stat-group-name">{group}</span>
              <span className="practice-progress">
                <span style={{ width: `${percent}%` }} />
              </span>
              <span className="stat-group-count">
                {done}/{items.length}
              </span>
            </div>
          );
        })}
      </div>

      {songTop.length > 0 && (
        <>
          <h3 className="stat-sub">
            曲目
            <span className="stat-sub-note">六首小曲，旋律与伴奏分开记（v0.176.0）</span>
          </h3>
          <div className="stat-grid">
            <div className="stat-card">
              <b>
                {songPracticed.length}/{SONGS.length}
              </b>
              <span>练过的曲目</span>
            </div>
            <div className="stat-card">
              <b>{songTop[0].best} BPM</b>
              <span>最快的一首</span>
            </div>
            <div className="stat-card">
              <b>{songPracticed.reduce((sum, row) => sum + row.sessions, 0)}</b>
              <span>曲目跟练次数</span>
            </div>
            <button
              type="button"
              className="stat-card stat-card-link"
              data-song-whole-card=""
              disabled={!songTopWhole || songTopWhole.wholeRuns <= 0}
              onClick={() => {
                if (songTopWhole && songTopWhole.wholeRuns > 0) {
                  goTo("songs", undefined, { run: songTopWhole.song.id });
                }
              }}
              title={
                songTopWhole && songTopWhole.wholeRuns > 0
                  ? `去弹「${songTopWhole.song.title}」的整首连弹`
                  : "还没有走通过整首"
              }
            >
              <b>{songTopWhole && songTopWhole.wholeRuns > 0 ? songTopWhole.wholeRuns : "—"}</b>
              <span>
                走通最多{songTopWhole && songTopWhole.wholeRuns > 0 ? ` · ${songTopWhole.song.title}` : ""}
                {songTopWhole && songTopWhole.wholeLastBpm > 0
                  ? ` · 最近 ${songTopWhole.wholeLastBpm} BPM`
                  : ""}
              </span>
            </button>
          </div>
          {songTopWhole && songTopWhole.wholeRuns > 0 && songTopWhole.wholeHistory.length > 0 && (
            <ul className="whole-recent" data-whole-recent="">
              {songTopWhole.wholeHistory
                .slice(-3)
                .reverse()
                .map((point) => {
                  const steady = songTopWhole.runSteady.find((item) => item.date === point.date)?.stdevMs;
                  return (
                    <li key={`${point.date}-${point.bpm}`}>
                      <span>
                        「{songTopWhole.song.title}」{point.date.slice(5)} 走通 · {point.bpm} BPM
                      </span>
                      <span className="muted">
                        {steady === undefined ? "那天没判稳" : `±${Math.round(steady)} 毫秒`}
                      </span>
</li>
                  );
                })}
            </ul>
          )}
          <div className="song-stat-sort" role="group" aria-label="曲目列表怎么排">
            <button
              type="button"
              className={`chip${songSortRan ? " on" : ""}`}
              aria-pressed={songSortRan}
              aria-label="按走通次数排"
              onClick={() => setSongSortRan((value) => !value)}
            >
              按走通次数排
            </button>
          </div>
          <ul className="song-stat-list" data-song-stats="">
            {shownSongRows.map((row) => (
              <li key={row.song.id}>
                <span>{row.song.title}</span>
                <span className="muted song-stat-line">
                  旋律 {row.melodyBest > 0 ? `${row.melodyBest} BPM` : "—"}{" "}
                  <button
                    type="button"
                    className="judge-tag"
                    data-judge-level={row.melodyJudge ?? "none"}
                    title="点一下换判稳档位：默认 → 宽松 → 标准 → 严格"
                    onClick={() => cycleJudge(`${row.song.id}-melody`)}
                  >
                    {row.melodyJudge ? JUDGE_LEVEL_LABEL[row.melodyJudge] : "按默认"}
                  </button>
                  {" · 伴奏 "}
                  {row.strumBest > 0 ? `${row.strumBest} BPM` : "—"}{" "}
                  <button
                    type="button"
                    className="judge-tag"
                    data-judge-level={row.strumJudge ?? "none"}
                    title="点一下换判稳档位：默认 → 宽松 → 标准 → 严格"
                    onClick={() => cycleJudge(`${row.song.id}-strum`)}
                  >
                    {row.strumJudge ? JUDGE_LEVEL_LABEL[row.strumJudge] : "按默认"}
                  </button>
                  {row.runBest > 0 ? ` · 整首 ${row.runBest} BPM` : ""}{" "}
                  {row.runBest > 0 && (
                    <button
                      type="button"
                      className="judge-tag"
                      data-judge-level={row.runJudge ?? "none"}
                      title="点一下换判稳档位：默认 → 宽松 → 标准 → 严格"
                      onClick={() => cycleJudge(`${row.song.id}-run`)}
                    >
                      {row.runJudge ? JUDGE_LEVEL_LABEL[row.runJudge] : "按默认"}
                    </button>
                  )}
                  {row.wholeRuns > 0 ? ` · 走通 ${row.wholeRuns} 次` : ""} · 练 {row.sessions} 次
                  {row.lastAt ? ` · ${row.lastAt.slice(5)}` : ""}
                  {row.runSeg === undefined ? null : (
                    <>
                      {" · "}
                      <button
                        type="button"
                        className="song-row-seg"
                        title="点一下：按这一段圈回去，再走一遍"
                        onClick={() => {
                          const seg = row.runSeg;
                          if (seg === undefined) return;
                          goTo("songs", undefined, {
                            run: row.song.id,
                            from: String(seg.from),
                            to: String(seg.to),
                          });
                        }}
                      >
                        上次只练{" "}
                        {row.runSeg.from === row.runSeg.to
                          ? `第 ${row.runSeg.from} 小节`
                          : `第 ${row.runSeg.from}–${row.runSeg.to} 小节`}
                      </button>
                    </>
                  )}
                </span>
              </li>
            ))}
          </ul>
          {songSegGroups.length > 0 && (
            <>
              <h3 className="stat-sub">
                最常练的小段
                <span className="stat-sub-note">按曲目分开、按次数排；点一段就圈回去（v0.194.0）</span>
                {makeupCount > 0 && (
                  <button
                    type="button"
                    className="song-seg-makeup"
                    data-seg-makeup=""
                    aria-expanded={openMakeups}
                    title={makeupLeft > 0 ? `${makeupLeft} 首还没走完，点开看` : "点开看补的是哪几首"}
                    onClick={() => setOpenMakeups((value) => !value)}
                  >
                    本周补了 {makeupDays} 天
                    {makeupDone > 0 ? ` · ${makeupDone} 首走完` : ""}
                    {makeupLeft > 0 ? ` · ${makeupLeft} 首没走完` : ""}
                  </button>
                )}
              </h3>
              {/* 补的是哪几首（v0.204.0）：没走完的一行给「接着补」，不用再从「没练的那天」摸进去 */}
              {makeupCount > 0 && openMakeups && (
                <ul className="song-seg-makeups" data-seg-makeups="">
                  {shownMakeups.length === 0 && (
                    <li className="muted">{onlyMakeupLeft ? "这周补的都走完了。" : "这周还没补过。"}</li>
                  )}
                  {shownMakeups.map((item) => {
                    const song = SONGS.find((entry) => entry.id === item.songId);
                    // 那一天圈着练的是哪一段（v0.208.0）：补账只记了日期和曲目，
                    // 段信息还在跟练记录里——同一天写过 segHistory 的就按那段进去，
                    // 没写过才退回整首
                    const daySeg = songRows
                      .find((row) => row.song.id === item.songId)
                      ?.segHistory.find((seg) => seg.at === item.date);
                    // 上次停在第几小节（v0.211.0）：没走完的那笔账，点开补之前先知道练到哪
                    const stoppedAt = songRows.find((row) => row.song.id === item.songId)?.lastBar;
                    const enter = (): void => {
                      if (song === undefined) return;
                      goTo(
                        "songs",
                        undefined,
                        daySeg === undefined
                          ? { run: song.id }
                          : {
                              run: song.id,
                              from: String(daySeg.from),
                              to: String(daySeg.to),
                            },
                      );
                    };
                    return (
                      <li key={`${item.date}-${item.songId}`} className="song-seg-makeup-row">
                        {/* 走完的打个勾（v0.209.0）：清单里一眼看出哪笔账结了；
                            v0.210.0 起有勾的也能点——打错了勾退回去，不用等下次练 */}
                        <button
                          type="button"
                          className={`song-seg-makeup-check${item.done === true ? " on" : ""}`}
                          aria-pressed={item.done === true}
                          aria-label={
                            item.done === true
                              ? `撤回「${song?.title ?? item.songId} ${item.date.slice(5)}」的走完标记`
                              : `把「${song?.title ?? item.songId} ${item.date.slice(5)}」标成走完`
                          }
                          title={item.done === true ? "点一下撤回这个勾" : "点一下标成走完"}
                          onClick={() => {
                            setMakeupDone(item.songId, item.date, item.done !== true);
                            setMakeupBump((value) => value + 1);
                          }}
                        >
                          {item.done === true ? "✓" : ""}
                        </button>
                        <span className="song-seg-makeup-date">{item.date.slice(5)}</span>
                        {/* 曲名本身也是入口（v0.206.0）：想再练这首，不必绕到「接着补」 */}
                        {song === undefined ? (
                          <span className="song-seg-makeup-name">{item.songId}</span>
                        ) : (
                          <button
                            type="button"
                            className="song-seg-makeup-name"
                            title={
                              daySeg === undefined
                                ? `进「${song.title}」整首连弹`
                                : `按 ${item.date.slice(5)} 圈的第 ${daySeg.from}–${daySeg.to} 小节练`
                            }
                            onClick={enter}
                          >
                            {song.title}
                          </button>
                        )}
                        <span className="muted">{item.done === true ? "走完了" : "没走完"}</span>
                        {item.done !== true && stoppedAt !== undefined && (
                          /* 点一下从那一节开始跟练（v0.212.0）：不用再从第一小节摸过去 */
                          <button
                            type="button"
                            className="song-seg-makeup-stopped"
                            title={`从第 ${stoppedAt} 节开始跟练`}
                            onClick={() =>
                              goTo("songs", undefined, {
                                run: item.songId,
                                from: String(stoppedAt),
                                to: String(stoppedAt),
                              })
                            }
                          >
                            上次停在第 {stoppedAt} 节
                          </button>
                        )}
                        {item.done !== true && song !== undefined && (
                          <button
                            type="button"
                            className="song-seg-makeup-go"
                            title={`接着补：${song.title} 整首连弹`}
                            onClick={() => {
                              // 「接着补」也记一笔（v0.205.0）：今天这次算今天的账，不然一周下来
                              // 只看见「补了 1 首」，看不出反复补过几次
                              addMakeup(song.id, today);
                              setMakeupBump((value) => value + 1);
                              goTo("songs", undefined, { run: song.id });
                            }}
                          >
                            接着补
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
              <div className="song-seg-groups" data-song-segs="">
                {songSegGroups.map((group) => (
                  <section className="song-seg-group" key={group.song.id}>
                    <h4 className="song-seg-song">
                      {group.song.title}
                      <span className="muted">
                        {" · "}圈着练过 {group.total} 次
                        {group.week.minutes > 0 && (
                          <>
                            {" · "}
                            <button
                              type="button"
                              className="song-seg-week"
                              aria-expanded={openWeek === group.song.id}
                              title="点一下看这周是哪几天练的"
                              onClick={() =>
                                setOpenWeek((current) =>
                                  current === group.song.id ? null : group.song.id,
                                )
                              }
                            >
                              这周 {group.week.minutes} 分钟 / {group.week.days} 天
                            </button>
                          </>
                        )}
                      </span>
                    </h4>
                    {openWeek === group.song.id && (
                      <ul className="song-seg-week-list" data-seg-week={group.song.id}>
                        {group.weekDays.map((item) => {
                          const dayRange = item.range;
                          // 没练的日子只占一行灰字（v0.201.0）：一眼看出断了哪几天
                          if (item.rest) {
                            return (
                              <li key={item.date} className="song-seg-week-rest" data-seg-rest="">
                                {/* 没练的日子也能顺手补一首（v0.202.0）：按整首连弹进去，不用先想练哪段。
                                    文字只留「没练」，后面跟一枚小箭头，七行并排时不至于一屏幕「补一首」 */}
                                <button
                                  type="button"
                                  className="song-seg-rest-go"
                                  title={`${group.song.title} 那天没练：现在补一首整首连弹`}
                                  aria-label={`${group.song.title} 那天没练：现在补一首整首连弹`}
                                  onClick={() => {
                                    // 记一笔「这周补了几首」（v0.203.0）：只记日期与曲目，不记快慢
                                    addMakeup(group.song.id, today);
                                    setMakeupBump((value) => value + 1);
                                    goTo("songs", undefined, { run: group.song.id });
                                  }}
                                >
                                  <span>{item.date.slice(5)} · 没练</span>
                                  <span className="song-seg-rest-icon" aria-hidden="true">
                                    ↻
                                  </span>
                                </button>
                              </li>
                            );
                          }
                          return (
                            <li key={item.date}>
                              <button
                                type="button"
                                className="song-seg-day"
                                title="点一下看那天练了什么"
                                onClick={() => openDay(item.date)}
                              >
                                {item.date.slice(5)} ·{" "}
                                {item.minutes > 0 ? `${Math.round(item.minutes)} 分钟` : "不到一分钟"}
                              </button>
                              {/* 那天把某一拍的「该落」拖过（v0.215.0）：写在日期后面，一眼看得见。
                                  v0.216.0：点一下列出改的是哪几拍、挪了多少、容差多宽。
                                  不能嵌在日期按钮里（button 套 button 不合法） */}
                              {tunedBeatsOf(item.date).length > 0 && (
                                <button
                                  type="button"
                                  className="song-seg-day-tuned"
                                  data-song-tuned=""
                                  aria-expanded={tunedDay === item.date}
                                  title="点一下看改的是哪几拍"
                                  onClick={() => setTunedDay((current) => (current === item.date ? null : item.date))}
                                >
                                  调过 {tunedBeatsOf(item.date).length} 拍
                                </button>
                              )}
                              {tunedDay === item.date && (
                                <ul className="song-seg-tuned-list" data-tuned-list="">
                                  {tuningEntriesOf(item.date).map((entry) => (
                                    <li key={entry.beat}>
                                      第 {entry.beat + 1} 拍 ·{" "}
                                      {entry.shiftMs === 0
                                        ? "该落在拍点上"
                                        : entry.shiftMs > 0
                                          ? `该落后挪 ${entry.shiftMs} 毫秒`
                                          : `该落前挪 ${Math.abs(entry.shiftMs)} 毫秒`}{" "}
                                      · 容差 ±{entry.tolMs} 毫秒
                                    </li>
                                  ))}
                                </ul>
                              )}
                              {(dayRange !== undefined || item.fastest !== null) && (
                                <button
                                  type="button"
                                  className="song-seg-day-go"
                                  title={
                                    item.whole
                                      ? `按那天最快的整首走一遍${item.fastest === null ? "" : `（${item.fastest.bpm} BPM）`}`
                                      : `按那天最快的一条圈回去${item.fastest === null ? "" : `（${item.fastest.bpm} BPM）`}`
                                  }
                                  aria-label={`按 ${item.date} 那天最快的一条${item.whole ? "整首" : ""}圈回去`}
                                  onClick={() =>
                                    goTo("songs", undefined, {
                                      run: group.song.id,
                                      ...(dayRange === undefined
                                        ? {}
                                        : { from: String(dayRange.from), to: String(dayRange.to) }),
                                      // 那天最快那次的速度一起带过去（v0.199.0）：进去就从那个速度起练
                                      ...(item.fastest === null
                                        ? {}
                                        : { bpm: String(item.fastest.bpm) }),
                                    })
                                  }
                                >
                                  {item.whole ? "整首" : "圈回"}
                                </button>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                    <ul className="song-seg-list">
                      {group.rows.map((item) => {
                        const range =
                          item.seg.from === item.seg.to
                            ? String(item.seg.from)
                            : `${item.seg.from}–${item.seg.to}`;
                        const pace = item.pace;
                        const series = item.series;
                        // 两个点以上才画折线（v0.195.0）：一个点看不出走势
                        const spark =
                          series.length >= 2
                            ? sparklineOf(
                                series.map((point) => point.bpm),
                                64,
                                18,
                                2,
                              )
                            : null;
                        const lastDot = spark === null ? null : spark.dots[spark.dots.length - 1];
                        // 这一段里最稳的那一遍（v0.197.0）：空心圈标出来，跟走通速度曲线一个画法
                        const bestIndex =
                          item.bestStdev === null
                            ? -1
                            : series.findIndex((point) => point.date === item.bestStdev?.date);
                        const bestDot =
                          spark !== null && bestIndex >= 0 ? spark.dots[bestIndex] : undefined;
                        // 这一段里最快的那一遍（v0.198.0）：蓝色方块，跟走通速度曲线一个画法
                        const fastIndex =
                          item.fastRun === null
                            ? -1
                            : series.findIndex((point) => point.date === item.fastRun?.date);
                        const fastDot =
                          spark !== null && fastIndex >= 0 ? spark.dots[fastIndex] : undefined;
                        // 标记贴着上下边时要留在框里（v0.200.0）：圈半径 2.8、方块 4，留够内边距
                        const inside = (dot: { x: number; y: number }): { x: number; y: number } => ({
                          x: Math.min(62, Math.max(2.4, dot.x)),
                          y: Math.min(14.6, Math.max(3.4, dot.y)),
                        });
                        const bestSpot = bestDot === undefined ? undefined : inside(bestDot);
                        const fastSpot = fastDot === undefined ? undefined : inside(fastDot);
                        // 只画一种标记时（v0.201.0）另一个不画、也不参与错开
                        const bestShow = markFilter !== "fast";
                        const fastShow = markFilter !== "best";
                        // 最快与最稳落在同一天时错开画（v0.199.0）：方块往右上挪 2.6；
                        // 那条线贴着顶边时改成往下挪，否则方块会被 viewBox 裁掉上半截。
                        const fastStacked = fastShow && bestShow && fastIndex >= 0 && fastIndex === bestIndex;
                        // 错开 3.6：比圈半径 2.8 再远一点，否则方块会压在圈里面（v0.200.0）；
                        // 靠边时换相反方向，两边都贴边就只往内挪
                        const fastBaseX = fastSpot?.x ?? 0;
                        const fastBaseY = fastSpot?.y ?? 0;
                        const fastDirX = fastStacked ? (fastBaseX + 3.6 <= 61.6 ? 3.6 : -3.6) : 0;
                        const fastDirY = fastStacked ? (fastBaseY - 3.6 >= 3.4 ? -3.6 : 3.6) : 0;
                        const fastX = Math.min(61.6, Math.max(2.4, fastBaseX + fastDirX));
                        const fastY = Math.min(14.6, Math.max(3.4, fastBaseY + fastDirY));
                        const firstRun = series[0];
                        const lastRun = series[series.length - 1];
                        // 掉得最狠的那一遍（v0.206.0）：逐次记录里给它点个红点，灰字不够醒目
                        const worstDrop = item.runs.reduce<number>((worst, run, index) => {
                          if (index === 0) return worst;
                          const delta = run.bpm - item.runs[index - 1].bpm;
                          return delta < worst ? delta : worst;
                        }, 0);
                        return (
                          <li
                            className="song-seg-entry"
                            key={`${group.song.id}-${item.seg.from}-${item.seg.to}`}
                          >
                            <div className="song-seg-item">
                            <button
                              type="button"
                              className={`song-seg-row${justRestored === `${group.song.id}-${item.seg.from}-${item.seg.to}` ? " just-restored" : ""}`}
                              title="点一下：按这一段圈回去，再走一遍"
                              onClick={() =>
                                goTo("songs", undefined, {
                                  run: group.song.id,
                                  from: String(item.seg.from),
                                  to: String(item.seg.to),
                                })
                              }
                            >
                              <span>第 {range} 小节</span>
                              {justRestored === `${group.song.id}-${item.seg.from}-${item.seg.to}` && (
                                <span className="song-seg-just">刚恢复</span>
                              )}
                              {pace !== null && (
                                <span className="song-seg-pace">
                                  {pace.bpm} BPM
                                  {pace.delta === null
                                    ? ""
                                    : pace.delta > 0
                                      ? `（比上次快 ${pace.delta}）`
                                      : pace.delta < 0
                                        ? `（比上次慢 ${Math.abs(pace.delta)}）`
                                        : "（跟上次一样快）"}
                                </span>
                              )}
                            </button>
                            {/* 这一段一共练过几次（v0.203.0）：点一下列出每次是哪天、多稳 */}
                            <button
                              type="button"
                              className={`song-seg-count${openRuns === `${group.song.id}-${item.seg.from}-${item.seg.to}` ? " on" : ""}`}
                              aria-expanded={openRuns === `${group.song.id}-${item.seg.from}-${item.seg.to}`}
                              title={`看这 ${item.seg.times ?? 1} 次都是哪几天`}
                              onClick={() =>
                                setOpenRuns((current) =>
                                  current === `${group.song.id}-${item.seg.from}-${item.seg.to}`
                                    ? null
                                    : `${group.song.id}-${item.seg.from}-${item.seg.to}`,
                                )
                              }
                            >
                              {item.seg.times ?? 1} 次
                            </button>
                            {/* 点这一小段最近练的那天（v0.201.0）：直接看热力图里那天练了什么 */}
                            <button
                              type="button"
                              className="song-seg-last"
                              title="点一下看那天练了什么"
                              onClick={() => openDay(lastRun?.date ?? item.seg.at)}
                            >
                              最近一次 {(lastRun?.date ?? item.seg.at).slice(5)}
                            </button>
                            {spark !== null && lastDot !== null && firstRun !== undefined && (
                              <svg
                                className="song-seg-curve"
                                viewBox="0 0 64 18"
                                role="button"
                                tabIndex={0}
                                aria-label={`${group.song.title} 第 ${range} 小节：${firstRun.date.slice(5)} 的 ${firstRun.bpm} BPM，到 ${lastRun.date.slice(5)} 的 ${lastRun.bpm} BPM，练过 ${series.length} 次${item.bestStdev === null ? "" : `；最稳的是 ${item.bestStdev.date.slice(5)}（±${Math.round(item.bestStdev.stdevMs)} 毫秒）`}${item.fastRun === null ? "" : `；最快的是 ${item.fastRun.date.slice(5)}（${item.fastRun.bpm} BPM）`}；点一下听那一遍的录音`}
                                onClick={(event) =>
                                  playSegmentRun(
                                    group.song.title,
                                    range,
                                    series,
                                    segmentIndexAt(series.length, event.currentTarget, event.clientX),
                                  )
                                }
                                onKeyDown={(event: KeyboardEvent<SVGSVGElement>) => {
                                  if (event.key !== "Enter" && event.key !== " ") return;
                                  event.preventDefault();
                                  playSegmentRun(group.song.title, range, series, series.length - 1);
                                }}
                              >
                                <title>点一下听那一遍的录音（判稳时勾过「录下来」才有）</title>
                                <path d={spark.d} />
                                {bestSpot !== undefined && bestShow && (
                                  <circle
                                    className="song-seg-best"
                                    cx={bestSpot.x}
                                    cy={bestSpot.y}
                                    r={2.8}
                                    // 最稳那枚圈自己也点得动（v0.203.0）：点折线是按最近点猜，
                                    // 圈常常跟按下的位置差半格，对着圈点才准
                                    onClick={(event) => {
                                      event.stopPropagation();
                                      playSegmentRun(group.song.title, range, series, bestIndex);
                                    }}
                                  >
                                    <title>点一下听最稳的那一遍</title>
                                  </circle>
                                )}
                                {fastSpot !== undefined && fastShow && (
                                  <rect
                                    className="song-seg-fast"
                                    x={fastX - 2}
                                    y={fastY - 2}
                                    width={4}
                                    height={4}
                                  />
                                )}
                                <circle className="song-seg-lastdot" cx={lastDot.x} cy={lastDot.y} r={1.8} />
                              </svg>
                            )}
                            <button
                              type="button"
                              className="song-seg-drop"
                              aria-label={`不再列「${group.song.title} 第 ${range} 小节」这一段`}
                              title="划掉这段：不再进这张列表（能撤销）"
                              onClick={() => {
                                // 记录存在 `${song.id}-run` 这条上（整首连弹），不是 song.id
                                const dropped = dropSegment(
                                  `${group.song.id}-run`,
                                  group.song.title,
                                  item.seg.from,
                                  item.seg.to,
                                );
                                if (dropped === null) return;
                                setSegUndo(dropped);
                                setSegBump((value) => value + 1);
                              }}
                            >
                              ×
                            </button>
                            </div>
                            {/* 逐次记录（v0.203.0）：点「N 次」展开，每次一行，点一行看那天练了什么 */}
                            {openRuns === `${group.song.id}-${item.seg.from}-${item.seg.to}` && (
                              <ul className="song-seg-runs" data-seg-runs="">
                                {item.runs.length === 0 && (
                                  <li className="muted">这一段还没单独记过判稳。</li>
                                )}
                                {item.runs.map((run, runIndex) => {
                                  const previousRun = item.runs[runIndex - 1];
                                  // 跟上一遍比速度（v0.205.0）：这一列本来就是按时间排的，
                                  // 相邻两条一减就知道是快了还是掉了
                                  const deltaBpm =
                                    previousRun === undefined ? null : run.bpm - previousRun.bpm;
                                  const slowest =
                                    deltaBpm !== null && deltaBpm < 0 && deltaBpm === worstDrop;
                                  const runKey = `${group.song.id}-${run.date}`;
                                  const beatsOpen = openBeats === runKey;
                                  return (
                                  <li key={run.date} className="song-seg-run-item">
                                    {/* 「最慢一遍」单独是个按钮（v0.208.0）：点它跟点整行是同一个动作，
                                        但它自己也能聚焦——停在键盘上时看得见停在哪儿 */}
                                    {slowest && (
                                      <button
                                        type="button"
                                        className="song-seg-run-slow-btn"
                                        aria-expanded={beatsOpen}
                                        title={beatsOpen ? "收起逐拍" : "点一下看这一遍的逐拍"}
                                        onClick={() =>
                                          setOpenBeats((current) =>
                                            current === runKey ? null : runKey,
                                          )
                                        }
                                      >
                                        <span
                                          className="song-seg-run-slow"
                                          title="这一遍比上一遍慢得最多"
                                          aria-hidden="true"
                                        />
                                        <span className="song-seg-run-slow-tag">最慢一遍</span>
                                      </button>
                                    )}
                                    {/* 点一次直接按那天的速度与区间开练（v0.204.0）：记录都在这儿了，
                                        不必再回曲目页选段、改速度 */}
                                    <button
                                      type="button"
                                      className="song-seg-run-row"
                                      title={`按 ${run.date.slice(5)} 的 ${run.bpm} BPM 再练这一段`}
                                      onClick={() =>
                                        goTo("songs", undefined, {
                                          run: group.song.id,
                                          bpm: String(run.bpm),
                                          from: String(item.seg.from),
                                          to: String(item.seg.to),
                                        })
                                      }
                                    >
                                      {run.date.slice(5)} · {run.bpm} BPM · ±
                                      {Math.round(run.stdevMs)} 毫秒
                                      {deltaBpm !== null && deltaBpm !== 0 && (
                                        <span
                                          className={`song-seg-run-delta${deltaBpm > 0 ? " up" : " down"}`}
                                          title="点一下：按这一天的速度再练这一段"
                                        >
                                          {deltaBpm > 0 ? `快 ${deltaBpm}` : `慢 ${Math.abs(deltaBpm)}`}
                                        </span>
                                      )}
                                      {deltaBpm === 0 && (
                                        <span className="song-seg-run-delta">持平</span>
                                      )}
                                    </button>
                                    {/* 想看那天练了什么：日期单独一枚小按钮，不用挤在整行里 */}
                                    <button
                                      type="button"
                                      className="song-seg-run-day"
                                      title="看那天练了什么"
                                      aria-label={`看 ${run.date.slice(5)} 那天练了什么`}
                                      onClick={() => openDay(run.date)}
                                    >
                                      那天
                                    </button>
                                    {/* 逐拍明细（v0.209.0）：判稳时存过 offsets 才画得出来；
                                        点「最慢一遍」展开，图「偏得最多的一拍」一眼看见 */}
                                    {beatsOpen && (
                                      <div className="song-seg-beats" data-seg-beats="">
                                        {(() => {
                                          const saved = loadRuns().find(
                                            (item) =>
                                              item.date === run.date &&
                                              Math.round(item.bpm) === run.bpm,
                                          );
                                          const offsets = saved?.offsets ?? [];
                                          if (offsets.length === 0) {
                                            return (
                                              <p className="song-seg-beat-none">
                                                这一遍没存逐拍数据——判稳时在面板里勾上「录下来」才有。
                                              </p>
                                            );
                                          }
                                          const loopKey = `${group.song.id}-${run.date}`;
                                          const slowBeat = offsets.reduce(
                                            (worst, offset, index) =>
                                              Math.abs(offset) > Math.abs(offsets[worst] ?? 0)
                                                ? index
                                                : worst,
                                            0,
                                          );
                                          return (
                                            <>
                                              {/* 一句提示（v0.210.0）：药丸本身不像按钮，写清楚能点 */}
                                              <p className="song-seg-beat-hint">
                                                点一拍，只听那一拍；要反复跟，让它循环。空格开始/停，[ ] 换拍。
                                                {waved !== null && beatLoop?.key === loopKey && (
                                                  <span className="song-seg-beat-tune-note">
                                                    「该落」{waved.shiftMs === 0 ? "在拍点上" : waved.shiftMs > 0 ? `往后挪了 ${waved.shiftMs} 毫秒` : `往前挪了 ${Math.abs(waved.shiftMs)} 毫秒`}
                                                    ，容差 ±{waved.tolMs} 毫秒——拖虚线或带子边能改。
                                                    {waved.shiftMs !== 0 && (
                                                      <button
                                                        type="button"
                                                        className="song-seg-beat-apply"
                                                        title={`这一套的每一拍都按这个距离挪（共 ${offsets.length} 拍）`}
                                                        onClick={() => {
                                                          const count = saveTuningAll(
                                                            waved.run.date,
                                                            waved.run.bpm,
                                                            offsets.length,
                                                            waved.shiftMs,
                                                          );
                                                          setBeatWave((current) => (current === null ? current : { ...current }));
                                                          setBeatTuneNote(`这一套 ${count} 拍都挪了 ${waved.shiftMs} 毫秒。`);
                                                        }}
                                                      >
                                                        整套都挪 {waved.shiftMs} 毫秒
                                                      </button>
                                                    )}
                                                    {/* 精确输入（v0.216.0）：拖是粗调，填毫秒是细调 */}
                                                    <label className="beat-tune-exact-field">
                                                      整套挪
                                                      <input
                                                        className="beat-tune-exact"
                                                        data-tune-exact=""
                                                        type="number"
                                                        inputMode="numeric"
                                                        min={-300}
                                                        max={300}
                                                        step={1}
                                                        value={beatExact}
                                                        aria-label="整套挪多少毫秒"
                                                        onChange={(event) => setBeatExact(event.target.value)}
                                                      />
                                                      毫秒
                                                    </label>
                                                    <button
                                                      type="button"
                                                      className="beat-tune-set"
                                                      data-tune-set=""
                                                      onClick={() => {
                                                        const value = parseShiftInput(beatExact);
                                                        if (value === null) {
                                                          setBeatTuneNote("填 −300 到 300 之间的整数。");
                                                          return;
                                                        }
                                                        const count = saveTuningAll(
                                                          waved.run.date,
                                                          waved.run.bpm,
                                                          offsets.length,
                                                          value,
                                                        );
                                                        setBeatWave((current) => (current === null ? current : { ...current }));
                                                        setBeatTuneNote(`这一套 ${count} 拍都挪了 ${value} 毫秒。`);
                                                      }}
                                                    >
                                                      应用
                                                    </button>
                                                  </span>
                                                )}
                                                {beatTuneNote !== null && (
                                                  <span className="song-seg-beat-tune-done" role="status">{beatTuneNote}</span>
                                                )}
                                              </p>
                                              <div className="song-seg-beat-head">
                                                <button
                                                  type="button"
                                                  className={`chip song-seg-beat-loop${beatLoop?.key === loopKey ? " on" : ""}`}
                                                  aria-pressed={beatLoop?.key === loopKey}
                                                  title="反复放这一拍，手上跟着摆"
                                                  onClick={() =>
                                                    toggleBeatLoop(
                                                      loopKey,
                                                      group.song.title,
                                                      run.date,
                                                      run.bpm,
                                                      beatLoop?.key === loopKey
                                                        ? beatLoop.beat
                                                        : slowBeat,
                                                    )
                                                  }
                                                >
                                                  {beatLoop?.key === loopKey ? "停循环" : "循环这一拍"}
                                                </button>
                                              </div>
                                              {/* 放大这一拍的波形（v0.212.0）：竖线跟到哪儿就是放到哪儿 */}
                                              {beatLoop?.key === loopKey && waved !== null && waved.key === loopKey && (
                                                <svg
                                                  className="song-seg-beat-wave"
                                                  viewBox="0 0 220 34"
                                                  preserveAspectRatio="none"
                                                  role="group"
                                                  aria-label={`第 ${beatLoop.beat + 1} 拍的波形：灰虚线是该落的位置（拖动可改），中间的带子是容差，竖线跟着放`}
                                                  data-beat-wave=""
                                                >
                                                  <path d={waved.path} />
                                                  {/* 容差带（v0.214.0）：带边能拖，宽一点前后多少毫秒都算在拍上 */}
                                                  <rect
                                                    className="song-seg-beat-band"
                                                    x={waved.bandLeft}
                                                    y={1}
                                                    width={waved.bandWidth}
                                                    height={32}
                                                  >
                                                    <title>容差带：拖右边沿调宽窄</title>
                                                  </rect>
                                                  {/* 该落在哪儿（虚线）与手上实际落在哪儿（实线），v0.213.0 */}
                                                  <line
                                                    className="song-seg-beat-grid"
                                                    x1={waved.gridX}
                                                    x2={waved.gridX}
                                                    y1={1}
                                                    y2={33}
                                                  />
                                                  {/* 两个手柄分开落点（v0.214.0）：「该落」在下半边，容差边沿在上半边，
                                                      否则容差小的时候两个热区会叠在一起，拖虚线变成改容差 */}
                                                  <rect
                                                    className="song-seg-beat-tune"
                                                    data-tune="target"
                                                    x={waved.gridX - 5}
                                                    y={11}
                                                    width={10}
                                                    height={22}
                                                    onPointerDown={(event) => startTune(event, "target")}
                                                  >
                                                    <title>拖我改「该落」的位置：这一拍本来就晚一点时用</title>
                                                  </rect>
                                                  <rect
                                                    className="song-seg-beat-tune"
                                                    data-tune="tol"
                                                    x={waved.bandLeft + waved.bandWidth - 6}
                                                    y={1}
                                                    width={12}
                                                    height={10}
                                                    onPointerDown={(event) => startTune(event, "tol")}
                                                  >
                                                    <title>拖我改容差：前后多少毫秒以内算在拍上</title>
                                                  </rect>
                                                  {waved.hitBase !== null && (
                                                    <line
                                                      className={`song-seg-beat-hit${waved.late ? " late" : " early"}`}
                                                      x1={waved.hitBase}
                                                      x2={waved.hitBase}
                                                      y1={6}
                                                      y2={28}
                                                    >
                                                      <title>{waved.late ? "这一下比拍子晚了" : "这一下比拍子早了"}</title>
                                                    </line>
                                                  )}
                                                  <line
                                                    className="song-seg-beat-playhead"
                                                    x1={beatPlayhead * 220}
                                                    x2={beatPlayhead * 220}
                                                    y1={1}
                                                    y2={33}
                                                  />
                                                </svg>
                                              )}
                                              <ul className="song-seg-beat-list">
                                              {offsets.map((offset, beatIndex) => (
                                                <li key={beatIndex}>
                                                  {/* 点一拍只听这一拍（v0.210.0）：整遍听太吵，先找最偏的那下；
                                                      正在循环时点另一拍就换成那一拍（v0.211.0） */}
                                                  <button
                                                    type="button"
                                                    className={`song-seg-beat${offset < 0 ? " early" : offset > 0 ? " late" : ""}${beatLoop?.key === loopKey && beatLoop.beat === beatIndex ? " on" : ""}`}
                                                    title={`听第 ${beatIndex + 1} 拍（${run.date.slice(5)} · ${run.bpm} BPM）`}
                                                    aria-label={`听第 ${beatIndex + 1} 拍，${offset < 0 ? `抢 ${Math.abs(offset)}` : offset > 0 ? `拖 ${offset}` : "准"}毫秒`}
                                                    onClick={() => {
                                                      if (beatLoop !== null) {
                                                        toggleBeatLoop(
                                                          loopKey,
                                                          group.song.title,
                                                          run.date,
                                                          run.bpm,
                                                          beatIndex,
                                                        );
                                                        return;
                                                      }
                                                      playBeatAudio(
                                                        group.song.title,
                                                        run.date,
                                                        run.bpm,
                                                        beatIndex,
                                                      );
                                                    }}
                                                  >
                                                    第 {beatIndex + 1} 拍
                                                    {offset < 0
                                                      ? ` 抢 ${Math.abs(offset)}`
                                                      : offset > 0
                                                        ? ` 拖 ${offset}`
                                                        : " 准"}
                                                    <span className="song-seg-beat-ms">毫秒</span>
                                                  </button>
                                                </li>
                                              ))}
                                              </ul>
                                            </>
                                          );
                                        })()}
                                        <button
                                          type="button"
                                          className="btn-quiet song-seg-beat-go"
                                          title={`按 ${run.date.slice(5)} 的 ${run.bpm} BPM 再练这一段`}
                                          onClick={() =>
                                            goTo("songs", undefined, {
                                              run: group.song.id,
                                              bpm: String(run.bpm),
                                              from: String(item.seg.from),
                                              to: String(item.seg.to),
                                            })
                                          }
                                        >
                                          按这一天再练
                                        </button>
                                      </div>
                                    )}
                                  </li>
                                  );
                                })}
                              </ul>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                ))}
              </div>
              {/* 图例放在曲线下方（v0.200.0）：标记贴着上下边时，压在曲线里会看不清；
                  点一下只画一种（v0.201.0） */}
              <div className="song-seg-legend" data-seg-legend="">
                <svg viewBox="0 0 20 10" aria-hidden="true">
                  <circle className="song-seg-key-best" cx={5} cy={5} r={2.8} />
                  <rect className="song-seg-key-fast" x={12} y={3} width={4} height={4} />
                </svg>
                <button
                  type="button"
                  className={`song-seg-key${markFilter === "best" ? " on" : ""}`}
                  aria-pressed={markFilter === "best"}
                  title="只在图上留空心圈（最稳那一遍）"
                  onClick={() => toggleMark("best")}
                >
                  最稳
                </button>
                <button
                  type="button"
                  className={`song-seg-key${markFilter === "fast" ? " on" : ""}`}
                  aria-pressed={markFilter === "fast"}
                  title="只在图上留蓝方块（最快那一边）"
                  onClick={() => toggleMark("fast")}
                >
                  最快
                </button>
                <span className="muted">
                  {markFilter === "both"
                    ? "空心圈是最稳的那一遍，蓝方块是最快的；点折线听那一遍的录音"
                    : markFilter === "best"
                      ? "现在只画空心圈（最稳的那一遍），再点一次两个都画"
                      : "现在只画蓝方块（最快的那一遍），再点一次两个都画"}
                </span>
              </div>
              {segAudioNote !== null && (
                <p className="song-seg-note" role="status">
                  {segAudioNote}
                </p>
              )}
            </>
          )}
          {mutedSegRows.length > 0 && (
            <>
              <h3 className="stat-sub">
                划掉的段
                <span className="stat-sub-note">点一下放回上面那张列表（v0.196.0）</span>
              </h3>
              <ul className="song-seg-mutes" data-seg-mutes="">
                {mutedSegRows.map((item) => {
                  const range =
                    item.seg.from === item.seg.to
                      ? item.seg.from
                      : `${item.seg.from}–${item.seg.to}`;
                  return (
                    <li key={`${item.song.id}-${item.seg.from}-${item.seg.to}`}>
                      <button
                        type="button"
                        className="song-seg-mute-row"
                        title="点一下：恢复这一段，重新进「最常练的小段」"
                        onClick={() => {
                          const songId = `${item.song.id}-run`;
                          // 先留一份恢复前的记录（v0.198.0）：恢复错了能整条退回去
                          const before = snapshotRecord(songId);
                          unmuteSegment(songId, item.seg.from, item.seg.to, today);
                          setRestoreUndo({
                            songId,
                            title: item.song.title,
                            from: item.seg.from,
                            to: item.seg.to,
                            record: before,
                          });
                          setJustRestored(`${item.song.id}-${item.seg.from}-${item.seg.to}`);
                          setSegBump((value) => value + 1);
                        }}
                      >
                        <span>
                          {item.song.title} 第 {range} 小节
                        </span>
                        <span className="muted">
                          {item.seg.times !== undefined ? `练过 ${item.seg.times} 次` : "已划掉"}
                          {item.seg.at !== undefined
                            ? ` · ${item.seg.at.slice(5)} ${WEEKDAYS[weekdayIndex(item.seg.at)]}`
                            : ""}
                        </span>
                        <span className="song-seg-restore">恢复</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
          {wholeCurves.length > 0 && (
            <>
              <h3 className="stat-sub">
                走通速度
                <span className="stat-sub-note">每次走完整首记一个点（v0.184.0）</span>
              </h3>
              {judgeOnlyCount > 0 && (
                <div className="whole-filter" role="group" aria-label="走通速度怎么筛">
                  <button
                    type="button"
                    className={`chip${judgeOnly ? " on" : ""}`}
                    aria-pressed={judgeOnly}
                    onClick={() =>
                      setJudgeOnly((current) => {
                        const next = !current;
                        saveSettings({ ...loadSettings(), songJudgeOnly: next });
                        return next;
                      })
                    }
                  >
                    只看判过稳 {judgeOnlyCount} 首
                  </button>
                </div>
              )}
              {judgeOnly && shownWholeCurves.length === 0 && (
                <p className="hint">还没有哪一首的走通判过稳——先在「跟练」里勾上「录下来自动判稳」。</p>
              )}
              <ul className="whole-curves" data-whole-curves="">
                {shownWholeCurves.map((row) => {
                  const points = pointsOf(row);
                  const spark = sparklineOf(
                    points.map((point) => point.bpm),
                    120,
                    30,
                  );
                  const first = points[0];
                  const last = points[points.length - 1];
                  // 走通里判过稳的那几次，挑标准差最小的一个（v0.186.0）
                  // v0.191.0：把那一遍圈住的小节区间一起记下来，「再走一遍」照着同一段来
                  const bestSteady = points.reduce<{
                    index: number;
                    date: string;
                    stdevMs: number;
                    bpm: number;
                    fromBar?: number;
                    toBar?: number;
                  } | null>(
                    (best, point, index) => {
                      const steadyRun = row.runSteady.find((item) => item.date === point.date);
                      if (steadyRun === undefined) return best;
                      const steady = steadyRun.stdevMs;
                      if (!best || steady < best.stdevMs) {
                        return {
                          index,
                          date: point.date,
                          stdevMs: steady,
                          bpm: point.bpm,
                          ...(steadyRun.fromBar !== undefined && steadyRun.toBar !== undefined
                            ? { fromBar: steadyRun.fromBar, toBar: steadyRun.toBar }
                            : {}),
                        };
                      }
                      return best;
                    },
                    null,
                  );
                  // 「再走一遍」带过去的查询串：速度 + 那一遍圈住的小节（只有真的圈过才带）
                  const bestQuery =
                    bestSteady === null
                      ? null
                      : {
                          run: row.song.id,
                          bpm: String(bestSteady.bpm),
                          ...(bestSteady.fromBar !== undefined && bestSteady.toBar !== undefined
                            ? { from: String(bestSteady.fromBar), to: String(bestSteady.toBar) }
                            : {}),
                        };
                  const open = wholePickId === row.song.id;
                  return (
                    <li key={row.song.id}>
                      <div className="whole-row">
                        <button
                          type="button"
                          className="whole-name"
                          aria-expanded={open}
                          aria-label={`${row.song.title} 的走通速度：${first.date} 的 ${first.bpm} BPM，到 ${last.date} 的 ${last.bpm} BPM，共 ${points.length} 次。点开看每一次`}
                          onClick={() => setWholePickId((current) => (current === row.song.id ? null : row.song.id))}
                        >
                          {row.song.title}
                        </button>
                        <svg
                          className="curve-svg whole-curve-svg"
                          viewBox="0 0 120 30"
                          role="group"
                          aria-label={`${row.song.title} 的走通速度折线${
                            bestSteady === null
                              ? ""
                              : `，最稳的一遍是 ${bestSteady.date} 的 ${bestSteady.bpm} BPM`
                          }`}
                        >
                          <path d={spark.d} />
                          {bestSteady !== null && spark.dots[bestSteady.index] && (
                            <g
                              className="whole-best-hit"
                              role="button"
                              tabIndex={0}
                              aria-label={`按最稳那一遍（${bestSteady.date} · ${bestSteady.bpm} BPM）再走一遍；长按看那天的判稳细节`}
                              onPointerDown={() => {
                                if (bestHoldRef.current.timer !== null) {
                                  window.clearTimeout(bestHoldRef.current.timer);
                                }
                                bestHoldRef.current.fired = false;
                                bestHoldRef.current.timer = window.setTimeout(() => {
                                  bestHoldRef.current.timer = null;
                                  bestHoldRef.current.fired = true;
                                  const run = steadyRuns.find(
                                    (item) => item.date === bestSteady.date && item.bpm === bestSteady.bpm,
                                  );
                                  const parts = [
                                    `最稳那一遍：${bestSteady.date.slice(5)} · ${bestSteady.bpm} BPM · ±${Math.round(bestSteady.stdevMs)} 毫秒`,
                                    ...(run
                                      ? [
                                          `${run.bars} 小节`,
                                          `漂移 ${run.driftMsPerBeat.toFixed(1)} 毫秒/拍`,
                                          `${run.hits} 下`,
                                        ]
                                      : ["没有单独的稳不稳记录"]),
                                  ];
                                  setBestNote({ songId: row.song.id, text: parts.join(" · ") });
                                }, 420);
                              }}
                              onPointerUp={() => {
                                if (bestHoldRef.current.timer !== null) {
                                  window.clearTimeout(bestHoldRef.current.timer);
                                  bestHoldRef.current.timer = null;
                                }
                              }}
                              onPointerLeave={() => {
                                if (bestHoldRef.current.timer !== null) {
                                  window.clearTimeout(bestHoldRef.current.timer);
                                  bestHoldRef.current.timer = null;
                                }
                              }}
                              onClick={() => {
                                if (bestHoldRef.current.fired) {
                                  bestHoldRef.current.fired = false;
                                  return;
                                }
                                if (bestQuery === null) return;
                                goTo("songs", undefined, bestQuery);
                              }}
                              onKeyDown={(event) => {
                                if (event.key === "Enter" || event.key === " ") {
                                  event.preventDefault();
                                  if (bestQuery === null) return;
                                  goTo("songs", undefined, bestQuery);
                                }
                              }}
                            >
                              <circle
                                className="whole-best"
                                cx={spark.dots[bestSteady.index].x}
                                cy={spark.dots[bestSteady.index].y}
                                r={2.8}
                              />
                              <circle
                                className="whole-best-hit-area"
                                cx={spark.dots[bestSteady.index].x}
                                cy={spark.dots[bestSteady.index].y}
                                r={8}
                              />
                              <title>
                                最稳：{bestSteady.date} ±{Math.round(bestSteady.stdevMs)} 毫秒（点一下按这一遍再来）
                              </title>
                            </g>
                          )}
                        </svg>
                        <span className="muted">
                          {first.bpm} → {last.bpm} BPM · {points.length} 次
                          {bestSteady === null
                            ? ""
                            : ` · 最稳 ${bestSteady.date.slice(5)} ±${Math.round(bestSteady.stdevMs)}`}
                        </span>
                      </div>
                      {bestNote?.songId === row.song.id && (
                        <p className="whole-best-note" role="status">
                          <span>{bestNote.text}</span>
                          {bestSteady !== null && (
                            <button
                              type="button"
                              className="btn-quiet whole-best-again"
                              onClick={() => {
                                if (bestQuery === null) return;
                                goTo("songs", undefined, bestQuery);
                              }}
                            >
                              按这个速度再走一遍
                            </button>
                          )}
                        </p>
                      )}
                      {open && (
                        <ul className="whole-runs" data-whole-runs={row.song.id}>
                          {judgeOnly && (
                            <li className="whole-runs-note" role="status">
                              只看判过稳的 {points.length} 次，再点一次「只看判过稳」看全部。
                            </li>
                          )}
                          {points.map((point) => {
                            const steady = row.runSteady.find((item) => item.date === point.date)?.stdevMs;
                            return (
                              <li key={`${point.date}-${point.bpm}`}>
                                <span>
                                  {point.date.slice(5)} · {point.bpm} BPM
                                </span>
                                <button
                                  type="button"
                                  className={`whole-judge${steady === undefined ? " none" : " yes"}${
                                    judgeOnly ? " on" : ""
                                  }`}
                                  aria-pressed={judgeOnly}
                                  aria-label={
                                    steady === undefined
                                      ? "这一遍没判稳；点一下只看判过稳的那几次"
                                      : "这一遍判过稳；点一下只看判过稳的那几次"
                                  }
                                  onClick={() =>
                                    setJudgeOnly((current) => {
                                      const next = !current;
                                      saveSettings({ ...loadSettings(), songJudgeOnly: next });
                                      return next;
                                    })
                                  }
                                >
                                  {steady === undefined ? "没判稳" : "判过稳"}
                                </button>
                                <span className="muted">
                                  {steady === undefined ? "—" : `±${Math.round(steady)} 毫秒`}
                                </span>
                                                              <button
                                  type="button"
                                  className="btn-quiet whole-again"
                                  aria-label={`按 ${point.bpm} BPM 再走一遍「${row.song.title}」的整首连弹`}
                                  onClick={() =>
                                    goTo("songs", undefined, {
                                      run: row.song.id,
                                      bpm: String(point.bpm),
                                    })
                                  }
                                >
                                  按这个速度再走一遍
                                </button>
</li>
                            );
                          })}
                        </ul>
                      )}
                    </li>
                  );
                })}
              </ul>
            </>
          )}
          {judgeHint && (
            <p className="judge-hint" role="status">
              {judgeHint}
            </p>
          )}
        </>
      )}

      {topRhythm.length > 0 ? (
        <ul className="stat-list">
          {topRhythm.map((item) => (
            <li key={item.id}>
              <span>{rhythm[item.id]?.title ?? nameOf(item.id)}</span>
              <span className="muted">
                {item.bestBpm} BPM · 练 {item.sessions} 次
                {item.lastAt ? ` · ${item.lastAt.slice(5)}` : ""}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="hint">还没有跟练记录。去节奏页点任意一条的「跟练」，练完点「记录成绩」。</p>
      )}

      {visibleCurves.length > 0 && (
        <>
          <h3 className="stat-sub">
            跟练进步
            {/* 只看某一套时，这里也只列这一套的曲线（v0.128.0） */}
            {setFilter && <span className="stat-sub-note">只看「{setFilter}」</span>}
          </h3>
          <ul className="curve-list">
            {visibleCurves.map((curve) => {
              const values = curve.points.map((point) => point.bpm);
              const spark = sparklineOf(values, 120, 30);
              const first = curve.points[0];
              const last = curve.points[curve.points.length - 1];
              const head = spark.dots[spark.dots.length - 1];
              const practice = curve.id.startsWith("p:");
              // 加餐的 id 是运行时生成的（`p:extra-<base36>`），`drillNames` 里没有它——
              // 记录里存了标题就先用标题，否则那一行只剩一串机器名（v0.127.1）
              const recordTitle = rhythm[curve.id]?.title;
              // 「· 练习页」只给 p: 那批（练习页的关卡与加餐）；曲目与节奏页条目用各自的标签（v0.177.0）
              const name = practice
                ? `${recordTitle ?? drillNames.get(curve.id.slice(2)) ?? curve.id.slice(2)} · 练习页`
                : nameOf(curve.id);
              const picked = curvePoint?.id === curve.id ? curve.points[curvePoint.index] : null;
              const pickedIndex = picked ? curvePoint!.index : -1;
              const pickedDelta =
                picked && pickedIndex > 0 ? picked.bpm - curve.points[pickedIndex - 1].bpm : 0;
              // 这套记录里记下的「最卡的一处」：它发生在哪一天，那天的点就加一圈圈（v0.129.0）
              const record = rhythm[curve.id];
              const hardest = record?.hardest;
              const hardestDay = hardest?.at ?? "";
              const pickedIsHardest = !!picked && !!hardestDay && picked.date === hardestDay;
              const label = setFilter ? `${name}（只看「${setFilter}」）` : name;
              return (
                <li key={curve.id} data-curve-id={curve.id}>
                  <span className="curve-name" title={label}>
                    {name}
                  </span>
                  <svg
                    className="curve-svg"
                    viewBox="0 0 120 30"
                    // 点一下选最近的某一天（v0.128.0）；键盘上是 Tab 到这里再按回车 / 空格往下翻
                    role="button"
                    tabIndex={0}
                    aria-label={`${label}：${first.date} 的 ${first.bpm} BPM，到 ${last.date} 的 ${last.bpm} BPM，共 ${curve.points.length} 天。点一下看某一天，双击去练那天卡住的小节。`}
                    onClick={(event) => pickCurvePoint(event, curve.id, curve.points.length)}
                    onDoubleClick={(event) => openCurveDay(event, curve.id, curve.points.length)}
                    onKeyDown={(event) => {
                      if (event.key !== "Enter" && event.key !== " ") return;
                      event.preventDefault();
                      cycleCurvePoint(curve.id, curve.points.length);
                    }}
                  >
                    <title>{label}</title>
                    <path d={spark.d} />
                    {/* 透明底：不然点空白处（没压在线条上）不算点中这张图（v0.128.0） */}
                    <rect x={0} y={0} width={120} height={30} fill="transparent" />
                    <circle cx={head.x} cy={head.y} r={2} />
                    {/* 最卡的那一天的标记（v0.129.0）：空心圈叠在点上，不和「选中的点」抢位置。
                        v0.131.0：小数字本身就能点——直接去练那一小节（键盘回车也一样）。 */}
                    {spark.dots.map((dot, index) =>
                      hardestDay && curve.points[index]?.date === hardestDay ? (
                        <g
                          className="curve-hard-mark"
                          key={`hard-${dot.x}-${dot.y}`}
                          role="button"
                          tabIndex={0}
                          aria-label={`卡了 ${hardest!.count} 次的那天，点一下直接去练第 ${hardest!.bar} 小节`}
                          onClick={(event) => {
                            // 别让这次点击同时落到整张图的「选中这一天」上
                            event.stopPropagation();
                            jumpToDay(curve.id, index);
                          }}
                          onKeyDown={(event) => {
                            if (event.key !== "Enter" && event.key !== " ") return;
                            event.preventDefault();
                            jumpToDay(curve.id, index);
                          }}
                        >
                          {/* 点击范围：空心圈只有 1px 描边，鼠标点在中间会穿过去落到图上的透明底 */}
                          <circle className="curve-hard-hit" cx={dot.x} cy={dot.y} r={7} />
                          <circle className="curve-hard" cx={dot.x} cy={dot.y} r={3.4} />
                          {/* 卡了几次（v0.130.0）：小字贴着圈，y 太靠上就写到下面，别被裁掉 */}
                          <text
                            className="curve-hard-n"
                            x={dot.x}
                            y={dot.y < 9 ? dot.y + 10 : dot.y - 5}
                          >
                            {hardest!.count}
                          </text>
                        </g>
                      ) : null,
                    )}
                    {picked && spark.dots[pickedIndex] && (
                      <circle
                        className="curve-picked"
                        cx={spark.dots[pickedIndex].x}
                        cy={spark.dots[pickedIndex].y}
                        r={2.6}
                      />
                    )}
                  </svg>
                  <span className="muted">
                    {first.bpm} → {last.bpm} BPM · {curve.points.length} 天
                    {last.stdevMs !== undefined && ` · 最近 ±${Math.round(last.stdevMs)} 毫秒`}
                  </span>
                  {picked && (
                    <span className="curve-day" role="status">
                      {picked.date.slice(5).replace("-", "/")} · {picked.bpm} BPM
                      {picked.stdevMs !== undefined && ` · ±${Math.round(picked.stdevMs)} 毫秒`}
                      {pickedDelta !== 0 && ` · 比上一次 ${pickedDelta > 0 ? "+" : ""}${pickedDelta}`}
                      {pickedIsHardest &&
                        ` · 那天卡在第 ${hardest!.bar} 小节${degreeName(hardest!.degree)}`}
                      {pickedIsHardest && "（双击去练）"}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
      {visibleCurves.length === 0 && setFilter && (
        <p className="hint">
          「{setFilter}」这一套还没有曲线——跟练两天以上才会画出来。
        </p>
      )}

      {roundItems.length > 0 && (
        <>
          <h3 className="stat-sub">
            不加码那几轮
            <span className="stat-sub-note">速度不动，只看稳没稳</span>
          </h3>
          <ul className="round-list" data-round-list="">
            {roundItems.map((item) => {
              const values = item.rows.map((row) => row.bpm);
              const spark = sparklineOf(values, 120, 30);
              const first = values[0];
              const last = values[values.length - 1];
              const name = titleOf(item.id);
              // 最近一轮圈着练了哪几小节（v0.172.0）：有就写在右边
              const barred = [...item.rows].reverse().find((row) => row.fromBar && row.toBar);
              const barsText = barred
                ? barred.fromBar === barred.toBar
                  ? `第 ${barred.fromBar} 小节`
                  : `第 ${barred.fromBar}–${barred.toBar} 小节`
                : "";
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    className="round-row"
                    title={`按 ${last} BPM 再来一轮（不加码${barsText ? `，只弹${barsText}` : ""}）`}
                    onClick={() =>
                      goTo("rhythm", undefined, {
                        follow: item.id,
                        bpm: String(last),
                        hold: "1",
                        ...(barred ? { from: String(barred.fromBar), to: String(barred.toBar) } : {}),
                      })
                    }
                  >
                    <span className="curve-name" title={name}>
                      {name}
                    </span>
                    <svg
                      className="curve-svg round-svg"
                      viewBox="0 0 120 30"
                      role="img"
                      aria-label={`${name} 最近 ${item.rows.length} 轮的 BPM：${values.join("、")}，其中 ${item.holdCount} 轮不加码。`}
                    >
                      <path d={spark.d} />
                    </svg>
                    <span className="muted">
                      {first} → {last} BPM · {item.rows.length} 轮
                      {item.holdCount === item.rows.length ? "（都不加码）" : `（${item.holdCount} 轮不加码）`}
                      {barsText ? ` · ${barsText}` : ""}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="btn-quiet round-batch"
                    title="按这个速度、不加码，连着练 3 轮"
                    onClick={() =>
                      goTo("rhythm", undefined, {
                        follow: item.id,
                        bpm: String(last),
                        hold: "1",
                        rounds: "3",
                        ...(barred ? { from: String(barred.fromBar), to: String(barred.toBar) } : {}),
                      })
                    }
                  >
                    连练 3 轮
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}

      {visibleSteadyCurves.length > 0 && (
        <>
          <h3 className="stat-sub">
            这几条的稳度
            <span className="stat-sub-note">越低越稳</span>
          </h3>
          {steadyPartialCurves.length > 0 && (
            <div className="steady-filter" role="group" aria-label="按练习范围筛选稳度曲线">
              <button
                type="button"
                className={`chip${steadyPartialOnly ? "" : " on"}`}
                aria-pressed={!steadyPartialOnly}
                onClick={() => setSteadyPartialOnly(false)}
              >
                全部 {visibleSteadyCurves.length}
              </button>
              <button
                type="button"
                className={`chip${steadyPartialOnly ? " on" : ""}`}
                aria-pressed={steadyPartialOnly}
                onClick={() => setSteadyPartialOnly(true)}
              >
                只弹过某几小节 {steadyPartialCurves.length}
              </button>
            </div>
          )}
          {shownSteadyCurves.length === 0 && (
            <p className="hint">还没有哪条只弹某几小节练过两遍以上。</p>
          )}
          <ul className="steady-curves">
            {shownSteadyCurves.map((curve) => {
              // 标准差越小越稳，取负号让「稳」画在上面
              const spark = sparklineOf(
                curve.points.map((point) => -point.stdevMs),
                120,
                30,
              );
              const first = curve.points[0];
              const last = curve.points[curve.points.length - 1];
              const head = spark.dots[spark.dots.length - 1];
              // 最稳的那一遍（v0.145.0）：标准差最小，画成空心圈
              const bestIndex = curve.points.reduce(
                (best, point, index) => (point.stdevMs < curve.points[best].stdevMs ? index : best),
                0,
              );
              const bestDot = spark.dots[bestIndex];
              const bestPoint = curve.points[bestIndex];
              const practice = curve.id.startsWith("p:");
              const recordTitle = rhythm[curve.id]?.title;
              // 「· 练习页」只给 p: 那批（练习页的关卡与加餐）；曲目与节奏页条目用各自的标签（v0.177.0）
              const name = practice
                ? `${recordTitle ?? drillNames.get(curve.id.slice(2)) ?? curve.id.slice(2)} · 练习页`
                : nameOf(curve.id);
              // 同一条练习分成「整段」与「只弹某几小节」两条线时，名字上写清是哪一种（v0.147.0）
              const rangeName =
                curve.range === ""
                  ? ""
                  : curve.range === "full"
                    ? " · 整段"
                    : ` · 只弹 ${curve.range.replace("-", "–")} 小节`;
              const fullName = `${name}${rangeName}`;
              // 点过的那一天（v0.144.0）
              const pick =
                steadyCurvePick && steadyCurvePick.id === curve.key ? steadyCurvePick.index : null;
              const pickedIndex = pick !== null && curve.points[pick] ? pick : null;
              const picked = pickedIndex !== null ? curve.points[pickedIndex] : null;
              // 上一次「只弹这一小段」（v0.146.0）：局部的进步要和局部比，别拿整段的当参照
              const partialBefore =
                picked && pickedIndex !== null
                  ? [...curve.points.slice(0, pickedIndex)]
                      .reverse()
                      .find((point) => point.fromBar && point.toBar)
                  : undefined;
              const partialDelta = picked && partialBefore ? partialBefore.stdevMs - picked.stdevMs : 0;
              // 这一遍的完整记录（v0.150.0）：要它的录音与逐拍落点来画参考线
              const pickedRun = picked ? steadyRunOf(picked.date, picked.bpm) : undefined;
              return (
                <li key={curve.key} className={picked ? "picked" : undefined}>
                  <span className="curve-name" title={fullName}>
                    {fullName}
                  </span>
                  <svg
                    className="curve-svg steady-curve-svg"
                    viewBox="0 0 120 30"
                    role="button"
                    tabIndex={0}
                    aria-label={`${fullName} 的稳度：${first.date} ±${first.stdevMs.toFixed(0)} 毫秒，到 ${last.date} ±${last.stdevMs.toFixed(0)} 毫秒，共 ${curve.points.length} 遍；最稳的是 ${bestPoint.date} 的 ±${bestPoint.stdevMs.toFixed(0)} 毫秒。越低越稳，点一下看那一天。`}
                    onClick={(event) => pickSteadyCurve(curve.key, curve.points.length, event)}
                    onDoubleClick={() =>
                      // 双击：按最稳那一遍的速度和「哪几小节」直接过去弹（v0.146.0，和跟练曲线的双击对齐）；
                      // auto=1 让面板数三秒就自己开弹（v0.147.0）
                      goTo("practice", "steady", {
                        ...replayArgs(
                          bestPoint.bpm,
                          bestPoint.fromBar,
                          bestPoint.toBar,
                          bestPoint.totalBars ??
                            steadyRunOf(bestPoint.date, bestPoint.bpm)?.totalBars ??
                            steadyRunOf(bestPoint.date, bestPoint.bpm)?.bars,
                        ),
                        auto: "1",
                      })
                    }
                    onKeyDown={(event) => {
                      if (event.key !== "Enter" && event.key !== " ") return;
                      event.preventDefault();
                      stepSteadyCurve(curve.key, curve.points.length);
                    }}
                  >
                    <title>{fullName}</title>
                    {/* 透明底：SVG 只对画到的线条响应点击，空白处点不到（v0.128.0 踩过） */}
                    <rect x={0} y={0} width={120} height={30} fill="transparent" />
                    <path d={spark.d} />
                    <circle cx={head.x} cy={head.y} r={2} />
                    {/* 最稳的那一遍：空心圈（v0.145.0），和跟练曲线上的记号是一个意思 */}
                    {bestDot && (
                      <circle
                        className="steady-curve-best"
                        cx={bestDot.x}
                        cy={bestDot.y}
                        r={2.8}
                      >
                        <title>{`最稳：${bestPoint.date} ±${bestPoint.stdevMs.toFixed(0)} 毫秒（双击按这一遍再弹）`}</title>
                      </circle>
                    )}
                    {pickedIndex !== null && spark.dots[pickedIndex] && (
                      <circle
                        className="steady-curve-pick-dot"
                        cx={spark.dots[pickedIndex].x}
                        cy={spark.dots[pickedIndex].y}
                        r={3}
                      />
                    )}
                  </svg>
                  <span className="muted">
                    ±{first.stdevMs.toFixed(0)} → ±{last.stdevMs.toFixed(0)} 毫秒 ·{" "}
                    {curve.points.length} 遍{" "}
                    <button
                      type="button"
                      className="steady-best-tag"
                      title="标准差最小的那一遍；点一下看它、听它"
                      onClick={() => {
                        setSteadyCurvePick({ id: curve.key, index: bestIndex });
                        setSteadyPick(null);
                      }}
                    >
                      最稳 {bestPoint.date.slice(5)}
                    </button>
                    {curve.range === "" && curve.points.some((point) => point.fromBar && point.toBar) && (
                      <span
                        className="steady-range-tag"
                        title="有一遍是只弹某几小节练的"
                      >
                        只弹过
                      </span>
                    )}
                  </span>
                  {picked && (
                    <span className="steady-curve-day" role="status">
                      {picked.date.slice(5)} · {picked.bpm} BPM · ±{picked.stdevMs.toFixed(0)} 毫秒
                      {picked.fromBar && picked.toBar ? ` · 只弹 ${picked.fromBar}–${picked.toBar} 小节` : ""}
                      {picked.fromBar &&
                        picked.toBar &&
                        (partialBefore
                          ? ` · 上一次只弹这部分 ±${partialBefore.stdevMs.toFixed(0)}（${partialBefore.date.slice(5)}），${
                              partialDelta >= 1
                                ? `稳了 ${partialDelta.toFixed(0)} 毫秒`
                                : partialDelta <= -1
                                  ? `散了 ${Math.abs(partialDelta).toFixed(0)} 毫秒`
                                  : "差不多"
                            }`
                          : " · 这是第一次只弹这部分")}
                      {pickedRun
                        ? ` · ${pickedRun.bars} 小节 · 漂移 ${pickedRun.driftMsPerBeat >= 0 ? "+" : ""}${pickedRun.driftMsPerBeat.toFixed(1)} 毫秒/拍 · ${pickedRun.hits} 下`
                        : ""}
                      <button
                        type="button"
                        className="btn-quiet steady-curve-go"
                        onClick={() =>
                          goTo(
                            "practice",
                            "steady",
                            replayArgs(
                              picked.bpm,
                              picked.fromBar,
                              picked.toBar,
                              picked.totalBars ?? pickedRun?.totalBars ?? pickedRun?.bars,
                            ),
                          )
                        }
                      >
                        按这个速度再弹一遍
                      </button>
                      {/* 这一遍的录音（v0.150.0）：点「最稳」那枚标签过来，直接听最稳的那一遍 */}
                      {pickedRun?.audio && (
                        <>
                          <audio
                            className="st-audio-play steady-curve-audio"
                            controls
                            preload="metadata"
                            src={pickedRun.audio}
                            aria-label="这一遍的录音"
                          />
                          <button
                            type="button"
                            className="btn-quiet st-audio-export"
                            onClick={() => downloadAudio(pickedRun)}
                            title="把这一遍的录音存成音频文件"
                          >
                            存成文件
                          </button>
                          <button
                            type="button"
                            className="btn-quiet st-audio-export"
                            onClick={async () => {
                              const clip = await worstClipOf(pickedRun);
                              const markdown = await runMetaMarkdown(
                                pickedRun,
                                compareRunOf(pickedRun),
                                clip?.name,
                              );
                              downloadText(
                                `稳不稳-${pickedRun.date}-${pickedRun.bpm}BPM.md`,
                                markdown,
                              );
                              if (clip) downloadDataUrl(clip.name, clip.dataUrl);
                            }}
                            title="存一份说明：速度、范围、标准差、每一拍偏多少"
                          >
                            存成说明
                          </button>
                        </>
                      )}
                      {/* 录音 + 节拍参考线（v0.150.0 / v0.151.0）：有录音就画波形，没有就退回示意图 */}
                      {pickedRun?.audio ? (
                        <WaveRuler
                          audio={pickedRun.audio}
                          offsets={pickedRun.offsets ?? []}
                          bpm={pickedRun.bpm}
                          originMs={pickedRun.originMs}
                          className="steady-curve-ruler"
                        />
                      ) : (
                        pickedRun?.offsets &&
                        pickedRun.offsets.length > 0 && (
                          <BeatRuler offsets={pickedRun.offsets} className="steady-curve-ruler" />
                        )
                      )}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}

      {/* 最卡的地方（v0.100.0）：跟练时点开单练最多的那一级，按级数归堆 */}
      {hardTally.length > 0 && (
        <>
          <h3 className="stat-sub">最卡的地方</h3>
          {/* 按级数筛（v0.107.0）：只看第 5 级的条目，修的时候就盯这一种 */}
          <div className="hardest-filter" role="group" aria-label="按级数筛选最卡的条目">
            <button
              type="button"
              className={`chip${degreeFilter === null ? " on" : ""}`}
              aria-pressed={degreeFilter === null}
              onClick={() => setDegreeFilter(null)}
            >
              全部
            </button>
            {hardTally.slice(0, 7).map((item) => (
              <button
                key={item.degree}
                type="button"
                className={`chip${degreeFilter === item.degree ? " on" : ""}`}
                aria-pressed={degreeFilter === item.degree}
                onClick={() =>
                  setDegreeFilter((current) => (current === item.degree ? null : item.degree))
                }
              >
                {degreeName(item.degree)}
              </button>
            ))}
          </div>
          {/* 按阶段筛（v0.110.0）：级数之外再按「第几阶段的练习」筛，两种筛法叠在一起 */}
          {stageOptions.length > 1 && (
            <div className="hardest-filter" role="group" aria-label="按阶段筛选最卡的条目">
              <span className="hardest-filter-label">按阶段</span>
              <button
                type="button"
                className={`chip${stageFilter === null ? " on" : ""}`}
                aria-pressed={stageFilter === null}
                onClick={() => setStageFilter(null)}
              >
                全部
              </button>
              {stageOptions.map((stage) => (
                <button
                  key={stage}
                  type="button"
                  className={`chip${stageFilter === stage ? " on" : ""}`}
                  aria-pressed={stageFilter === stage}
                  title={stageOf(stage).name}
                  onClick={() =>
                    setStageFilter((current) => (current === stage ? null : stage))
                  }
                >
                  第 {stage + 1} 阶段
                </button>
              ))}
            </div>
          )}
          {stageFilter !== null && (
            <p className="hardest-note">上面的归堆还是全部数据；阶段只筛下面按条目的列表。</p>
          )}
          {/* 按「卡了几次」筛（v0.123.0）：卡一两次的算手滑 / 没热开，四五次以上才是真卡住 */}
          <div className="hardest-count" role="group" aria-label="按卡住的次数筛选最卡的条目">
            <span className="hardest-filter-label">卡了几次</span>
            <button
              type="button"
              className={`chip${countFilter === 0 ? " on" : ""}`}
              aria-pressed={countFilter === 0}
              onClick={() => setCountFilter(0)}
            >
              全部
            </button>
            {([2, 4] as const).map((times, index) => (
              <button
                key={times}
                type="button"
                className={`chip${countFilter === times ? " on" : ""}${
                  countTally[index] === 0 ? " chip-empty" : ""
                }`}
                aria-pressed={countFilter === times}
                title={`只显示跟练时卡过 ${times} 次以上的条目（现在这组筛选里有 ${countTally[index]} 条）`}
                onClick={() => setCountFilter((current) => (current === times ? 0 : times))}
              >
                ≥{times} 次
                <span className="chip-n" aria-hidden="true">
                  {countTally[index]}
                </span>
              </button>
            ))}
          </div>
          {countFilter !== 0 && (
            <p className="hardest-note">只留跟练时卡过 {countFilter} 次以上的条目——跟下面「单独练过」不是一回事。</p>
          )}
          {/* 按「单独练过几次」筛（v0.114.0）：回头单练过的那几处，未必是卡得最狠的——分开看 */}
          <div className="hardest-spot" role="group" aria-label="按单独练过的次数筛选最卡的条目">
            <span className="hardest-filter-label">单独练过</span>
            <button
              type="button"
              className={`chip${spotFilter === 0 ? " on" : ""}`}
              aria-pressed={spotFilter === 0}
              onClick={() => setSpotFilter(0)}
            >
              全部
            </button>
            {([1, 3] as const).map((times) => (
              <button
                key={times}
                type="button"
                className={`chip${spotFilter === times ? " on" : ""}`}
                aria-pressed={spotFilter === times}
                title={`只显示单独练过 ${times} 次以上的条目`}
                onClick={() => setSpotFilter((current) => (current === times ? 0 : times))}
              >
                ≥{times} 次
              </button>
            ))}
          </div>
          {spotFilter !== 0 && (
            <p className="hardest-note">
              只留「只练这一处」点过 {spotFilter} 次以上的条目——跟上面「卡了几次」不是一回事。
            </p>
          )}
          {/* 存下的视角（v0.111.0）：两排叠起来的组合存一次，以后一键复原；v0.112.0 起能起名字 */}
          {(hasFilter || views.length > 0) && (
            <div className="hardest-views">
              <span className="hardest-filter-label">存的视角</span>
              {views.map((view) => {
                const on =
                  view.degree === degreeFilter &&
                  view.stage === stageFilter &&
                  (view.spot ?? 0) === spotFilter &&
                  (view.count ?? 0) === countFilter &&
                  (view.set ?? "") === (setFilter ?? "") &&
                  (view.weak ?? 0) === currentWeak;
                return (
                  <span key={view.id} className={`view-pill${on ? " on" : ""}`}>
                    <button
                      type="button"
                      className="view-apply"
                      aria-pressed={on}
                      title={view.name ? `${view.name} · ${view.label}` : view.label}
                      onClick={() => applyView(view)}
                    >
                      {viewShortLabel(view)}
                    </button>
                    {(view.sessions ?? 0) > 0 && (
                      <span className="view-meta" aria-hidden="true">
                        练了 {view.sessions} 次
                      </span>
                    )}
                    {(view.pace ?? 0) !== 0 && (
                      <span
                        className={`view-pace${(view.pace ?? 0) > 0 ? " up" : " down"}`}
                        aria-hidden="true"
                      >
                        {(view.pace ?? 0) > 0 ? `快 ${view.pace}` : `慢 ${Math.abs(view.pace ?? 0)}`}
                      </span>
                    )}
                    <button
                      type="button"
                      className="view-del"
                      aria-label={`删掉视角「${view.name ?? view.label}」`}
                      onClick={() => dropView(view.id)}
                    >
                      ×
                    </button>
                  </span>
                );
              })}
              {hasFilter && !currentSaved && !namingView && (
                <button
                  type="button"
                  className="chip view-save"
                  onClick={() => setNamingView(true)}
                >
                  存下这组筛选
                </button>
              )}
              {namingView && (
                <span className="view-namer">
                  <input
                    type="text"
                    className="view-name"
                    value={viewName}
                    maxLength={12}
                    placeholder={viewLabel(
                      degreeFilter,
                      stageFilter,
                      spotFilter,
                      setFilter ?? "",
                      currentWeak,
                      currentSessions,
                      currentAvgBpm,
                      countFilter,
                      currentPace,
                    )}
                    aria-label="给这组筛选起个名字（可以不填）"
                    onChange={(event) => setViewName(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") storeCurrentView();
                      if (event.key === "Escape") cancelNaming();
                    }}
                  />
                  <button type="button" className="chip view-save" onClick={storeCurrentView}>
                    存
                  </button>
                  <button type="button" className="btn-quiet view-cancel" onClick={cancelNaming}>
                    取消
                  </button>
                </span>
              )}
            </div>
          )}
          <ul className="hardest-list">
            {hardTally.slice(0, 5).map((item) => (
              <li
                key={item.degree}
                data-hardest={item.degree}
                className={
                  degreeFilter !== null && degreeFilter !== item.degree ? "hardest-dim" : undefined
                }
              >
                <button
                  type="button"
                  className="hardest-row"
                  data-hardest-row={item.degree}
                  aria-pressed={degreeFilter === item.degree}
                  onClick={() =>
                    setDegreeFilter(degreeFilter === item.degree ? null : item.degree)
                  }
                  title={degreeFilter === item.degree ? "取消筛选" : `只看第 ${item.degree} 级`}
                >
                  <b>
                    {degreeName(item.degree)}
                    {item.name ? `（${item.name}）` : ""}
                  </b>
                  <span className="muted">
                    {item.items} 条练习里单独练过 {item.count} 次
                  </span>
                  <span className="hardest-row-go">
                    {degreeFilter === item.degree ? "已筛" : "只看这级"} →
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {setFilter !== null && (
            <p className="hardest-note hardest-set-note">
              只看「{setFilter}」这一套。
              <button type="button" className="btn-quiet" onClick={() => setSetFilter(null)}>
                看全部
              </button>
            </p>
          )}
          {hardItems.length === 0 && hasFilter && (
            <p className="hardest-note hardest-empty">
              {/* 空列表要说清是「没有」，不是「没加载出来」（v0.126.0）；
                  后面再给一个放宽一档的按钮（v0.127.0） */}
              {countFilter !== 0
                ? `这组筛选里没有跟练时卡过 ${countFilter} 次以上的条目。`
                : "这组筛选下没有条目。"}
              {relaxStep && (
                <button
                  type="button"
                  className="hardest-empty-action"
                  onClick={() => relaxStep.run()}
                >
                  {relaxStep.label}
                </button>
              )}
            </p>
          )}
          {relaxNotice && relaxNotice.key === filterKey && (
            <p className="hardest-note hardest-relax" role="status">
              {relaxNotice.text}
            </p>
          )}
          {hardItems.length > 0 && (
            <ul className="hardest-items">
              {hardItems.map((item, index) => {
                // 同一套组合的条目之间插一行小标题（v0.117.0）：靠相邻顺序说话不够直白
                const groupHead =
                  item.setName && item.setName !== hardItems[index - 1]?.setName ? item.setName : null;
                // 这一套的「比上周」详情（v0.126.0）：标题里要把加权用的次数写清楚
                const pace = groupHead ? setPaceInfoOf(groupHead) : null;
                return (
                  <Fragment key={item.id}>
                    {groupHead && (
                      <li className="hardest-set">
                        <span className="hardest-set-row">
                          <button
                            type="button"
                            className="hardest-set-btn"
                            data-hardest-set={groupHead}
                            aria-pressed={setFilter === groupHead}
                            onClick={() =>
                              setSetFilter(setFilter === groupHead ? null : groupHead)
                            }
                            title={
                              setFilter === groupHead
                                ? "取消筛选，看全部条目"
                                : `只看「${groupHead}」这一套`
                            }
                          >
                            <span className="hardest-set-name">组合 · {groupHead}</span>
                          </button>
                          {setWeak.get(groupHead) && (
                            <button
                              type="button"
                              className="hardest-set-weak"
                              aria-pressed={
                                degreeFilter === setWeak.get(groupHead)!.degree &&
                                setFilter === groupHead
                              }
                              onClick={() => {
                                const weak = setWeak.get(groupHead)!.degree;
                                // 这枚按钮在「这一套」的行里，所以第一次点先把范围收窄到这套，
                                // 第二次点退回「这套全部」——而不是把级数清掉变成看全部条目（v0.121.0）
                                if (degreeFilter === weak) {
                                  setDegreeFilter(null);
                                  return;
                                }
                                setSetFilter(groupHead);
                                setDegreeFilter(weak);
                              }}
                              title="只看这一级——这一套里卡得最多的那一级"
                              data-short={`第 ${setWeak.get(groupHead)!.degree} 级 ×${
                                setWeak.get(groupHead)!.count
                              } 次`}
                            >
                              <span className="hardest-set-weak-long">
                                整体卡在
                                {degreeName(setWeak.get(groupHead)!.degree)} ×
                                {setWeak.get(groupHead)!.count} 次
                              </span>
                            </button>
                          )}
                          {setMeta.get(groupHead) && setMeta.get(groupHead)!.sessions > 0 && (
                            <button
                              type="button"
                              className="hardest-set-meta"
                              // 点一下跳到下面「跟练进步」里这一套的那条曲线（v0.127.0）：
                              // 「练了 7 次」这种数字光看没用，得能看见它长什么样。
                              aria-label={`跳到「${groupHead}」的跟练曲线`}
                              title="看这一套的进步曲线"
                              onClick={() => jumpToCurve(groupHead)}
                              data-short={`${setMeta.get(groupHead)!.sessions} 次${
                                setMeta.get(groupHead)!.bpmCount > 0
                                  ? ` · ${Math.round(
                                      setMeta.get(groupHead)!.bpmSum / setMeta.get(groupHead)!.bpmCount,
                                    )} BPM`
                                  : ""
                              }${
                                setMeta.get(groupHead)!.lastAt
                                  ? ` · ${setMeta.get(groupHead)!.lastAt.slice(5).replace("-", "/")}`
                                  : ""
                              }`}
                            >
                              <span className="hardest-set-meta-long">
                                练了 {setMeta.get(groupHead)!.sessions} 次
                                {setMeta.get(groupHead)!.bpmCount > 0
                                  ? ` · 平均 ${Math.round(
                                      setMeta.get(groupHead)!.bpmSum /
                                        setMeta.get(groupHead)!.bpmCount,
                                    )} BPM`
                                  : ""}
                                {setMeta.get(groupHead)!.lastAt
                                  ? ` · 最近 ${setMeta.get(groupHead)!.lastAt.slice(5).replace("-", "/")}`
                                  : ""}
                              </span>
                            </button>
                          )}
                          {pace && (
                            <span
                              className={`hardest-set-pace${pace.delta > 0 ? " up" : pace.delta < 0 ? " down" : ""}`}
                              // 加权怎么算的写进 title（v0.127.0）：数字有出处才可信
                              title={`近 7 天 ${pace.recentWeight} 次练习的加权平均 ${pace.recentBpm} BPM，前 7 天 ${pace.beforeWeight} 次 ${pace.beforeBpm} BPM——差 ${
                                pace.delta > 0 ? "+" : ""
                              }${pace.delta} BPM（按练习次数加权，不是两边各占一半）`}
                              data-short={
                                pace.delta > 0
                                  ? `快 ${pace.delta}`
                                  : pace.delta < 0
                                    ? `慢 ${Math.abs(pace.delta)}`
                                    : "持平"
                              }
                            >
                              {/* 窄屏只写「快 10」（v0.125.0）——整句留着会把组合那行顶到第二行 */}
                              <span className="hardest-set-pace-long">
                                {pace.delta > 0
                                  ? `比上周快 ${pace.delta} BPM`
                                  : pace.delta < 0
                                    ? `比上周慢 ${Math.abs(pace.delta)} BPM`
                                    : "跟上周一样"}
                              </span>
                            </span>
                          )}
                          <span className="hardest-set-go">
                            {/* 窄屏把「只看这套」四个字收起来，只留箭头（v0.123.0）——
                                这一行改成单行排了，四个字挤不下 */}
                            <span className="hardest-set-go-long">
                              {setFilter === groupHead ? "已筛" : "只看这套"}
                            </span>
                            {/* 窄屏只留一个「看」字（v0.125.0）：纯箭头看不出是能点的 */}
                            <span className="hardest-set-go-short" aria-hidden="true">
                              看
                            </span>
                            <span aria-hidden="true">→</span>
                          </span>
                        </span>
                      </li>
                    )}
                    <li data-hardest-item={item.id}>
                      <button
                        type="button"
                        className="hardest-jump"
                        onClick={() => jumpTo(item.id)}
                        title="跳到那一段"
                      >
                        <span>{titleOf(item.id)}</span>
                        <span className="muted">
                          第 {item.hardest.bar} 小节{degreeName(item.hardest.degree)}
                          {item.hardest.name ? `（${item.hardest.name}）` : ""} · 单独练过{" "}
                          {item.hardest.count} 次
                        </span>
                        <span className="hardest-go" aria-hidden="true">
                          →
                        </span>
                      </button>
                    </li>
                  </Fragment>
                );
              })}
            </ul>
          )}
          <p className="hint hardest-hint">
            统计最近 7 天练过的条目：上面按级数归堆（该补哪种和声），下面按条目排（哪一段最卡）。
          </p>
        </>
      )}

      <h3 className="stat-sub">和弦转换</h3>
      <div className="stat-grid">
        <div className="stat-card">
          <b>
            {chordDone}/{PROGRESSIONS.length}
          </b>
          <span>练过的进行</span>
        </div>
        <div className="stat-card">
          <b>{chordBest > 0 ? `${chordBest} BPM` : "—"}</b>
          <span>最快速度</span>
        </div>
        <div className="stat-card">
          <b>{chordMinutes} 分钟</b>
          <span>转换累计</span>
        </div>
      </div>
      <ul className="stat-list">
        {PROGRESSIONS.map((progression) => {
          const record = chords[progression.id];
          return (
            <li key={progression.id} data-chord={progression.id}>
              <span>{progression.name}</span>
              <span className="muted">
                {record
                  ? `${record.bestBpm} BPM · 练 ${record.sessions} 次${record.lastAt ? ` · ${record.lastAt.slice(5)}` : ""}`
                  : "还没练过"}
              </span>
            </li>
          );
        })}
      </ul>
      {chordDone === 0 ? (
        <p className="hint">去和弦页最下面的「转换练习」，一分钟一局，练完点「记成绩」。</p>
      ) : null}

      <h3 className="stat-sub">扒谱 · 听辨</h3>
      <div className="stat-grid">
        <div className="stat-card">
          <b>{ear.rounds > 0 ? `${ear.best}/${EAR_ROUND}` : "—"}</b>
          <span>最好成绩</span>
        </div>
        <div className="stat-card">
          <b>{ear.rounds} 轮</b>
          <span>练过的轮数</span>
        </div>
        <div className="stat-card">
          <b>{earRate === null ? "—" : `${earRate}%`}</b>
          <span>总正确率（{earCorrect}/{earTotal} 题）</span>
        </div>
      </div>
      <ul className="stat-list">
        {earKinds.map((kind) => (
          <li key={kind.id} data-ear={kind.id}>
            <span>{kind.label}</span>
            <span className="muted">
              {kind.total > 0 ? `${kind.correct}/${kind.total} · ${kind.rate}%` : "还没练过"}
            </span>
          </li>
        ))}
      </ul>
      {ear.rounds === 0 ? (
        <p className="hint">去扒谱页的「练 · 听辨」，一轮 8 题，五种题型挑一种就能开始。</p>
      ) : (
        <p className="hint">
          上次练是 {ear.lastAt ? ear.lastAt.slice(5).replace("-", "/") : "—"}
          {" · "}
          <button type="button" className="btn-quiet" onClick={() => goTo("ear")}>
            再去练一轮
          </button>
        </p>
      )}
      {earSpark && (
        <div className="ear-trend">
          <svg
            className="curve-svg"
            viewBox="0 0 120 30"
            role="img"
            aria-label={`最近 ${earDays.length} 个练习日的正确率：从 ${earRates[0]}% 到 ${earRates[earRates.length - 1]}%`}
          >
            <path d={earSpark.d} />
            <circle cx={earSpark.dots[earSpark.dots.length - 1].x} cy={earSpark.dots[earSpark.dots.length - 1].y} r={2} />
          </svg>
          <span className="muted">
            最近 {earDays.length} 个练习日正确率 {earRates[0]}% → {earRates[earRates.length - 1]}%
            （{earDays[0][0].slice(5).replace("-", "/")} → {earDays[earDays.length - 1][0].slice(5).replace("-", "/")}）
          </span>
        </div>
      )}

      <h3 className="stat-sub">稳不稳</h3>
      {steadyRuns.length === 0 ? (
        <p className="hint">
          去练习页最下面的「稳不稳」，跟着节拍器弹四小节，会算出每拍偏差的标准差。
          <button type="button" className="btn-quiet" onClick={() => goTo("practice", "steady")}>
            去练一遍
          </button>
        </p>
      ) : (
        <>
          <div className="stat-grid">
            <div className="stat-card">
              <b>{steadyBest ? steadyBest.stdevMs.toFixed(0) + " 毫秒" : "—"}</b>
              <span>最稳的一次 标准差</span>
            </div>
            <div className="stat-card">
              <b>{steadyLast ? steadyLast.stdevMs.toFixed(0) + " 毫秒" : "—"}</b>
              <span>最近一次 标准差</span>
            </div>
            <div className="stat-card">
              <b>{steadyRuns.length} 遍</b>
              <span>练过的遍数</span>
            </div>
          </div>
          {steadySpark && (
            <div className="ear-trend" data-steady-trend>
              <svg
                className="curve-svg steady-svg"
                viewBox="0 0 120 30"
                role="button"
                tabIndex={0}
                onClick={(event) => pickSteadyPoint(event)}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" && event.key !== " ") return;
                  event.preventDefault();
                  setSteadyPick((current) =>
                    current === null || current >= steadyWinRuns.length - 1 ? 0 : current + 1,
                  );
                }}
                aria-label={
                  "最近 " + steadyPoints.length + " 遍的标准差：从 " + Math.round(steadyPoints[0]) + " 毫秒到 " + Math.round(steadyPoints[steadyPoints.length - 1]) + " 毫秒，越低越稳；" +
                  "最稳的是第 " + (steadyBestIndex + 1) + " 遍（" + Math.round(steadyPoints[steadyBestIndex]) + " 毫秒），最快的一遍是 " + (steadyWindowRuns[steadyFastIndex]?.bpm ?? 0) + " BPM"
                }
              >
                <path d={steadySpark.d} />
                <circle cx={steadySpark.dots[steadySpark.dots.length - 1].x} cy={steadySpark.dots[steadySpark.dots.length - 1].y} r={2} />
                {steadyFastIndex >= 0 && (
                  <rect
                    className="curve-fast"
                    x={steadySpark.dots[steadyFastIndex].x - 2}
                    y={steadySpark.dots[steadyFastIndex].y - 2}
                    width={4}
                    height={4}
                  >
                    <title>最快的一遍：{steadyWindowRuns[steadyFastIndex]?.bpm ?? 0} BPM</title>
                  </rect>
                )}
                {steadyPick !== null && steadySpark.dots[steadyPick] && (
                  <circle
                    className="curve-picked"
                    cx={steadySpark.dots[steadyPick].x}
                    cy={steadySpark.dots[steadyPick].y}
                    r={2.6}
                  />
                )}
                {steadyBestIndex >= 0 && (
                  <circle
                    className="curve-best"
                    cx={steadySpark.dots[steadyBestIndex].x}
                    cy={steadySpark.dots[steadyBestIndex].y}
                    r={2.8}
                  >
                    <title>最稳的一遍：{Math.round(steadyPoints[steadyBestIndex] ?? 0)} 毫秒</title>
                  </circle>
                )}
              </svg>
              <span className="muted">
                最近 {steadyPoints.length} 遍：{Math.round(steadyPoints[0])} → {Math.round(steadyPoints[steadyPoints.length - 1])} 毫秒（越低越稳）
                <span className="steady-marks">
                  <i className="mark-best" aria-hidden="true" /> 最稳
                  <i className="mark-fast" aria-hidden="true" /> 最快
                </span>
              </span>
              {steadyPicked && (
                <>
                  <span className="steady-day" role="status">
                    {steadyPicked.date.slice(5).replace("-", "/")} · {steadyPicked.bpm} BPM ·{" "}
                    {/* v0.143.0：只弹了几小节的，写清是哪一段，别让人以为是整段；v0.144.0 起单独一枚小标签 */}
                    {steadyPicked.fromBar && steadyPicked.toBar ? (
                      <span className="steady-range-tag steady-day-range">
                        只弹 {steadyPicked.fromBar}–{steadyPicked.toBar} 小节
                      </span>
                    ) : (
                      `${steadyPicked.bars} 小节`
                    )}{" "}
                    · ±
                    {Math.round(steadyPicked.stdevMs)} 毫秒 · 漂移 {steadyPicked.driftMsPerBeat > 0 ? "+" : ""}
                    {steadyPicked.driftMsPerBeat} 毫秒/拍 · {steadyPicked.hits} 下
                  </span>
                  {steadyCompare && <span className="steady-vs">{steadyCompare}</span>}
                  <button
                    type="button"
                    className="btn-quiet steady-again"
                    onClick={() =>
                      // 只弹过局部的，带着当时那几小节的绝对位置过去（v0.148.0）
                      goTo(
                        "practice",
                        "steady",
                        replayArgs(
                          steadyPicked.bpm,
                          steadyPicked.fromBar,
                          steadyPicked.toBar,
                          steadyPicked.totalBars ?? steadyPicked.bars,
                        ),
                      )
                    }
                  >
                    按这个速度再弹一遍
                  </button>
                </>
              )}
            </div>
          )}
          {steadyHalves && (
            <div className="steady-halves" data-steady-halves="">
              <svg
                className="curve-svg steady-halves-svg"
                viewBox="0 0 120 30"
                role="img"
                aria-label={
                  "最近 " + steadyHalfRuns.length + " 遍的前后半段：最后一遍前半 " + steadyHalves.lastFirst +
                  " 毫秒、后半 " + steadyHalves.lastSecond + " 毫秒（越往上越拖，越往下越抢）"
                }
              >
                <line className="steady-halves-mid" x1={4} y1={Number(steadyHalves.midY)} x2={116} y2={Number(steadyHalves.midY)} />
                <path className="steady-half-first" d={steadyHalves.first} />
                <path className="steady-half-second" d={steadyHalves.second} />
              </svg>
              <span className="muted">
                {steadyHalfRuns.length} 遍的前半 / 后半各自偏多少（越往上越拖）
                <span className="steady-marks">
                  <i className="mark-first" aria-hidden="true" /> 前半
                  <i className="mark-second" aria-hidden="true" /> 后半
                </span>
              </span>
            </div>
          )}
          <p className="hint">
            {steadyBest ? "最稳的一遍是 " + steadyBest.bpm + " BPM、" + steadyBest.bars + " 小节。" : ""}
            <button type="button" className="btn-quiet" onClick={() => goTo("practice", "steady")}>
              再弹一遍
            </button>
            <span className="steady-clear">
              <select
                className="steady-clear-pick"
                aria-label="清掉多少遍「稳不稳」的记录"
                value={steadyClear}
                onChange={(event) => {
                  const raw = event.target.value;
                  const next: "all" | 5 | 10 = raw === "all" ? "all" : (Number(raw) as 5 | 10);
                  setSteadyClear(next);
                  saveSettings({ ...loadSettings(), steadyClear: next });
                }}
              >
                <option value="all">全部 {steadyRuns.length} 遍</option>
                <option value="5">最近 5 遍</option>
                <option value="10">最近 10 遍</option>
              </select>
              <button
                type="button"
                className="btn-quiet"
                onClick={() => {
                  if (steadyRuns.length === 0) return;
                  const removeCount = steadyClear === "all" ? steadyRuns.length : Math.min(steadyClear, steadyRuns.length);
                  setSteadyUndo(steadyRuns);
                  setSteadyRemoved(removeCount);
                  restoreRuns(steadyRuns.slice(0, steadyRuns.length - removeCount));
                  setSteadyBump((value) => value + 1);
                  setSteadyPick(null);
                }}
              >
                清掉
              </button>
            </span>
          </p>
        </>
      )}

      {loopGroups.length > 0 && (
        <>
          <h3 className="stat-sub">
            循环流水
            <span className="stat-sub-note">最近练的几段</span>
          </h3>
          <ul className="loop-list" data-loop-list="">
            {loopGroups.map((group) => {
              const name =
                group.fromBar === group.toBar
                  ? `第 ${group.fromBar} 小节`
                  : `第 ${group.fromBar}–${group.toBar} 小节`;
              const recent = group.recent.slice(-6);
              return (
                <li key={group.key}>
                  <button
                    type="button"
                    className="loop-row"
                    title="点一下只弹这几小节；长按带着这次的轮数直接开弹"
                    onPointerDown={() => startLoopHold(group)}
                    onPointerUp={clearLoopHold}
                    onPointerLeave={clearLoopHold}
                    onPointerCancel={clearLoopHold}
                    onClick={() => {
                      if (loopHoldRef.current.fired) {
                        loopHoldRef.current.fired = false;
                        return;
                      }
                      goTo("practice", "steady", replayArgs(group.bpm, group.fromBar, group.toBar));
                    }}
                  >
                    <span className="curve-name">{name}</span>
                    {recent.length >= 2 ? (
                      <svg
                        className="curve-svg loop-svg"
                        viewBox="0 0 80 24"
                        role="img"
                        aria-label={`${name} 练过 ${group.count} 次、共 ${group.rounds} 轮；最近几次的轮数：${recent.join("、")}`}
                      >
                        <path d={loopSparkPath(group.recent)} />
                      </svg>
                    ) : (
                      <span />
                    )}
                    <span className="muted">
                      {group.count} 次 · 共 {group.rounds} 轮 · 最近 {group.last.slice(5)}
                    </span>
                    {group.lastDelta !== null && Math.abs(group.lastDelta) >= 1 ? (
                      <span className={`loop-delta${group.lastDelta > 0 ? " up" : " down"}`}>
                        比上次{group.lastDelta > 0 ? "稳" : "散"} {Math.abs(Math.round(group.lastDelta))} 毫秒
                      </span>
                    ) : null}
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}

      {steadyUndo && (
        <UndoToast
          message={`清掉了 ${steadyRemoved} 遍「稳不稳」的记录（还剩 ${Math.max(0, steadyUndo.length - steadyRemoved)} 遍）`}
          onUndo={() => {
            restoreRuns(steadyUndo);
            setSteadyUndo(null);
            setSteadyBump((value) => value + 1);
          }}
          onClose={() => setSteadyUndo(null)}
        />
      )}

      {segUndo && (
        <UndoToast
          message={`划掉了「${segUndo.title} 第 ${
            segUndo.from === segUndo.to ? segUndo.from : `${segUndo.from}–${segUndo.to}`
          } 小节」这一段`}
          onUndo={() => {
            restoreSegment(segUndo);
            setSegUndo(null);
            setSegBump((value) => value + 1);
          }}
          onClose={() => setSegUndo(null)}
        />
      )}

      {restoreUndo && (
        <UndoToast
          message={`恢复了「${restoreUndo.title} 第 ${
            restoreUndo.from === restoreUndo.to
              ? restoreUndo.from
              : `${restoreUndo.from}–${restoreUndo.to}`
          } 小节」这一段`}
          onUndo={() => {
            writeRecord(restoreUndo.songId, restoreUndo.record);
            setRestoreUndo(null);
            setJustRestored(null);
            setSegBump((value) => value + 1);
          }}
          onClose={() => setRestoreUndo(null)}
        />
      )}

      <h3 className="stat-sub">最近战绩</h3>
      {summary.perfectCount === 0 && summary.completed === 0 ? (
        <p className="hint">还没有记录。去「音阶游戏」打一关，这里就会长出来。</p>
      ) : (
        <ul className="stat-list">
          {LEVELS.filter((l) => progress[l.id]?.completed)
            .slice(-5)
            .reverse()
            .map((l) => {
              const p = progress[l.id]!;
              return (
                <li key={l.id}>
                  <span>
                    {l.id} · {l.title}
                  </span>
                  <span className="muted">
                    <Stars n={p.stars} /> {p.bestMs !== null ? fmt(p.bestMs) : "未全对"} · 尝试 {p.attempts} 次
                  </span>
                </li>
              );
            })}
        </ul>
      )}
    </section>
  );
}
