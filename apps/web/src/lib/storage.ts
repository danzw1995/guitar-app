import {
  addDays,
  dateKeyOf,
  fromLegacyBest,
  isValidDateKey,
  parseProgress,
  type BpmPoint,
  type LevelProgress,
  type PracticeLog,
  type ProgressMap,
  type SolfegeStyle,
  type SolfegeSystem,
} from "@guitar/core";
import { LEVELS, parMsOf } from "./levels";

export const PROGRESS_KEY = "guitar.progress.v1";
export const SETTINGS_KEY = "guitar.settings.v1";
/** 每日挑战记录：日期 -> 进度（复用同一套星级规则）。 */
export const DAILY_KEY = "guitar.daily.v1";
/** 练习记录：日期 -> 当天练了什么。 */
export const PRACTICE_KEY = "guitar.practice.v1";
/** 跟练记录：练习 id -> 最高速度与次数。 */
export const RHYTHM_KEY = "guitar.rhythm.v1";
/** 今天先不练的条目：日期 -> id 列表（只留最近 7 天）。 */
export const SKIPS_KEY = "guitar.skips.v1";
/** 这一周先不练：id -> 到哪天为止（含当天）。 */
export const PAUSES_KEY = "guitar.pauses.v1";
/** 每周目标的历史：周一 -> 那一周的分钟目标（改目标不会重判过去的周）。 */
export const GOALS_KEY = "guitar.goals.v1";
/** 听辨练习的记录：练了几轮、最好一轮对几道、两种题型各自的对错数。 */
export const EAR_KEY = "guitar.ear.v1";
/** v0.2.x 只存每关最佳时间，迁移时读一次。 */
const LEGACY_BEST_PREFIX = "guitar.best.";

export type DailyMap = Record<string, LevelProgress>;

/** 指板上显示什么：音名 / 唱名 / 两者。 */
export type LabelMode = "name" | "solfege" | "both";

/** 主题：跟随系统 / 一直深色 / 一直浅色（v0.136.0）。 */
export type ThemeMode = "auto" | "dark" | "light";

export interface Settings {
  /** 严格拼写：拼错算错，拿不到 2 星以上。 */
  strictSpelling: boolean;
  labels: LabelMode;
  solfegeSystem: SolfegeSystem;
  solfegeStyle: SolfegeStyle;
  /** 每周目标分钟数；0 = 不设目标（统计页就不画进度条）。 */
  weeklyGoal: number;
  /** 调音器上次用的那套调弦（`TUNING_PRESETS` 的 id，认不出来当标准）。 */
  tuning: string;
  /** 深色 / 浅色 / 跟随系统。 */
  theme: ThemeMode;
  /** 「稳不稳」上次用的速度（40–200）。 */
  steadyBpm: number;
  /** 「稳不稳」清空时上次选的那档（v0.142.0）：`all` / 5 / 10 */
  steadyClear: "all" | 5 | 10;
  /** 「稳不稳」上次数的小节数。 */
  steadyBars: number;
  /** 生成面板上次选的素材（v0.165.0）：自己生成 / 熟悉旋律 / 我存的谱。 */
  genMode: "skill" | "melody" | "my";
  /** 生成面板上次选的技能（`SKILLS` 的 id，认不出来当四分）。 */
  genSkill: string;
  /** 生成面板上次选的内置旋律（认不出来当第一条）。 */
  genMelody: string;
  /** 生成面板上次叠的技巧。 */
  genTech: "slide" | "hammer";
  /** 生成面板上次的难度档。 */
  genDensity: 1 | 2 | 3;
  /** 自己生成时上次的长度（小节）。 */
  genBars: number;
  /** 旋律 / 我存的谱上次的长度（小节）。 */
  genMelodyBars: number;
  /** 曲目页「听两个声部一起」时伴奏的音量（0–100，v0.176.0）。 */
  songBalance: number;
  /** 跟练自动判稳的松紧（v0.177.0）：宽一点 / 标准 / 严一点。 */
  judgeTolerance: "wide" | "normal" | "tight";
  /** 曲目页上次选的筛子（v0.179.0）：下次进来还是这一类。 */
  songFilter: "all" | "both" | "melody" | "strum" | "none";
  /** 曲目页上次看的那首（v0.180.0）：进来滚到它那张卡。 */
  songLast: string;
  /** 曲目页按走通次数排（v0.182.0）：下次进来还是这个顺序。 */
  songSortWhole: boolean;
  /** 「走通速度」那块只看判过稳的（v0.190.0）。 */
  songJudgeOnly: boolean;
  /** 练习页「补哪一首」记住上一首（v0.212.0）：下次默认还是它 */
  gapSong: string;
  /** 段折线上只画哪种标记（v0.202.0）：两个都画 / 只留最稳 / 只留最快。 */
  segMark: "both" | "best" | "fast";
}

export const DEFAULT_SETTINGS: Settings = {
  strictSpelling: false,
  labels: "name",
  solfegeSystem: "movable",
  solfegeStyle: "number",
  weeklyGoal: 0,
  tuning: "standard",
  theme: "auto",
  steadyBpm: 70,
  steadyClear: "all",
  steadyBars: 4,
  genMode: "skill",
  genSkill: "quarter",
  genMelody: "",
  genTech: "slide",
  genDensity: 2,
  genBars: 4,
  genMelodyBars: 4,
  songBalance: 60,
  judgeTolerance: "normal",
  songFilter: "all",
  songLast: "",
  songSortWhole: false,
  songJudgeOnly: false,
  gapSong: "",
  segMark: "both",
};

