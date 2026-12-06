/**
 * 逐拍的手动微调（v0.214.0）：波形上那两根线能拖，拖出来的结果存在这里。
 *
 * 拖「该落」那根线是改**目标位置**——有时候录音里这一拍本来就比节拍器晚一点
 * （比如你自己弹的时候稍微等了一下），按死板的拍点去算就一直判你拖。
 * 拖波形那条带子的边是改**容差**——宽一点，前后 40 毫秒内都算「在拍上」。
 *
 * 键是「哪天 + 哪个速度 + 第几拍」，所以同一天同速度再循环会被记住；
 * 只留最近 120 条，滑到别处去也算得清。
 */
const KEY = "guitar.beatTuning.v1";
const MAX = 120;
const SHIFT_LIMIT = 300;
const TOL_MIN = 10;
const TOL_MAX = 300;

export interface BeatTuning {
  /** 目标位置相对拍点的偏移（毫秒）：正数 = 这一拍本来就晚一点 */
  shiftMs: number;
  /** 容差（毫秒）：前后多少以内算在拍上 */
  tolMs: number;
}

export const DEFAULT_TUNING: BeatTuning = { shiftMs: 0, tolMs: 25 };

export type TuningLog = Record<string, BeatTuning>;

export function beatTuneKey(date: string, bpm: number, beatIndex: number): string {
  return `${date}\u0000${Math.round(bpm)}\u0000${beatIndex}`;
}

function clean(value: unknown): BeatTuning | null {
  if (typeof value !== "object" || value === null) return null;
  const shift = Number((value as { shiftMs?: unknown }).shiftMs);
  const tol = Number((value as { tolMs?: unknown }).tolMs);
  if (!Number.isFinite(shift) || !Number.isFinite(tol)) return null;
  return {
    shiftMs: Math.max(-SHIFT_LIMIT, Math.min(SHIFT_LIMIT, Math.round(shift))),
    tolMs: Math.max(TOL_MIN, Math.min(TOL_MAX, Math.round(tol))),
  };
}

export function loadTuning(): TuningLog {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw === null) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return {};
    const log: TuningLog = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      const cleanValue = clean(value);
      if (cleanValue !== null) log[key] = cleanValue;
    }
    return log;
  } catch {
    return {};
  }
}

export function tuningOf(date: string, bpm: number, beatIndex: number): BeatTuning {
  return loadTuning()[beatTuneKey(date, bpm, beatIndex)] ?? DEFAULT_TUNING;
}

export function saveTuning(date: string, bpm: number, beatIndex: number, tuning: BeatTuning): BeatTuning {
  const key = beatTuneKey(date, bpm, beatIndex);
  const log = loadTuning();
  log[key] = clean(tuning) ?? DEFAULT_TUNING;
  const keys = Object.keys(log);
  if (keys.length > MAX) {
    for (const stale of keys.slice(0, keys.length - MAX)) delete log[stale];
  }
  try {
    localStorage.setItem(KEY, JSON.stringify(log));
  } catch {
    // 存不下也不影响这次听
  }
  return log[key];
}

/** 这一拍按调过的目标去算：正数 = 比目标晚（拖），负数 = 早（抢）。 */
export function tunedOffset(offsetMs: number, tuning: BeatTuning): number {
  return offsetMs - tuning.shiftMs;
}

/**
 * 这一套的全部拍子都挪同样的距离（v0.215.0）。
 *
 * 有时候不是某一拍偏，而是整段录音比节拍器早/晚一点（录音起点、或者你习惯性地
 * 等半拍）。一拍一拍拖太累，拖好一拍之后按一下「这套都挪 N 毫秒」就整套对齐；
 * 每拍各自的容差保留。
 */
export function saveTuningAll(date: string, bpm: number, beatCount: number, shiftMs: number): number {
  const log = loadTuning();
  const shift = Math.max(-SHIFT_LIMIT, Math.min(SHIFT_LIMIT, Math.round(shiftMs)));
  for (let beat = 0; beat < beatCount; beat += 1) {
    const key = beatTuneKey(date, bpm, beat);
    log[key] = { ...(log[key] ?? DEFAULT_TUNING), shiftMs: shift };
  }
  const keys = Object.keys(log);
  if (keys.length > MAX) {
    for (const stale of keys.slice(0, keys.length - MAX)) delete log[stale];
  }
  try {
    localStorage.setItem(KEY, JSON.stringify(log));
  } catch {
    // 存不下也不影响这次听
  }
  return beatCount;
}

/** 这一天调过哪几拍（v0.215.0）：统计页「这周」的明细里标一句「调过 2 拍」。 */
export function tunedBeatsOf(date: string): number[] {
  const beats: number[] = [];
  for (const key of Object.keys(loadTuning())) {
    const [day, , beat] = key.split("\u0000");
    if (day !== date) continue;
    const index = Number(beat);
    if (Number.isInteger(index) && index >= 0) beats.push(index);
  }
  return [...new Set(beats)].sort((a, b) => a - b);
}

/**
 * 这一天的每一条微调（v0.216.0）：点「调过 2 拍」时列出来看——改的是哪几拍、
 * 目标挪了多少、容差放到多宽。同一拍只取一条（后写的覆盖前面的）。
 */
export interface TuningEntry extends BeatTuning {
  beat: number;
}

export function tuningEntriesOf(date: string): TuningEntry[] {
  const log = loadTuning();
  const byBeat = new Map<number, TuningEntry>();
  for (const [key, value] of Object.entries(log)) {
    const [day, , beat] = key.split("\u0000");
    if (day !== date) continue;
    const index = Number(beat);
    if (!Number.isInteger(index) || index < 0) continue;
    byBeat.set(index, { beat: index, ...value });
  }
  return [...byBeat.values()].sort((a, b) => a.beat - b.beat);
}

/** 手输的毫秒（v0.216.0）：空、不是数、超范围都当没输。 */
export function parseShiftInput(text: string): number | null {
  if (text.trim() === "") return null;
  const value = Number(text);
  if (!Number.isFinite(value)) return null;
  const rounded = Math.round(value);
  if (rounded < -SHIFT_LIMIT || rounded > SHIFT_LIMIT) return null;
  return rounded;
}
