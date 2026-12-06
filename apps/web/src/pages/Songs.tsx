import { useEffect, useMemo, useRef, useState } from "react";
import {
  SONGS,
  songRunTab,
  dateKeyOf,
  noteJudge,
  pushBpmPoint,
  recordBlock,
  stageForCompleted,
  type Tab,
  type Song,
} from "@guitar/core";
import FollowAlong from "../components/FollowAlong";
import PlanButton from "../components/PlanButton";
import TabScore from "../components/TabScore";
import { useTone } from "../hooks/useTone";
import {
  loadPractice,
  loadProgress,
  loadRhythm,
  loadSettings,
  savePractice,
  saveRhythm,
  saveSettings,
  type RhythmRecords,
  type RhythmRecord,
  type SegPoint,
} from "../lib/storage";
import { pushRound } from "../lib/rounds";
import { markMakeupDone } from "../lib/makeup";
import { isMutedSeg, visibleSegHistory } from "../lib/segments";
import { pushSteadyPoint } from "../lib/steady";
import { parseHash } from "../lib/nav";
import { JUDGE_LEVEL_LABEL, judgeLevelOf, setJudgeLevel, type JudgeLevel } from "../lib/judge-levels";

const LEVEL_LABEL = { 1: "入门", 2: "基础", 3: "进阶" } as const;

interface FollowTarget {
  id: string;
  name: string;
  bpm: [number, number];
  tab: Tab;
  meter: string;
}

/** 曲目页（v0.174.0）：把碎片练习串成「能弹一首」。 */
/** 卡片上「上次只练…」那枚按钮的悬浮说明（v0.192.0）：列出最近练过的几段，带次数（v0.193.0）。 */
function segTitle(row: { seg?: { from: number; to: number }; segHistory?: SegPoint[] }): string {
  const history = row.segHistory ?? [];
  const head = "点一下：按这一段圈回去，再走一遍";
  if (history.length === 0) return head;
  const list = [...history]
    .reverse()
    .slice(0, 3)
    .map(
      (item) =>
        `${item.at.slice(5)} 练的 第 ${item.from === item.to ? item.from : `${item.from}–${item.to}`} 小节${
          (item.times ?? 1) > 1 ? `（${item.times} 次）` : ""
        }`,
    );
  return `${head}。最近练过：${list.join("；")}`;
}

/** 最常圈着练的那一段（v0.193.0）：次数多的优先，一样多时取更近的。 */
function topSegment(history: SegPoint[]): SegPoint | null {
  let best: SegPoint | null = null;
  for (const item of history) {
    if (best === null) {
      best = item;
      continue;
    }
    const times = item.times ?? 1;
    const bestTimes = best.times ?? 1;
    // 同一天练过好几段时（`at` 都一样）取数组里靠后的那条——也就是最后圈的那段
    if (times > bestTimes || (times === bestTimes && item.at >= best.at)) best = item;
  }
  return best;
}