function readJson(key: string): unknown {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // 隐私模式 / 配额满：本次会话内进度仍在内存里，不阻断练习。
  }
}

function readLegacyBest(levelId: string): number | null {
  try {
    const raw = localStorage.getItem(LEGACY_BEST_PREFIX + levelId);
    if (!raw) return null;
    const ms = Number(raw);
    return Number.isFinite(ms) && ms > 0 ? ms : null;
  } catch {
    return null;
  }
}

function parOf(levelId: string): number | null {
  const level = LEVELS.find((l) => l.id === levelId);
  return level ? parMsOf(level) : null;
}

/**
 * 读进度，并把 v0.2.x 的 `guitar.best.<levelId>` 迁移过来。
 *
 * 旧值只在「全对」时写入，所以迁移结果是「已完成 + 最快全对用时」，
 * 星级由 `fromLegacyBest` 按达标时间重算（可能直接三星）。
 */
export function loadProgress(): ProgressMap {
  const merged = parseProgress(readJson(PROGRESS_KEY), parOf);
  for (const level of LEVELS) {
    if (merged[level.id]) continue;
    const legacy = readLegacyBest(level.id);
    if (legacy !== null) merged[level.id] = fromLegacyBest(legacy, parMsOf(level));
  }
  return merged;
}

export function saveProgress(progress: ProgressMap): void {
  writeJson(PROGRESS_KEY, progress);
}

/**
 * 每日挑战记录：`{ "2026-10-31": LevelProgress }`。
 * 复用 `parseProgress` 校验（这里传不了 parMs，星级沿用存档值），坏条目直接丢。
 */
export function loadDaily(): DailyMap {
  return parseProgress(readJson(DAILY_KEY)) as DailyMap;
}

export function saveDaily(daily: DailyMap): void {
  writeJson(DAILY_KEY, daily);
}

/** 清空进度，并顺手删掉旧版键，避免下次启动又被迁移回来。 */
export function clearProgress(): void {
  try {
    localStorage.removeItem(PROGRESS_KEY);
    localStorage.removeItem(DAILY_KEY);
    for (const level of LEVELS) localStorage.removeItem(LEGACY_BEST_PREFIX + level.id);
  } catch {
    // 忽略：清不掉时 refresh 后旧值会回来，但不影响当前会话。
  }
}

/**
 * 练习记录。坏数据整个键丢掉而不是让页面崩——
 * 练习历史比进度更容易被手改，宽容一点更安全。
 */
export function loadPractice(): PracticeLog {
  const raw = readJson(PRACTICE_KEY);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};

  const log: PracticeLog = {};
  for (const [date, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!isValidDateKey(date)) continue;
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const day = value as Record<string, unknown>;
    const minutes = Number(day.minutes);
    if (!Number.isFinite(minutes) || minutes < 0) continue;

    const stage = Number(day.stage);
    const bpmMax = Number(day.bpmMax);
    log[date] = {
      minutes: Math.round(minutes),
      stage: Number.isInteger(stage) && stage >= 0 && stage <= 5 ? stage : 0,
      done: Array.isArray(day.done)
        ? day.done.filter((id): id is string => typeof id === "string")
        : [],
      feel:
        day.feel === "steady" || day.feel === "ok" || day.feel === "shaky"
          ? day.feel
          : undefined,
      goal: typeof day.goal === "string" ? day.goal : undefined,
      bpmMax: Number.isFinite(bpmMax) && bpmMax > 0 ? bpmMax : undefined,
    };
  }
  return log;
}

export function savePractice(log: PracticeLog): void {
  writeJson(PRACTICE_KEY, log);
}

