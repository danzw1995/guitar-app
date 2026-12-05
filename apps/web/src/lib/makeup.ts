import { isValidDateKey } from "@guitar/core";

/**
 * 「补一首」记录（v0.203.0）：这周没练的那天点进去补一首整首连弹，记一笔，
 * 统计页就能说「这周补了几首」。只留最近 60 条——看的是这周，不是年终总结。
 */
const KEY = "guitar.makeups.v1";
const MAX = 60;

export interface Makeup {
  date: string;
  songId: string;
}

function parse(value: unknown): Makeup[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const items: Makeup[] = [];
  for (const raw of value) {
    if (typeof raw !== "object" || raw === null) continue;
    const date = (raw as { date?: unknown }).date;
    const songId = (raw as { songId?: unknown }).songId;
    if (typeof date !== "string" || !isValidDateKey(date)) continue;
    if (typeof songId !== "string" || songId.trim() === "") continue;
    const key = `${date}\u0000${songId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({ date, songId });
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

export function loadMakeups(): Makeup[] {
  return parse(read());
}

export function addMakeup(songId: string, date: string): Makeup[] {
  if (!isValidDateKey(date)) return loadMakeups();
  const items = loadMakeups().filter((item) => item.date !== date || item.songId !== songId);
  items.push({ date, songId });
  const next = items.sort((a, b) => a.date.localeCompare(b.date)).slice(-MAX);
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // 存不下就当没记：补一首本身不受影响
  }
  return next;
}

/** 从 from 到 to（含两头）之间补了几首。 */
export function makeupsBetween(items: Makeup[], from: string, to: string): number {
  return items.filter((item) => item.date >= from && item.date <= to).length;
}
