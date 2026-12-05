import { isValidDateKey } from "@guitar/core";

/**
 * 「补一首」记录（v0.203.0）：这周没练的那天点进去补一首整首连弹，记一笔，
 * 统计页就能说「这周补了几首」。只留最近 60 条——看的是这周，不是年终总结。
 *
 * v0.204.0：多记一个「那次到底走完没有」。没走完的还能接着补，不然后面几天
 * 看见的还是同一句「这周补了 N 首」，不知道补了半截。
 */
const KEY = "guitar.makeups.v1";
const MAX = 60;

export interface Makeup {
  date: string;
  songId: string;
  /** 那次有没有从开头走到结尾（v0.204.0）；老数据没有这一项，按「不知道」算，不催 */
  done?: boolean;
}

function parse(value: unknown): Makeup[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const items: Makeup[] = [];
  for (const raw of value) {
    if (typeof raw !== "object" || raw === null) continue;
    const date = (raw as { date?: unknown }).date;
    const songId = (raw as { songId?: unknown }).songId;
    const done = (raw as { done?: unknown }).done;
    if (typeof date !== "string" || !isValidDateKey(date)) continue;
    if (typeof songId !== "string" || songId.trim() === "") continue;
    const key = `${date}\u0000${songId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({ date, songId, ...(done === true ? { done: true } : {}) });
  }
  return items.sort((a, b) => a.date.localeCompare(b.date)).slice(-MAX);
}

function read(): unknown {
  try {
    const raw = localStorage.getItem(KEY);
    return raw === null ? [] : JSON.parse(raw);
  } catch {
    return [];
  }
}

function persist(items: Makeup[]): Makeup[] {
  const next = items.sort((a, b) => a.date.localeCompare(b.date)).slice(-MAX);
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // 存不下就当没记：补一首本身不受影响
  }
  return next;
}

export function loadMakeups(): Makeup[] {
  return parse(read());
}

export function addMakeup(songId: string, date: string): Makeup[] {
  if (!isValidDateKey(date)) return loadMakeups();
  const items = loadMakeups().filter((item) => item.date !== date || item.songId !== songId);
  items.push({ date, songId });
  return persist(items);
}

/** 那次走完了：把同一天同一首标上 done（v0.204.0）。 */
export function markMakeupDone(songId: string, date: string): Makeup[] {
  return setMakeupDone(songId, date, true);
}

/**
 * 打勾/撤回（v0.210.0）：打错了勾要能退回去，不然这条账就永远是「走完了」。
 * 只改 done，不动日期与曲目；那天那首不在账上时原样返回。
 */
export function setMakeupDone(songId: string, date: string, done: boolean): Makeup[] {
  const items = loadMakeups();
  const index = items.findIndex((item) => item.date === date && item.songId === songId);
  if (index < 0) return items;
  const next: Makeup = { ...items[index] };
  if (done) next.done = true;
  else delete next.done;
  items[index] = next;
  return persist(items);
}

/** 从 from 到 to（含两头）之间补了几首。 */
export function makeupsBetween(items: Makeup[], from: string, to: string): Makeup[] {
  return items.filter((item) => item.date >= from && item.date <= to);
}