/** 跟练成绩：这条练习最快练到多少 BPM、练过几次。 */
export interface RhythmRecord {
  bestBpm: number;
  sessions: number;
  minutes: number;
  /** 最后一次练的日期（`YYYY-MM-DD`）。 */
  lastAt: string;
  /** 最高速度的变化：一天一个点，最多 60 个（v0.45.0 起记录）。 */
  history?: BpmPoint[];
  /**
   * 这一段里最卡的一处（v0.99.0）：跟练时点级数方块单独去练点得最多的那一小节。
   * 只记「用户自己标出来的」，不是猜的。
   */
  hardest?: { bar: number; degree: number; name: string; count: number; at?: string };
  /**
   * 「今天自己加的」那一条的名字（v0.104.0）。
   *
   * 加餐的 id 是运行时生成的（`p:extra-…`），计划表第二天就清空了；名字不跟着
   * 记录走的话，统计页「最卡的地方」过一天就只剩一串 id。
   */
  title?: string;
  /**
   * 单独练过的几处（v0.113.0）：跟练回执里点「只练这一处」时记一次。
   * 和 `hardest.count`（跟练时点级数方块的次数）分开算——一个是「卡」，一个是「回头练」。
   */
  spots?: SpotDrill[];
  /**
   * 这条练习「稳不稳」弹到过的最好成绩（v0.142.0）：标准差最小值，毫秒。
   * 只有从练习页那条「顺手弹一遍」进去弹的才写回来——面板里直接弹的不知道对应哪一条。
   */
  steadyStdev?: number;
  /**
   * 这条练习逐遍的稳度（v0.143.0）：只有从练习页「顺手弹一遍」进来弹的才记，
   * 一天一个点、最多 24 遍。统计页按练习画「稳度」曲线要用它。
   */
  steadyHistory?: SteadyPoint[];
  /**
   * 上次圈住练的那一段（v0.132.0）：第几小节到第几小节。
   *
   * 一圈几小节就是那天的练法，下次打开跟练直接照着圈回去，不用再从头挑一遍。
   */
  seg?: { from: number; to: number };
  /**
   * 最近圈着练过的那几段（v0.192.0）：从旧到新，最多 8 条。
   *
   * `seg` 只留最后一次，看不出「上上周也单练过 1–2 小节」；这里按 from–to 去重，
   * 同一段再练只把时间往新里写，卡片的 title 里能列出最近几段。
   */
  segHistory?: SegPoint[];
  /**
   * 这一遍走到第几小节就停了（v0.211.0）：补账里「没走完」的那几笔，
   * 下次点开能直接说「上次停在第 N 节」，不用再从第一小节摸。走通后清掉。
   */
  lastBar?: number;
  /**
   * 划掉、不再推荐的段（v0.195.0）：统计页点 × 之后记在这儿。
   *
   * 只从 `segHistory` 里删的话，下次再圈着练一遍它就又冒出来；这里单独记「不想再看见」，
   * 曲目页卡片和统计页都按它过滤——真去练这一段时（`rememberSegment`）再解除。
   */
  muteSegs?: MuteSeg[];
  /**
   * 每天练了多久（v0.195.0）：`{ date, minutes }`，同一天累加，最多 60 天。
   *
   * `minutes` 只有总和，看不出「这首这周练了多久」；曲目页和统计页按周加起来。
   */
  days?: DayMinutesPoint[];
  /**
   * 从头到尾一遍没停地走完过几次（v0.180.0）。
   *
   * 跟 `bestBpm` 分开记：速度只说明「弹到过多快」，这一条才说明「整首走通过了」——
   * 曲目页的「整首连弹」靠它显示「走通 N 次」，统计页那一行也写出来。
   */
  wholeRuns?: number;
  /**
   * 每次走通时的速度（v0.183.0）：哪天、多少 BPM，最多留 24 条。
   *
   * `wholeRuns` 只数次数；加上速度才看得出「走通的那几遍是越弹越快，还是勉强走完」。
   */
  wholeHistory?: WholeRunPoint[];
}

/** 一次「整首走通」的成绩：哪天、什么速度。 */
export interface WholeRunPoint {
  date: string;
  bpm: number;
}

/** 圈着练过的那一段：第几小节到第几小节、哪天练的（v0.192.0）、练过几次（v0.193.0）。 */
export interface SegPoint {
  from: number;
  to: number;
  at: string;
  /** 这一段一共圈着练过几次；老数据没有就按 1 算（v0.193.0） */
  times?: number;
}

/** 划掉、不再推荐的一段（v0.195.0）。
 *  v0.196.0 起顺手把「划掉那一刻」的样子记下来（哪天数、练过几次、是不是当时的「上次只练」），
 *  统计页那个「恢复」入口才能把它原样放回列表，而不是只留下一串区间。 */
export interface MuteSeg {
  from: number;
  to: number;
  /** 划掉时这一段最后一次是哪天（v0.196.0） */
  at?: string;
  /** 划掉时这一段一共练过几次（v0.196.0） */
  times?: number;
  /** 划掉时它正好是卡片上那句「上次只练第 N–M 小节」（v0.196.0） */
  wasSeg?: boolean;
}

/** 某一天在这个条目上练了多少分钟（v0.195.0）。 */
export interface DayMinutesPoint {
  date: string;
  minutes: number;
}

/** 某一遍「稳不稳」：哪天、什么速度、标准差多少（毫秒）。 */
export interface SteadyPoint {
  date: string;
  bpm: number;
  stdevMs: number;
  /** 只弹了某几小节才有；没有就是整段弹的（v0.144.0） */
  fromBar?: number;
  toBar?: number;
  /** 那一遍整段一共几小节（v0.148.0）：重弹时靠它还原面板上的「共几小节」档位 */
  totalBars?: number;
}

/** 某一处（第 N 小节第 M 级）单独练过几次。 */
export interface SpotDrill {
  bar: number;
  degree: number;
  name: string;
  times: number;
  lastAt: string;
}

export type RhythmRecords = Record<string, RhythmRecord>;