export default function Songs() {
  const { playTab, playTabs, stop } = useTone();
  const [records, setRecords] = useState<RhythmRecords>(() => loadRhythm());
  const [playhead, setPlayhead] = useState<{ ids: string[]; beat: number } | null>(null);
  const [target, setTarget] = useState<FollowTarget | null>(null);
  /** 每首练哪一段（v0.175.0）：整首 / A 段 1–4 / B 段 5–8 */
  const [sections, setSections] = useState<Record<string, "all" | "A" | "B">>({});
  /** 伴奏当背景时压到多少（0–100，v0.176.0）：旋律永远 100。 */
  const [balance, setBalance] = useState(() => loadSettings().songBalance);
  /** 只看哪一类（v0.178.0）：全部 / 整首练过 / 还差伴奏 / 还差旋律 / 还没练过。v0.179.0 起记住上次选的那类。 */
  const [filter, setFilter] = useState<"all" | "both" | "melody" | "strum" | "none">(
    () => loadSettings().songFilter,
  );
  const today = dateKeyOf(new Date());

  const previousOf = (id: string) => (records[id]?.history ?? []).slice(-1)[0];
  const beatOf = (id: string) => (playhead && playhead.ids.includes(id) ? playhead.beat : null);

  const doneCount = useMemo(
    () => SONGS.filter((song) => (records[`${song.id}-melody`]?.sessions ?? 0) > 0).length,
    [records],
  );
  /** 旋律和伴奏都跟练过的首数（v0.177.0）：卡片上的「整首都练过」徽章与这句进度都读它。 */
  const bothCount = useMemo(
    () =>
      SONGS.filter(
        (song) =>
          (records[`${song.id}-melody`]?.bestBpm ?? 0) > 0 &&
          (records[`${song.id}-strum`]?.bestBpm ?? 0) > 0,
      ).length,
    [records],
  );

  /** 每首的练到哪一步（v0.178.0）：徽章、筛子、计数都读这一份。 */
  const songRows = useMemo(
    () =>
      SONGS.map((song) => {
        const melodyId = `${song.id}-melody`;
        const strumId = `${song.id}-strum`;
        const melodyBest = records[melodyId]?.bestBpm;
        const strumBest = records[strumId]?.bestBpm;
        const tone =
          melodyBest !== undefined && strumBest !== undefined
            ? "both"
            : melodyBest !== undefined
              ? "melody"
              : strumBest !== undefined
                ? "strum"
                : "none";
        const badge =
          tone === "both"
            ? { text: "整首都练过", tone: "both" as const }
            : tone === "melody"
              ? { text: "还差伴奏", tone: "half" as const }
              : tone === "strum"
                ? { text: "还差旋律", tone: "half" as const }
                : { text: "还没练过", tone: "none" as const };
        const runRecord = records[`${song.id}-run`];
        return {
          song,
          melodyId,
          strumId,
          melodyBest,
          strumBest,
          tone,
          badge,
          wholeRuns: runRecord?.wholeRuns ?? 0,
          wholeHistory: runRecord?.wholeHistory ?? [],
          runJudged: (runRecord?.steadyHistory?.length ?? 0) > 0,
          // 划掉过的段（v0.195.0）两页口径一致：卡片也不推荐它
          seg:
            runRecord?.seg && !isMutedSeg(runRecord, runRecord.seg.from, runRecord.seg.to)
              ? runRecord.seg
              : undefined,
          segHistory: visibleSegHistory(runRecord),
          // 走到第几节就停了（v0.213.0）：补账里已经写着，卡片上也给一句、点一下从那儿接着走
          lastBar: runRecord?.lastBar,
          lastAt:
            [records[melodyId]?.lastAt ?? "", records[strumId]?.lastAt ?? "", runRecord?.lastAt ?? ""]
              .sort()
              .slice(-1)[0] ?? "",
        };
      }),
    [records],
  );
  const [wholeOnly, setWholeOnly] = useState(false);
  const [sortByWhole, setSortByWhole] = useState(() => loadSettings().songSortWhole);
  /** 「只看判过稳」跟统计页共用 `Settings.songJudgeOnly`（v0.191.0）：两页看到的是同一批曲子。 */
  const [judgeOnly, setJudgeOnly] = useState(() => loadSettings().songJudgeOnly);
  /**
   * 从「筛空了的空态」点「去走一首」进来（v0.193.0）：走通一遍就把筛子关掉——
   * 否则练完回来还是空的，人会以为白练了。
   */
  const autoClearJudge = useRef(false);
  /**
   * 走通筛选 + 排序（v0.181.0）：整套过一遍才是「整首」，所以它单独一层筛子，
   * 跟「还差伴奏」这类进度筛子叠加使用（先按进度筛，再挑走过整首的）。
   */
  /** 练过旋律或伴奏的曲目有几首（v0.190.0）：一首都没走通时用来换占位句。 */
  const touchedCount = songRows.filter((row) => row.melodyBest > 0 || row.strumBest > 0).length;
  const shownRows = (() => {
    const byTone = filter === "all" ? songRows : songRows.filter((row) => row.tone === filter);
    const byWhole = wholeOnly ? byTone.filter((row) => row.wholeRuns > 0) : byTone;
    // 「只看判过稳」（v0.191.0）：跟统计页共用同一枚设置，筛的是「整首连弹判过稳」的曲子
    // v0.191.0 起再叠一层「走通过的」——只判过一段、没走完整首的不算，免得空态看起来像 bug
    const byJudge = judgeOnly ? byWhole.filter((row) => row.runJudged && row.wholeRuns > 0) : byWhole;
    return sortByWhole
      ? [...byJudge].sort((a, b) => b.wholeRuns - a.wholeRuns || b.song.no - a.song.no)
      : byJudge;
  })();
  const wholeRunCount = songRows.filter((row) => row.wholeRuns > 0).length;
  const judgedCount = songRows.filter((row) => row.runJudged && row.wholeRuns > 0).length;

  // 进来先滚到上次看的那首（v0.180.0）：六张卡一屏放不下，回来还得自己找一遍。
  // 带 `run=<曲目 id>` 时（v0.183.0，从统计页「走通最多」点过来）直接开那一首的整首连弹。
  useEffect(() => {
    const route = parseHash(window.location.hash);
    const runId = route?.query.run;
    const runBpmRaw = Number(route?.query.bpm);
    const runBpm =
      Number.isInteger(runBpmRaw) && runBpmRaw >= 40 && runBpmRaw <= 200 ? runBpmRaw : undefined;
    // 那一遍圈住的小节（v0.191.0）：统计页的「再走一遍」会一起带过来，照着同一段圈
    const runFromRaw = Number(route?.query.from);
    const runToRaw = Number(route?.query.to);
    const runRange =
      Number.isInteger(runFromRaw) &&
      Number.isInteger(runToRaw) &&
      runFromRaw >= 1 &&
      runToRaw >= runFromRaw &&
      runToRaw <= 8
        ? { from: runFromRaw, to: runToRaw }
        : undefined;
    if (runId) {
      const song = SONGS.find((item) => item.id === runId);
      window.history.replaceState(null, "", "#songs");
      if (song) {
        followRun(song, runBpm, runRange);
        return;
      }
    }
    const last = loadSettings().songLast;
    if (!last) return;
    const node = document.getElementById(`song-${last}`);
    if (!node) return;
    node.scrollIntoView({ block: "center", behavior: "smooth" });
    node.classList.add("song-last");
    const timer = window.setTimeout(() => node.classList.remove("song-last"), 2400);
    return () => window.clearTimeout(timer);
  }, []);

  function audition(id: string, tab: Tab, bpm: number): void {
    stop();
    setPlayhead({ ids: [id], beat: 0 });
    playTab(tab, bpm, {
      onBeat: (beat) => setPlayhead(beat < 0 ? null : { ids: [id], beat }),
    });
  }

  /** 两个声部一起听：旋律 + 伴奏叠在同一条时间轴上（v0.175.0）。 */
  function auditionBoth(song: Song): void {
    stop();
    const ids = [`${song.id}-melody`, `${song.id}-strum`];
    setPlayhead({ ids, beat: 0 });
    playTabs([song.melody, song.strum], song.bpm[0], {
      gains: [1, balance / 100],
      onBeat: (beat) => setPlayhead(beat < 0 ? null : { ids, beat }),
    });
  }

  function changeBalance(next: number): void {
    setBalance(next);
    saveSettings({ ...loadSettings(), songBalance: next });
  }

  /** 换筛子（v0.179.0）：顺手记住，下次进来还是这一类。 */
  function changeFilter(next: "all" | "both" | "melody" | "strum" | "none"): void {
    setFilter(next);
    saveSettings({ ...loadSettings(), songFilter: next });
  }

  /** 自动判稳出结果（v0.177.0）：补到那条跟练曲线的当天点上，也进「稳度」那条线（v0.178.0）。 */
  function judgeTarget(entry: { bpm: number; stdevMs: number }): void {
    if (!target) return;
    const previous = records[target.id];
    if (!previous) return;
    const steadyHistory = pushSteadyPoint(previous.steadyHistory, {
      date: today,
      bpm: entry.bpm,
      stdevMs: entry.stdevMs,
      ...(target.id.includes("-") && target.tab.bars > 0 ? { totalBars: target.tab.bars } : {}),
    });
    const bestSteady = Math.min(previous.steadyStdev ?? Number.POSITIVE_INFINITY, entry.stdevMs);
    const next: RhythmRecords = {
      ...records,
      [target.id]: {
        ...previous,
        history: noteJudge(previous.history, today, entry.bpm, entry.stdevMs),
        steadyHistory,
        steadyStdev: Math.round(bestSteady * 10) / 10,
      },
    };
    setRecords(next);
    saveRhythm(next);
  }

  /** 圈着段收起面板（v0.191.0）：记一笔「上次只练了哪几小节」，卡片上就能写出来。
   *  v0.192.0 起同时记进 segHistory（同一段再练只刷新日期、最多 8 段）。
   *  v0.193.0 起记次数：同一段再练一次就 +1，卡片上按「练得最多」挑一段显示。 */
  function rememberSegment(seg: { from: number; to: number }): void {
    if (!target) return;
    const previous = records[target.id];
    if (!previous) return;
    const kept = [...(previous.segHistory ?? [])];
    const index = kept.findIndex((item) => item.from === seg.from && item.to === seg.to);
    const times =
      index >= 0 ? Math.min(999, (kept[index].times ?? 1) + 1) : 1;
    const rest = kept.filter((_, position) => position !== index);
    const segHistory = [...rest, { ...seg, at: today, times }].slice(-8);
    // 真去练这一段了：把「划掉」解除（v0.195.0）——练了就是还想练
    const muteSegs = (previous.muteSegs ?? []).filter(
      (item) => item.from !== seg.from || item.to !== seg.to,
    );
    const nextRecord: RhythmRecord = { ...previous, seg, segHistory };
    if (muteSegs.length) nextRecord.muteSegs = muteSegs;
    else delete nextRecord.muteSegs;
    const next: RhythmRecords = { ...records, [target.id]: nextRecord };
    setRecords(next);
    saveRhythm(next);
  }

  function record(result: {
    bpm: number;
    minutes: number;
    complete: boolean;
    reachedBar?: number;
  }): void {
    if (!target) return;
    const previous = records[target.id];
    const wholeRuns = (previous?.wholeRuns ?? 0) + (result.complete ? 1 : 0);
    // 走通的那一遍连速度一起记（v0.183.0）：同一天只留最快的一次
    const wholeHistory = (() => {
      if (!result.complete) return previous?.wholeHistory ?? [];
      const kept = (previous?.wholeHistory ?? []).filter((point) => point.date !== today);
      return [...kept, { date: today, bpm: Math.round(result.bpm) }]
        .sort((a, b) => a.date.localeCompare(b.date))
        .slice(-24);
    })();
    // 每天练了多久（v0.195.0）：同一首歌这周练了多少分钟靠它算
    const todayMinutes = (previous?.days ?? []).find((point) => point.date === today)?.minutes ?? 0;
    const days = [
      ...(previous?.days ?? []).filter((point) => point.date !== today),
      { date: today, minutes: Math.min(999, todayMinutes + result.minutes) },
    ]
      .sort((a, b) => a.date.localeCompare(b.date))
      .slice(-60);
    const next: RhythmRecords = {
      ...records,
      [target.id]: {
        bestBpm: Math.max(previous?.bestBpm ?? 0, result.bpm),
        sessions: (previous?.sessions ?? 0) + 1,
        minutes: (previous?.minutes ?? 0) + result.minutes,
        lastAt: today,
        title: target.name,
        history: pushBpmPoint(previous?.history, today, result.bpm),
        days,
        ...(wholeRuns > 0 ? { wholeRuns } : {}),
        ...(wholeHistory.length ? { wholeHistory } : {}),
        // 停在哪一节（v0.211.0）：走通就清掉；没走完只记比上次更靠后的那一次
        ...(result.complete
          ? {}
          : {
              lastBar: Math.max(
                previous?.lastBar ?? 0,
                result.reachedBar ?? previous?.lastBar ?? 1,
              ),
            }),
      },
    };
    setRecords(next);
    saveRhythm(next);

    // 补一首的那次走完了（v0.204.0）：把那天那首标上 done，统计页就不用再催。
    // 记录键是 `${song.id}-run`，补一首记的是 `song.id`，所以剥掉后缀再比。
    if (result.complete) markMakeupDone(target.id.replace(/-run$/, ""), today);

    // 从筛空的空态点进来、这次练完记了成绩：把「只看判过稳」关掉（v0.193.0）——
    // 不管走没走通，都不该让人练完回来还是面对一张空列表。
    if (autoClearJudge.current) {
      autoClearJudge.current = false;
      setJudgeOnly(false);
      saveSettings({ ...loadSettings(), songJudgeOnly: false });
    }

    const progress = loadProgress();
    const completed = Object.values(progress).filter((item) => item.completed).length;
    const log = loadPractice();
    savePractice(
      recordBlock(log, today, {
        drill: `rhythm:${target.id}`,
        minutes: result.minutes,
        stage: stageForCompleted(completed),
      }),
    );
  }

  function follow(song: Song, part: "melody" | "strum"): void {
    stop();
    saveSettings({ ...loadSettings(), songLast: song.id });
    const id = `${song.id}-${part}`;
    const section = sections[song.id] ?? "all";
    const loopRange =
      section === "A" ? { from: 1, to: 4 } : section === "B" ? { from: 5, to: 8 } : null;
    setTarget({
      id,
      name: `${song.title} · ${part === "melody" ? "旋律" : "伴奏"}${
        section === "all" ? "" : ` · ${section} 段`
      }`,
      bpm: [song.bpm[0], song.bpm[0] + 24],
      tab: part === "melody" ? song.melody : song.strum,
      meter: song.meter,
      ...(loopRange ? { loopRange } : {}),
    });
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  /**
   * 整首连弹（v0.179.0）：前四小节弹旋律、后四小节扫弦，接成一条八小节的谱。
   * 一次判稳量的是「两条合起来」——分头练各自的成绩不受影响，这条单独记 `${id}-run`。
   */
  function followRun(song: Song, bpmOverride?: number, picked?: { from: number; to: number }): void {
    stop();
    saveSettings({ ...loadSettings(), songLast: song.id });
    // 从统计页的走通明细点过来时带了那一次的速度（v0.186.0）：面板起始速度就按它。
    const speed =
      bpmOverride !== undefined && bpmOverride >= 40 && bpmOverride <= 200
        ? Math.round(bpmOverride)
        : song.bpm[0];
    const section = sections[song.id] ?? "all";
    // 统计页的「再走一遍」会把那一遍圈住的小节一起带过来（v0.191.0），优先照它圈。
    const loopRange =
      picked !== undefined
        ? picked
        : section === "A"
          ? { from: 1, to: 4 }
          : section === "B"
            ? { from: 5, to: 8 }
            : null;
    setTarget({
      id: `${song.id}-run`,
      name: `${song.title} · 整首连弹${section === "all" ? "" : ` · ${section} 段`}`,
      bpm: [speed, speed + 24],
      tab: songRunTab(song),
      meter: song.meter,
      ...(loopRange ? { loopRange } : {}),
    });
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  /** 占位句里的「去走一首」（v0.191.0）：挑最近练过、还没走通过的整首连弹；全走通过就挑第一首。
   *  v0.193.0：如果是从「筛空了的空态」点进来的，走通一遍后自动把筛子关掉。 */
  function startFirstRun(): void {
    autoClearJudge.current = judgeOnly;
    const pending = songRows.filter((row) => row.wholeRuns === 0);
    const next =
      [...pending].sort((a, b) => b.lastAt.localeCompare(a.lastAt))[0] ?? songRows[0];
    if (next !== undefined) followRun(next.song);
  }

  return (
    <section className="panel">
      <div className="panel-head">
        <h2>曲目</h2>
        <p>
          练到这里，可以试着弹一整首了。每首八小节：先只弹旋律、嘴里跟着唱，
          再把伴奏扫弦套进去。谱子都是标准调弦、前三个把位。
        </p>
      </div>

      <p className="song-progress" aria-label="曲目完成度">
        六首里已经跟练过 <b>{doneCount}</b> 首，整首（旋律 + 伴奏都练过）的 <b>{bothCount}</b> 首
        {doneCount === 0 ? "——从第 1 首开始，慢速先把旋律走顺。" : "，挑下一首没练过的接着来。"}
      </p>

      {/* 角标颜色说明（v0.187.0）：右上角那枚蓝标签的深浅按走通次数分三档。
          一次都没走通过的时候不显示——它是颜色说明，不是进度（v0.188.0）。 */}
      {songRows.some((row) => row.wholeRuns > 0) ? (
      <p className="song-legend" aria-label="角标颜色说明">
        <span className="song-legend-label">右上角那枚标签：</span>
        <span className="song-legend-chip" data-ran-tier={1} aria-hidden="true">
          走过整首
        </span>
        <span>1 次</span>
        <span className="song-legend-chip" data-ran-tier={2} aria-hidden="true">
          走过整首
        </span>
        <span>2–3 次</span>
        <span className="song-legend-chip" data-ran-tier={3} aria-hidden="true">
          走过整首
        </span>
        <span>6 次以上</span>
      </p>
      ) : (
        <p className="song-legend-note">
          <span>
            {touchedCount > 0
              ? `已经练过 ${touchedCount} 首的旋律或伴奏；把一首「整首连弹」从头走到尾，右上角就会亮起「走过整首」。`
              : "走过整首之后，这里会说明右上角那枚标签的颜色。"}
          </span>
          <button type="button" className="btn-quiet song-legend-go" onClick={startFirstRun}>
            去走一首 →
          </button>
        </p>
      )}

      {/* 只看某一类（v0.178.0）：练到哪了这件事，一眼就该看得出还差哪几首 */}
      <div className="song-filter" role="group" aria-label="只看哪一类曲目">
        {([
          { id: "all", label: "全部" },
          { id: "both", label: "整首练过" },
          { id: "melody", label: "还差伴奏" },
          { id: "strum", label: "还差旋律" },
          { id: "none", label: "还没练过" },
        ] as const).map((item) => {
          const count =
            item.id === "all" ? songRows.length : songRows.filter((row) => row.tone === item.id).length;
          return (
            <button
              key={item.id}
              type="button"
              className={`chip${filter === item.id ? " on" : ""}`}
              aria-pressed={filter === item.id}
              onClick={() => changeFilter(item.id)}
            >
              {item.label} {count}
            </button>
          );
        })}
        {/* 走通那一层（v0.181.0）：跟上面按进度的筛子叠加，另外能按走通次数排 */}
        <button
          type="button"
          className={`chip${wholeOnly ? " on" : ""}`}
          aria-pressed={wholeOnly}
          aria-label="只看走过整首的"
          onClick={() => setWholeOnly((value) => !value)}
        >
          走过整首 {wholeRunCount}
        </button>
        <button
          type="button"
          className={`chip${sortByWhole ? " on" : ""}`}
          aria-pressed={sortByWhole}
          aria-label="按走通次数排"
          onClick={() =>
            setSortByWhole((value) => {
              const next = !value;
              saveSettings({ ...loadSettings(), songSortWhole: next });
              return next;
            })
          }
        >
          按走通次数排
        </button>
        {/* 判过稳（v0.191.0）：和统计页共用一枚设置，筛的是「整首连弹判过稳」的曲子 */}
        {judgedCount > 0 && (
          <button
            type="button"
            className={`chip${judgeOnly ? " on" : ""}`}
            aria-pressed={judgeOnly}
            aria-label="只看判过稳的曲目"
            onClick={() =>
              setJudgeOnly((value) => {
                const next = !value;
                saveSettings({ ...loadSettings(), songJudgeOnly: next });
                return next;
              })
            }
          >
            只看判过稳 {judgedCount}
          </button>
        )}
      </div>

      <div className="song-grid">
        {shownRows.map((row) => {
          const { song, melodyId, strumId, melodyBest, strumBest, badge, wholeRuns, wholeHistory } = row;
          const wholeLast = wholeHistory.slice(-1)[0]?.bpm;
          /** 卡片上显示、点下去圈回的那一段（v0.193.0）：练得最多的优先，没练过就退回最后一次。 */
          const segPoint: { from: number; to: number; times?: number } | undefined =
            topSegment(row.segHistory) ?? row.seg;
          const segTimes = segPoint?.times ?? 1;
          return (
            <article
              className={`song-card${wholeRuns > 0 ? " song-ran" : ""}`}
              id={`song-${song.id}`}
              key={song.id}
              data-song-ran={wholeRuns}
            >
              {wholeRuns > 0 && (
                <button
                  type="button"
                  className="song-ran-corner"
                  data-ran-tier={wholeRuns >= 6 ? 3 : wholeRuns >= 3 ? 2 : 1}
                  aria-label={`再走一遍「${song.title}」的整首连弹`}
                  title="点一下直接开这一首的整首连弹"
                  onClick={() => followRun(song)}
                >
                  走过整首{wholeLast === undefined ? "" : ` · ${wholeLast} BPM`}
                </button>
              )}
              <div className="song-head">
                <span className="song-no">第 {song.no} 首</span>
                <h3>{song.title}</h3>
                <span className={`level-badge lv${song.level}`}>{LEVEL_LABEL[song.level]}</span>
                <span className={`song-badge ${badge.tone}`} data-song-badge={badge.tone}>
                  {badge.text}
                </span>
                {wholeRuns > 0 && (
                  <span className="song-whole" data-song-whole={wholeRuns}>
                    走通 {wholeRuns} 次
                    {wholeLast === undefined ? "" : ` · 最近 ${wholeLast} BPM`}
                    {segPoint === undefined ? null : (
                      <>
                        {" · "}
                        <button
                          type="button"
                          className="song-seg"
                          data-seg-times={segTimes}
                          title={segTitle(row)}
                          onClick={() => followRun(song, undefined, segPoint)}
                        >
                          {segTimes >= 2 ? "常练 " : "上次只练 "}
                          {segPoint.from === segPoint.to
                            ? `第 ${segPoint.from} 小节`
                            : `第 ${segPoint.from}–${segPoint.to} 小节`}
                          {segTimes >= 2 ? ` · ${segTimes} 次` : ""}
                        </button>
                      </>
                    )}
                  </span>
                )}
                {row.lastBar !== undefined && (
                  // 上次走到第几节就停了（v0.213.0）：点一下只圈那一节，从停下的地方接着走
                  <button
                    type="button"
                    className="song-lastbar"
                    data-song-lastbar={row.lastBar}
                    title={`上次停在第 ${row.lastBar} 节，点一下接着走`}
                    onClick={() => followRun(song, undefined, { from: row.lastBar!, to: row.lastBar! })}
                  >
                    上次停在第 {row.lastBar} 节
                  </button>
                )}
              </div>
              <p className="song-meta">
                {song.source} · {song.keyLabel} · {song.meter} · {song.bpm[0]}–{song.bpm[1]} BPM
              </p>
              <p className="song-chords">和弦：{song.chords.join(" – ")}</p>

              <div className="song-parts">
                <div className="song-part">
                  <h4>旋律</h4>
                  <TabScore id={melodyId} tab={song.melody} beat={beatOf(melodyId)} />
                  <p className="song-best">
                    {melodyBest === undefined ? "还没跟练过" : `最高 ${melodyBest} BPM`}
                  </p>
                </div>
                <div className="song-part">
                  <h4>伴奏</h4>
                  <TabScore id={strumId} tab={song.strum} beat={beatOf(strumId)} />
                  <p className="song-best">
                    {strumBest === undefined ? "还没跟练过" : `最高 ${strumBest} BPM`}
                  </p>
                </div>
              </div>

              <div className="song-sections">
                <label>
                  练哪一段
                  <select
                    aria-label={`${song.title} 练哪一段`}
                    value={sections[song.id] ?? "all"}
                    onChange={(event) =>
                      setSections((current) => ({
                        ...current,
                        [song.id]: event.target.value as "all" | "A" | "B",
                      }))
                    }
                  >
                    <option value="all">整首 8 小节</option>
                    <option value="A">A 段 1–4 小节</option>
                    <option value="B">B 段 5–8 小节</option>
                  </select>
                </label>
                <button type="button" className="btn-quiet" onClick={() => auditionBoth(song)}>
                  听两个声部一起
                </button>
                <label className="song-balance">
                  伴奏音量
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={10}
                    value={balance}
                    aria-label="两个声部一起听时伴奏的音量"
                    onChange={(event) => changeBalance(Number(event.target.value))}
                  />
                  <span className="song-balance-value">{balance}%</span>
                </label>
              </div>

              <div className="song-actions">
                <button
                  type="button"
                  className="btn"
                  onClick={() => audition(melodyId, song.melody, song.bpm[0])}
                >
                  试听旋律
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => audition(strumId, song.strum, song.bpm[0])}
                >
                  试听伴奏
                </button>
                <button type="button" className="btn primary" onClick={() => follow(song, "melody")}>
                  跟练旋律
                </button>
                <button type="button" className="btn" onClick={() => follow(song, "strum")}>
                  跟练伴奏
                </button>
                <button type="button" className="btn" onClick={() => followRun(song)}>
                  整首连弹
                </button>
                <PlanButton
                  title={`${song.title} · 旋律`}
                  tab={song.melody}
                  bpm={song.bpm[0]}
                  meter={song.meter}
                  suffix="旋律"
                />
                <PlanButton
                  title={`${song.title} · 伴奏`}
                  tab={song.strum}
                  bpm={song.bpm[0]}
                  meter={song.meter}
                  suffix="伴奏"
                />
              </div>

              <p className="song-tip">{song.tip}</p>
            </article>
          );
        })}
      </div>

      {shownRows.length === 0 && (
        <p className="song-empty" role="status">
          {judgeOnly
            ? "走过整首、并且判过稳的还没有——先在跟练里勾上「录下来自动判稳」，把一首从头走到尾。"
            : "这一类现在没有——换一个筛子看看。"}
          {judgeOnly && (
            <button type="button" className="btn-quiet song-legend-go" onClick={startFirstRun}>
              去走一首 →
            </button>
          )}
        </p>
      )}

      {target && (
        <FollowAlong
          target={target}
          onFinish={record}
          onClose={() => setTarget(null)}
          onRound={(entry) => pushRound(target.id, entry)}
          onJudge={judgeTarget}
          onSegment={rememberSegment}
          judgeLevel={judgeLevelOf(target.id)}
          onJudgeLevel={(level: JudgeLevel) => setJudgeLevel(target.id, level)}
          previous={previousOf(target.id)}
        />
      )}
    </section>
  );
}
