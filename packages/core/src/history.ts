/**
 * 跟练的进步曲线：一天一个点，记那天最快练到多少 BPM。
 *
 * 数据存在跟练记录里（`guitar.rhythm.v1` 的 `history`），这里只放两个纯函数：
 * 往曲线上加点、把点换算成一条折线——都在 core 里，方便单测。
 */

/** 曲线上的一个点：那天最快练到多少。 */
export interface BpmPoint {
  /** `YYYY-MM-DD`。 */
  date: string;
  bpm: number;
  /** 那天自动判稳出来的标准差（毫秒，越小越稳）——没判过就没有这一项（v0.177.0）。 */
  stdevMs?: number;
}

/**
 * 把一次自动判稳的结果记到曲线上（v0.177.0）。
 *
 * 同一天、同一个 BPM 的点就地补上 `stdevMs`（那次练的稳度）；
 * 找不到对应的点就新加一个（可能同一天有两个 BPM：先 60 后 72）。
 * 纯函数，返回新数组。
 */
export function noteJudge(
  points: BpmPoint[] | undefined,
  date: string,
  bpm: number,
  stdevMs: number,
  cap = 60,
): BpmPoint[] {
  const list = [...(points ?? [])];
  const value = Math.round(bpm);
  const stdev = Math.round(stdevMs * 10) / 10;
  if (!date || !Number.isFinite(value) || value <= 0) return list;
  if (!Number.isFinite(stdev) || stdev <= 0 || stdev > 500) return list;

  const at = list.findIndex((point) => point.date === date && point.bpm === value);
  if (at >= 0) list[at] = { ...list[at], stdevMs: stdev };
  else list.push({ date, bpm: value, stdevMs: stdev });

  list.sort((a, b) => a.date.localeCompare(b.date));
  return list.length > cap ? list.slice(list.length - cap) : list;
}

/**
 * 往曲线上加一个点：同一天只留最快的，最多留 `cap` 个（丢了最早的）。
 * 纯函数，返回新数组。
 */
export function pushBpmPoint(
  points: BpmPoint[] | undefined,
  date: string,
  bpm: number,
  cap = 60,
): BpmPoint[] {
  const list = [...(points ?? [])];
  const value = Math.round(bpm);
  if (!date || !Number.isFinite(value) || value <= 0) return list;

  const at = list.findIndex((point) => point.date === date);
  if (at >= 0) list[at] = { date, bpm: Math.max(list[at].bpm, value) };
  else list.push({ date, bpm: value });

  list.sort((a, b) => a.date.localeCompare(b.date));
  return list.length > cap ? list.slice(list.length - cap) : list;
}

/** 圈着练的那一段，最近一次的速度和跟上一回的差（v0.194.0）。 */
export interface SegmentPace {
  /** 最近一次练到多少 BPM。 */
  bpm: number;
  /** 最近一次是哪天（`YYYY-MM-DD`）。 */
  date: string;
  /** 比上一次快多少（负数是慢了）；只练过一次时是 `null`——没有可比的。 */
  delta: number | null;
}

/** 圈着练的那一段，逐次的速度（v0.195.0）：横轴是练过的日子。 */
export interface SegmentRun {
  date: string;
  bpm: number;
}

/**
 * 某个小节区间（`fromBar`/`toBar`）逐次的速度（v0.195.0）。
 *
 * 和 `segmentPaceOf` 用同一套筛选：只认带区间的那几次判稳记录。同一天练了几次
 * 只留最后一条——折线的横轴是「练过的日子」，同一天堆两个点看不出变化。
 */
export function segmentSeriesOf<
  Point extends { date: string; bpm: number; fromBar?: number; toBar?: number },
>(points: Point[] | undefined, from: number, to: number): SegmentRun[] {
  const list = (points ?? []).filter(
    (point) =>
      point.fromBar === from &&
      point.toBar === to &&
      typeof point.date === "string" &&
      point.date.length > 0 &&
      Number.isFinite(point.bpm) &&
      point.bpm > 0,
  );
  list.sort((a, b) => a.date.localeCompare(b.date));
  const byDate = new Map<string, number>();
  // 后写的覆盖先写的：同一天练了两次，看最后一次
  for (const point of list) byDate.set(point.date, point.bpm);
  return [...byDate.entries()].map(([date, bpm]) => ({ date, bpm: Math.round(bpm) }));
}