/** 曲线上的点只收合法日期与正数 BPM，按日期排好、最多留 60 个。 */
function parseHistory(value: unknown): BpmPoint[] {
  if (!Array.isArray(value)) return [];
  const points: BpmPoint[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object") continue;
    const point = raw as Record<string, unknown>;
    const date = typeof point.date === "string" ? point.date : "";
    const bpm = Number(point.bpm);
    if (!isValidDateKey(date) || !Number.isFinite(bpm) || bpm <= 0) continue;
    // 自动判稳记下的标准差（v0.177.0）：只收站得住的数，坏值就当没判过
    const stdevRaw = Number(point.stdevMs);
    const stdevMs =
      Number.isFinite(stdevRaw) && stdevRaw > 0 && stdevRaw < 500
        ? Math.round(stdevRaw * 10) / 10
        : null;
    points.push({
      date,
      bpm: Math.round(bpm),
      ...(stdevMs === null ? {} : { stdevMs }),
    });
  }
  points.sort((a, b) => a.date.localeCompare(b.date));
  return points.slice(-60);
}

/** 逐遍的稳度只收站得住的数：合法日期、40–200 BPM、0–500 毫秒；按日期排好、最多 24 个。 */
function parseSteadyHistory(value: unknown): SteadyPoint[] {
  if (!Array.isArray(value)) return [];
  const points: SteadyPoint[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object") continue;
    const point = raw as Record<string, unknown>;
    const date = typeof point.date === "string" ? point.date : "";
    const bpm = Number(point.bpm);
    const stdevMs = Number(point.stdevMs);
    if (!isValidDateKey(date)) continue;
    if (!Number.isFinite(bpm) || bpm < 40 || bpm > 200) continue;
    if (!Number.isFinite(stdevMs) || stdevMs <= 0 || stdevMs >= 500) continue;
    // 只弹某几小节的点也留着（v0.144.0）：统计页要标出「这一遍是只弹 2–3」
    const fromRaw = Number(point.fromBar);
    const toRaw = Number(point.toBar);
    const fromBar = Number.isInteger(fromRaw) && fromRaw >= 1 && fromRaw <= 24 ? fromRaw : 0;
    const toBar = Number.isInteger(toRaw) && toRaw >= fromBar && toRaw <= 24 ? toRaw : 0;
    const totalRaw = Number(point.totalBars);
    const totalBars =
      Number.isInteger(totalRaw) && totalRaw >= 1 && totalRaw <= 24 ? totalRaw : 0;
    points.push({
      date,
      bpm: Math.round(bpm),
      stdevMs: Math.round(stdevMs * 10) / 10,
      ...(fromBar && toBar ? { fromBar, toBar } : {}),
      ...(totalBars ? { totalBars } : {}),
    });
  }
  points.sort((a, b) => a.date.localeCompare(b.date));
  return points.slice(-24);
}

/** 走通的成绩：合法日期 + 40–200 BPM；同一天只留最快的那次，最多 24 条。 */
function parseWholeHistory(value: unknown): WholeRunPoint[] {
  if (!Array.isArray(value)) return [];
  const byDate = new Map<string, WholeRunPoint>();
  for (const raw of value) {
    if (!raw || typeof raw !== "object") continue;
    const point = raw as Record<string, unknown>;
    const date = typeof point.date === "string" ? point.date : "";
    const bpm = Number(point.bpm);
    if (!isValidDateKey(date)) continue;
    if (!Number.isFinite(bpm) || bpm < 40 || bpm > 200) continue;
    const next = { date, bpm: Math.round(bpm) };
    const previous = byDate.get(date);
    if (!previous || next.bpm > previous.bpm) byDate.set(date, next);
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date)).slice(-24);
}

/** 一张「id → 成绩」的表：跟练与和弦转换共用同一套形状。 */
/** 「最卡的一处」只收站得住的数：小节 ≥1、级数 0–7、名字是字符串、次数 ≥1。 */
function parseHardest(
  value: unknown,
): { bar: number; degree: number; name: string; count: number; at?: string } | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const item = value as Record<string, unknown>;
  const bar = Number(item.bar);
  const degree = Number(item.degree);
  const count = Number(item.count);
  if (!Number.isFinite(bar) || bar < 1) return undefined;
  if (!Number.isFinite(degree) || degree < 0 || degree > 7) return undefined;
  if (!Number.isFinite(count) || count < 1) return undefined;
  return {
    bar: Math.round(bar),
    degree: Math.round(degree),
    name: typeof item.name === "string" ? item.name : "",
    count: Math.round(count),
    // 是哪一天卡住的（v0.129.0）：曲线上那天的点要单独标出来。老记录没有就省掉。
    ...(typeof item.at === "string" && isValidDateKey(item.at) ? { at: item.at } : {}),
  };
}

/** 单独练过的那几处（v0.113.0）：只收站得住的行，按时间倒序留最近 6 处。 */
function parseSpots(value: unknown): SpotDrill[] {
  if (!Array.isArray(value)) return [];
  const spots: SpotDrill[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const item = raw as Record<string, unknown>;
    const bar = Number(item.bar);
    const degree = Number(item.degree);
    const times = Number(item.times);
    if (!Number.isFinite(bar) || bar < 1) continue;
    if (!Number.isFinite(degree) || degree < 0 || degree > 7) continue;
    if (!Number.isFinite(times) || times < 1) continue;
    spots.push({
      bar: Math.round(bar),
      degree: Math.round(degree),
      name: typeof item.name === "string" ? item.name : "",
      times: Math.round(times),
      lastAt: typeof item.lastAt === "string" ? item.lastAt : "",
    });
  }
  return spots.slice(-6);
}

