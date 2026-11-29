/**
 * 「最常练的小段」里划掉一段（v0.194.0）。
 *
 * 段历史只留最近 8 段，练得少的那几段会被自然淘汰——但一段练过一次就不想再看见时，
 * 等淘汰太慢。这里给统计页一个出口：划掉之后不再进列表、也不再当「常练」那段显示。
 *
 * 撤销要能整条还原（包括 `seg` 是否被一起清掉），所以直接存/取整条记录。
 */

import { loadRhythm, saveRhythm, type RhythmRecord } from "./storage";

export interface DroppedSegment {
  /** 记录键（整首连弹那条是 `${song.id}-run`）。 */
  songId: string;
  /** 曲目名字，给撤销提示条用。 */
  title: string;
  from: number;
  to: number;
  /** 划掉之前那条记录，撤销时原样放回去。 */
  record: RhythmRecord;
}

/**
 * 从一首曲目的段历史里划掉某一小节区间。
 *
 * 如果它就是记录上的 `seg`（卡片默认显示的那段），一起清掉——否则卡上还会写着
 * 「上次只练第 2–3 小节」，用户会以为没划掉。
 */
export function dropSegment(
  songId: string,
  title: string,
  from: number,
  to: number,
): DroppedSegment | null {
  const records = loadRhythm();
  const record = records[songId];
  if (!record) return null;
  const segHistory = record.segHistory ?? [];
  const exists = segHistory.some((item) => item.from === from && item.to === to);
  const isCurrent = record.seg !== undefined && record.seg.from === from && record.seg.to === to;
  if (!exists && !isCurrent) return null;

  const next: RhythmRecord = { ...record, segHistory: segHistory.filter((item) => item.from !== from || item.to !== to) };
  if (isCurrent) delete next.seg;
  saveRhythm({ ...records, [songId]: next });
  return { songId, title, from, to, record };
}

/** 撤销：把划掉之前那条记录原样写回去。 */
export function restoreSegment(dropped: DroppedSegment): void {
  const records = loadRhythm();
  saveRhythm({ ...records, [dropped.songId]: dropped.record });
}