/**
 * 某个小节区间（`fromBar`/`toBar`）的速度对比（v0.194.0）。
 *
 * 只认带区间的那几次判稳记录：整首从头走一遍不记区间，跟「只练第 2–3 小节」
 * 不是一回事。同一天练了两次就取最后一条（v0.195.0 起和 `segmentSeriesOf` 同一套口径）。
 */
export function segmentPaceOf<
  Point extends { date: string; bpm: number; fromBar?: number; toBar?: number },
>(points: Point[] | undefined, from: number, to: number): SegmentPace | null {
  const series = segmentSeriesOf(points, from, to);
  if (series.length === 0) return null;

  const last = series[series.length - 1];
  const before = series.length > 1 ? series[series.length - 2] : null;
  return {
    bpm: last.bpm,
    date: last.date,
    delta: before === null ? null : Math.round(last.bpm - before.bpm),
  };
}

/** 某个条目在几天里练了多少分钟（v0.195.0）。 */
export interface DayMinutes {
  minutes: number;
  days: number;
}

/**
 * 「这段时间里一共练了多久」（v0.195.0）。
 *
 * `days` 是记录上的 `{ date, minutes }` 列表（每次练完把这一次的分钟数记在那天），
 * 只算闭区间内的日子；同一天有两条也照加，但只算一天。
 */
export function minutesInDays<Point extends { date: string; minutes: number }>(
  points: Point[] | undefined,
  from: string,
  to: string,
): DayMinutes {
  let minutes = 0;
  const days = new Set<string>();
  for (const point of points ?? []) {
    const date = typeof point.date === "string" ? point.date : "";
    if (date < from || date > to) continue;
    const value = Number(point.minutes);
    if (!Number.isFinite(value) || value <= 0) continue;
    minutes += value;
    days.add(date);
  }
  return { minutes: Math.round(minutes), days: days.size };
}


export interface Spark {
  /** 折线的 SVG `d`。 */
  d: string;
  /** 每个点的坐标（用来画最后一个点的小圆）。 */
  dots: { x: number; y: number }[];
  min: number;
  max: number;
}

/**
 * 把一串数值换算成一条折线（宽度/高度是逻辑像素）。
 * 只有一个点时画在正中间；数值全相同时贴底（免得除零）。
 */
export function sparklineOf(values: number[], width: number, height: number, pad = 3): Spark {
  const clean = values.filter((value) => Number.isFinite(value));
  if (clean.length === 0) return { d: "", dots: [], min: 0, max: 0 };

  const min = Math.min(...clean);
  const max = Math.max(...clean);
  const span = max - min || 1;
  const innerW = Math.max(1, width - pad * 2);
  const innerH = Math.max(1, height - pad * 2);
  const step = clean.length > 1 ? innerW / (clean.length - 1) : 0;

  const dots = clean.map((value, index) => ({
    x: round(pad + (clean.length === 1 ? innerW / 2 : index * step)),
    y: round(height - pad - ((value - min) / span) * innerH),
  }));
  const d = dots.map((dot, index) => `${index === 0 ? "M" : "L"}${dot.x} ${dot.y}`).join(" ");
  return { d, dots, min, max };
}

function round(value: number): number {
  return Math.round(value * 10) / 10;
}

/** 掉了多少 BPM 才算「退步」——一天的抖动不算。 */
export const REGRESS_BPM = 5;

/** 退步过的条目在挑选时多算几天紧迫度（大约等于「放了一周」）。 */
export const REGRESS_BOOST_DAYS = 7;

/**
 * 哪些条目「退步了」：跟练曲线上最后一个点比历史最高还低 `REGRESS_BPM` 以上。
 *
 * 用来给间隔复习加权重：练到过 96、最近只有 88 的，应该比「一直 88」的先回来。
 * 只有一天记录的不算（没有比较的基准）。
 */
export function regressedIds(
  records: Record<string, { history?: BpmPoint[] } | undefined>,
): Set<string> {
  const out = new Set<string>();
  for (const [id, record] of Object.entries(records)) {
    const points = record?.history;
    if (!points || points.length < 2) continue;
    const last = points[points.length - 1].bpm;
    const peak = Math.max(...points.map((point) => point.bpm));
    if (peak - last >= REGRESS_BPM) out.add(id);
  }
  return out;
}