/** 上次圈住练的那一段（v0.132.0）：两头都得是 1 起的小节号，且 from 不大于 to。 */
function parseSeg(value: unknown): { from: number; to: number } | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const item = value as Record<string, unknown>;
  const from = Number(item.from);
  const to = Number(item.to);
  if (!Number.isInteger(from) || !Number.isInteger(to)) return null;
  if (from < 1 || to < from || to > 99) return null;
  return { from, to };
}

/** 圈着练过的那几段（v0.192.0）：同一段只留最新那条，从旧到新，最多 8 条；练过几次也记着（v0.193.0）。 */
function parseSegHistory(value: unknown): SegPoint[] {
  if (!Array.isArray(value)) return [];
  const kept = new Map<string, SegPoint>();
  for (const raw of value) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const item = raw as Record<string, unknown>;
    const seg = parseSeg(item);
    if (seg === null) continue;
    if (typeof item.at !== "string" || !isValidDateKey(item.at)) continue;
    const timesRaw = Number(item.times);
    const times =
      Number.isInteger(timesRaw) && timesRaw > 0 ? Math.min(999, timesRaw) : 1;
    const key = `${seg.from}-${seg.to}`;
    const previous = kept.get(key);
    if (previous === undefined) {
      kept.set(key, { ...seg, at: item.at, times });
      continue;
    }
    const newer = item.at >= previous.at ? item.at : previous.at;
    kept.set(key, {
      ...seg,
      at: newer,
      times: Math.max(previous.times ?? 1, times),
    });
  }
  return [...kept.values()]
    .sort((a, b) => a.at.localeCompare(b.at))
    .slice(-8);
}

/** 划掉、不再推荐的段（v0.195.0）：只收合法区间，同一段只留一条，最多 8 段。
 *  v0.196.0 起把当时的日期 / 次数 / 是不是「上次只练」也留着，供「恢复」入口放回列表。 */
function parseMuteSegs(value: unknown): MuteSeg[] {
  if (!Array.isArray(value)) return [];
  const kept = new Map<string, MuteSeg>();
  for (const raw of value) {
    const seg = parseSeg(raw);
    if (seg === null) continue;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const item = raw as Record<string, unknown>;
    const at = typeof item.at === "string" && isValidDateKey(item.at) ? item.at : undefined;
    const timesRaw = Number(item.times);
    const times = Number.isInteger(timesRaw) && timesRaw > 0 ? Math.min(999, timesRaw) : undefined;
    const next: MuteSeg = { from: seg.from, to: seg.to };
    if (at !== undefined) next.at = at;
    if (times !== undefined) next.times = times;
    if (item.wasSeg === true) next.wasSeg = true;
    const previous = kept.get(`${seg.from}-${seg.to}`);
    // 同一条出现两次：日期新的留下，次数取大的
    if (previous === undefined) kept.set(`${seg.from}-${seg.to}`, next);
    else {
      kept.set(`${seg.from}-${seg.to}`, {
        ...(next.wasSeg === true || previous.wasSeg === true ? { wasSeg: true } : {}),
        from: seg.from,
        to: seg.to,
        ...(previous.at !== undefined || next.at !== undefined
          ? { at: (next.at ?? "") >= (previous.at ?? "") ? next.at ?? previous.at : previous.at }
          : {}),
        ...(previous.times !== undefined || next.times !== undefined
          ? { times: Math.max(previous.times ?? 1, next.times ?? 1) }
          : {}),
      });
    }
  }
  return [...kept.values()].slice(-8);
}

/** 每天练了多久（v0.195.0）：同一天相加，最多留 60 天。 */
function parseDays(value: unknown): DayMinutesPoint[] {
  if (!Array.isArray(value)) return [];
  const kept = new Map<string, number>();
  for (const raw of value) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const item = raw as Record<string, unknown>;
    const date = typeof item.date === "string" ? item.date : "";
    if (!isValidDateKey(date)) continue;
    const minutes = Number(item.minutes);
    if (!Number.isFinite(minutes) || minutes <= 0) continue;
    kept.set(date, (kept.get(date) ?? 0) + minutes);
  }
  return [...kept.entries()]
    .map(([date, minutes]) => ({ date, minutes: Math.round(Math.min(999, minutes)) }))
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(-60);
}

function parseRecords(raw: unknown): RhythmRecords {  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};

  const records: RhythmRecords = {};
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const item = value as Record<string, unknown>;
    const bestBpm = Number(item.bestBpm);
    const spots = parseSpots(item.spots);
    const seg = parseSeg(item.seg);
    const segHistory = parseSegHistory(item.segHistory);
    const muteSegs = parseMuteSegs(item.muteSegs);
    const days = parseDays(item.days);
    const steadyHistory = parseSteadyHistory(item.steadyHistory);
    const steadyStdevRaw = Number(item.steadyStdev);
    const steadyStdev =
      Number.isFinite(steadyStdevRaw) && steadyStdevRaw > 0 && steadyStdevRaw < 500
        ? Math.round(steadyStdevRaw * 10) / 10
        : null;
    const wholeRunsRaw = Number(item.wholeRuns);
    const wholeRuns =
      Number.isInteger(wholeRunsRaw) && wholeRunsRaw > 0 ? Math.min(999, wholeRunsRaw) : 0;
    const wholeHistory = parseWholeHistory(item.wholeHistory);
    const lastBarRaw = Number(item.lastBar);
    const lastBar =
      Number.isInteger(lastBarRaw) && lastBarRaw >= 1 && lastBarRaw <= 99 ? lastBarRaw : null;
    // 只单独练过某一处、还没整段练完时 bestBpm 会是 0——这种记录也得留住（v0.113.0）
    if (!Number.isFinite(bestBpm) || bestBpm < 0) continue;
    if (
      bestBpm <= 0 &&
      spots.length === 0 &&
      steadyStdev === null &&
      steadyHistory.length === 0 &&
      wholeRuns === 0 &&
      wholeHistory.length === 0 &&
      segHistory.length === 0
    )
      continue;
    records[id] = {
      bestBpm: Math.round(bestBpm),
      sessions: Number.isFinite(Number(item.sessions)) ? Number(item.sessions) : 1,
      minutes: Number.isFinite(Number(item.minutes)) ? Math.max(0, Number(item.minutes)) : 0,
      lastAt: typeof item.lastAt === "string" ? item.lastAt : "",
      history: parseHistory(item.history),
      hardest: parseHardest(item.hardest),
      ...(spots.length ? { spots } : {}),
      ...(seg ? { seg } : {}),
      ...(segHistory.length ? { segHistory } : {}),
      ...(lastBar !== null ? { lastBar } : {}),
      ...(muteSegs.length ? { muteSegs } : {}),
      ...(days.length ? { days } : {}),
      ...(steadyStdev !== null ? { steadyStdev } : {}),
      ...(steadyHistory.length ? { steadyHistory } : {}),
      ...(wholeRuns > 0 ? { wholeRuns } : {}),
      ...(wholeHistory.length ? { wholeHistory } : {}),
      ...(typeof item.title === "string" && item.title.trim()
        ? { title: item.title.trim() }
        : {}),
    };
  }
  return records;
}

export function loadRhythm(): RhythmRecords {
  return parseRecords(readJson(RHYTHM_KEY));
}

/** 和弦转换的成绩：每组进行练到多快（v0.59.0 起）。 */
export const CHORDS_KEY = "guitar.chords.v1";

export function loadChords(): RhythmRecords {
  return parseRecords(readJson(CHORDS_KEY));
}

export function saveChords(records: RhythmRecords): void {
  writeJson(CHORDS_KEY, records);
}

export function saveRhythm(records: RhythmRecords): void {
  writeJson(RHYTHM_KEY, records);
}

/** `日期 → 今天点了「换一条」的 id`。 */
export type SkipLog = Record<string, string[]>;

/** 只留最近 7 天：再早的跳过没有意义，也不需要一直占着存储。 */
const SKIP_DAYS = 7;

export function loadSkips(today = dateKeyOf(new Date())): SkipLog {
  const raw = readJson(SKIPS_KEY);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};

  const log: SkipLog = {};
  for (const [date, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!isValidDateKey(date) || !Array.isArray(value)) continue;
    const ids = value.filter((id): id is string => typeof id === "string" && id !== "");
    if (ids.length === 0) continue;
    log[date] = ids;
  }
  return pruneSkips(log, today);
}

export function saveSkips(log: SkipLog): void {
  writeJson(SKIPS_KEY, log);
}

/** 那天点了「换一条」的 id（没有就是空集合）。 */
export function skipsOf(log: SkipLog, date: string): Set<string> {
  return new Set(log[date] ?? []);
}

/** 加一条跳过，返回新的表（不改原对象）。 */
export function addSkip(log: SkipLog, date: string, id: string): SkipLog {
  const ids = log[date] ?? [];
  if (ids.includes(id)) return log;
  return { ...log, [date]: [...ids, id] };
}

/** 撤掉一条跳过（「撤销」用），那天没别的了就整天空着。 */
export function removeSkip(log: SkipLog, date: string, id: string): SkipLog {
  const ids = (log[date] ?? []).filter((item) => item !== id);
  const next = { ...log };
  if (ids.length === 0) delete next[date];
  else next[date] = ids;
  return next;
}

/** 去掉 `today` 往前 7 天以外的记录。 */
function pruneSkips(log: SkipLog, today: string): SkipLog {
  const keep = new Set<string>();
  for (let back = 0; back < SKIP_DAYS; back += 1) keep.add(addDays(today, -back));
  const out: SkipLog = {};
  for (const [date, ids] of Object.entries(log)) {
    if (keep.has(date)) out[date] = ids;
  }
  return out;
}

/** `id → 到哪天为止先不练`（含当天，日期格式 YYYY-MM-DD）。 */
export type PauseLog = Record<string, string>;

/** `周一 → 那一周的分钟目标`；只记设过目标的周，最早那周之前不算。 */
export type GoalLog = Record<string, number>;

export function loadGoals(): GoalLog {
  const raw = readJson(GOALS_KEY);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};

  const log: GoalLog = {};
  for (const [week, minutes] of Object.entries(raw as Record<string, unknown>)) {
    if (!isValidDateKey(week)) continue;
    const value = Number(minutes);
    if (!Number.isFinite(value) || value <= 0) continue;
    log[week] = Math.min(600, Math.round(value));
  }
  return log;
}

export function saveGoals(log: GoalLog): void {
  writeJson(GOALS_KEY, log);
}

/** 「这一周先不练」默认压后 7 天（含今天）。 */
const PAUSE_DAYS = 7;

export function loadPauses(today = dateKeyOf(new Date())): PauseLog {
  const raw = readJson(PAUSES_KEY);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};

  const log: PauseLog = {};
  for (const [id, until] of Object.entries(raw as Record<string, unknown>)) {
    if (id === "" || typeof until !== "string" || !isValidDateKey(until)) continue;
    log[id] = until;
  }
  return prunePauses(log, today);
}

export function savePauses(log: PauseLog): void {
  writeJson(PAUSES_KEY, log);
}

/** 今天还压着的 id（`until` 到今天为止都算）。 */
export function pausedOf(log: PauseLog, today: string): Set<string> {
  const ids = new Set<string>();
  for (const [id, until] of Object.entries(log)) if (until >= today) ids.add(id);
  return ids;
}

/** 压后到 `today + days - 1`（默认 7 天，含今天）。 */
export function addPause(log: PauseLog, id: string, today: string, days = PAUSE_DAYS): PauseLog {
  return { ...log, [id]: addDays(today, days - 1) };
}

/** 撤掉压后（撤销 / 提前恢复）。 */
export function removePause(log: PauseLog, id: string): PauseLog {
  const next = { ...log };
  delete next[id];
  return next;
}

/** 过期的压后：释放后还留 7 天，用来算「压后那几天不攒紧迫度」，之后扔掉。 */
function prunePauses(log: PauseLog, today: string): PauseLog {
  const floor = addDays(today, -PAUSE_DAYS);
  const out: PauseLog = {};
  for (const [id, until] of Object.entries(log)) if (until >= floor) out[id] = until;
  return out;
}

/** `id → 释放日`：压后期间不算「多久没练」（含刚释放的那几天）。 */
export function pauseUntilOf(log: PauseLog): Map<string, string> {
  return new Map(Object.entries(log));
}

export function loadSettings(): Settings {
  const raw = readJson(SETTINGS_KEY);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...DEFAULT_SETTINGS };
  const v = raw as Record<string, unknown>;

  const labels: LabelMode =
    v.labels === "solfege" || v.labels === "both" ? v.labels : "name";
  const solfegeSystem: SolfegeSystem = v.solfegeSystem === "fixed" ? "fixed" : "movable";
  const solfegeStyle: SolfegeStyle = v.solfegeStyle === "syllable" ? "syllable" : "number";
  const goal = Number(v.weeklyGoal);
  const weeklyGoal = Number.isFinite(goal) && goal > 0 ? Math.min(600, Math.round(goal)) : 0;
  const tuning = typeof v.tuning === "string" && v.tuning !== "" ? v.tuning : "standard";
  const steadyClearRaw = v.steadyClear;
  const steadyClear: "all" | 5 | 10 =
    steadyClearRaw === 5 || steadyClearRaw === 10 ? steadyClearRaw : "all";
  const steadyBpmRaw = Number(v.steadyBpm);
  const steadyBpm = Number.isFinite(steadyBpmRaw) && steadyBpmRaw >= 40 && steadyBpmRaw <= 200
    ? Math.round(steadyBpmRaw)
    : DEFAULT_SETTINGS.steadyBpm;
  const steadyBarsRaw = Number(v.steadyBars);
  const steadyBars = [2, 4, 6, 8].includes(steadyBarsRaw) ? steadyBarsRaw : DEFAULT_SETTINGS.steadyBars;
  const theme: ThemeMode =
    v.theme === "dark" || v.theme === "light" ? v.theme : "auto";
  const genMode: Settings["genMode"] =
    v.genMode === "melody" || v.genMode === "my" ? v.genMode : "skill";
  const genSkill =
    typeof v.genSkill === "string" &&
    ["quarter", "eighth", "slide", "hammer", "strum"].includes(v.genSkill)
      ? v.genSkill
      : "quarter";
  const genMelody = typeof v.genMelody === "string" ? v.genMelody.slice(0, 40) : "";
  const genTech: "slide" | "hammer" = v.genTech === "hammer" ? "hammer" : "slide";
  const genDensityRaw = Number(v.genDensity);
  const genDensity: 1 | 2 | 3 =
    genDensityRaw === 1 || genDensityRaw === 3 ? genDensityRaw : 2;
  const genBarsRaw = Number(v.genBars);
  const genBars = [4, 8].includes(genBarsRaw) ? genBarsRaw : 4;
  const genMelodyBarsRaw = Number(v.genMelodyBars);
  const genMelodyBars = [2, 4, 8].includes(genMelodyBarsRaw) ? genMelodyBarsRaw : 4;
  const songBalanceRaw = Number(v.songBalance);
  const songBalance = Number.isFinite(songBalanceRaw)
    ? Math.max(0, Math.min(100, Math.round(songBalanceRaw)))
    : DEFAULT_SETTINGS.songBalance;
  const judgeToleranceRaw = v.judgeTolerance;
  const judgeTolerance: "wide" | "normal" | "tight" =
    judgeToleranceRaw === "wide" || judgeToleranceRaw === "tight" ? judgeToleranceRaw : "normal";
  const songFilterRaw = v.songFilter;
  const songFilter: "all" | "both" | "melody" | "strum" | "none" =
    songFilterRaw === "both" || songFilterRaw === "melody" || songFilterRaw === "strum" || songFilterRaw === "none"
      ? songFilterRaw
      : "all";
  const songLastRaw = v.songLast;
  const songLast =
    typeof songLastRaw === "string" && /^[a-z0-9-]{1,40}$/.test(songLastRaw) ? songLastRaw : "";
  const songSortWhole = v.songSortWhole === true;
  const songJudgeOnly = v.songJudgeOnly === true;
  const gapSong = typeof v.gapSong === "string" && /^[a-z0-9-]{1,40}$/.test(v.gapSong) ? v.gapSong : "";
  const segMark: Settings["segMark"] =
    v.segMark === "best" || v.segMark === "fast" ? v.segMark : "both";

  return {
    strictSpelling: v.strictSpelling === true,
    labels,
    solfegeSystem,
    solfegeStyle,
    weeklyGoal,
    tuning,
    steadyBpm,
    steadyClear,
    steadyBars,
    theme,
    genMode,
    genSkill,
    genMelody,
    genTech,
    genDensity,
    genBars,
    genMelodyBars,
    songBalance,
    judgeTolerance,
    songFilter,
    songLast,
    songSortWhole,
    songJudgeOnly,
    gapSong,
    segMark,
  };
}

export function saveSettings(settings: Settings): void {
  writeJson(SETTINGS_KEY, {
    strictSpelling: settings.strictSpelling,
    labels: settings.labels,
    solfegeSystem: settings.solfegeSystem,
    solfegeStyle: settings.solfegeStyle,
    weeklyGoal: settings.weeklyGoal,
    tuning: settings.tuning,
    steadyBpm: settings.steadyBpm,
    steadyClear: settings.steadyClear,
    steadyBars: settings.steadyBars,
    theme: settings.theme,
    genMode: settings.genMode,
    genSkill: settings.genSkill,
    genMelody: settings.genMelody,
    genTech: settings.genTech,
    genDensity: settings.genDensity,
    genBars: settings.genBars,
    genMelodyBars: settings.genMelodyBars,
    songBalance: settings.songBalance,
    judgeTolerance: settings.judgeTolerance,
    songFilter: settings.songFilter,
    songLast: settings.songLast,
    songSortWhole: settings.songSortWhole,
    songJudgeOnly: settings.songJudgeOnly,
    gapSong: settings.gapSong,
    segMark: settings.segMark,
  });
}

/** 一种题型的累计对错。 */
export interface EarKindStats {
  correct: number;
  total: number;
}

export interface EarStats {
  /** 练过几轮。 */
  rounds: number;
  /** 一轮里最多对几道（每轮 8 道）。 */
  best: number;
  /** 最后一次练的日期。 */
  lastAt: string;
  /** 按天记的对错（v0.83.0 起），统计页用它画正确率曲线。 */
  days?: Record<string, EarKindStats>;
  byKind: Record<string, EarKindStats>;
}

const EMPTY_EAR: EarStats = { rounds: 0, best: 0, lastAt: "", byKind: {} };

export function loadEar(): EarStats {
  const raw = readJson(EAR_KEY);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...EMPTY_EAR, byKind: {} };
  const v = raw as Record<string, unknown>;

  const byKind: Record<string, EarKindStats> = {};
  const kinds = v.byKind && typeof v.byKind === "object" && !Array.isArray(v.byKind) ? (v.byKind as Record<string, unknown>) : {};
  for (const [kind, value] of Object.entries(kinds)) {
    if (kind === "" || !value || typeof value !== "object") continue;
    const entry = value as Record<string, unknown>;
    const correct = Math.max(0, Math.round(Number(entry.correct) || 0));
    const total = Math.max(0, Math.round(Number(entry.total) || 0));
    if (total === 0) continue;
    byKind[kind] = { correct: Math.min(correct, total), total };
  }

  // 按天记的那份：坏日期、坏数字直接跳过；只留最近 60 天
  const days: Record<string, EarKindStats> = {};
  const rawDays = v.days && typeof v.days === "object" && !Array.isArray(v.days) ? (v.days as Record<string, unknown>) : {};
  for (const [date, value] of Object.entries(rawDays)) {
    if (!isValidDateKey(date) || !value || typeof value !== "object") continue;
    const entry = value as Record<string, unknown>;
    const correct = Math.max(0, Math.round(Number(entry.correct) || 0));
    const total = Math.max(0, Math.round(Number(entry.total) || 0));
    if (total === 0) continue;
    days[date] = { correct: Math.min(correct, total), total };
  }
  const keptDays = Object.keys(days)
    .sort()
    .slice(-60)
    .reduce<Record<string, EarKindStats>>((acc, date) => {
      acc[date] = days[date];
      return acc;
    }, {});

  const rounds = Math.max(0, Math.round(Number(v.rounds) || 0));
  const best = Math.max(0, Math.round(Number(v.best) || 0));
  const lastAt = typeof v.lastAt === "string" && isValidDateKey(v.lastAt) ? v.lastAt : "";
  return { rounds, best, lastAt, days: keptDays, byKind };
}

export function saveEar(stats: EarStats): void {
  writeJson(EAR_KEY, stats);
}
