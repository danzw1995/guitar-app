/**
 * 「最常练的小段」里划掉一段（v0.194.0）。
 *
 * 段历史只留最近 8 段，练得少的那几段会被自然淘汰——但一段练过一次就不想再看见时，
 * 等淘汰太慢。这里给统计页一个出口：划掉之后不再进列表、也不再当「常练」那段显示。
 *
 * v0.195.0 起划掉会记进 `muteSegs`：只从历史里删的话，下次再圈着练一遍它就又冒出来；
 * 记一笔「不想再看见」，曲目页卡片和统计页都按它过滤。真去练这一段时（`rememberSegment`）
 * 会解除——练了就是还想练。
 *
 * 撤销要能整条还原（包括 `seg` 与 `muteSegs`），所以直接存/取整条记录。
 */

import { loadRhythm, saveRhythm, type RhythmRecord, type SegPoint } from "./storage";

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

/** 这一段是不是被划掉过（v0.195.0）。 */
export function isMutedSeg(record: RhythmRecord | undefined, from: number, to: number): boolean {
  return (record?.muteSegs ?? []).some((item) => item.from === from && item.to === to);
}

/** 去掉划掉的段之后的段历史（v0.195.0）：卡片挑「常练」那段时用。 */
export function visibleSegHistory(record: RhythmRecord | undefined): SegPoint[] {
  return (record?.segHistory ?? []).filter((item) => !isMutedSeg(record, item.from, item.to));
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

  const entry = segHistory.find((item) => item.from === from && item.to === to);
  const muteSegs = [...(record.muteSegs ?? [])];
  const muted = {
    from,
    to,
    ...(entry?.at !== undefined ? { at: entry.at } : {}),
    ...(entry?.times !== undefined ? { times: entry.times } : {}),
    ...(isCurrent ? { wasSeg: true } : {}),
  };
  const kept = muteSegs.filter((item) => item.from !== from || item.to !== to);
  kept.push(muted);

  const next: RhythmRecord = {
    ...record,
    segHistory: segHistory.filter((item) => item.from !== from || item.to !== to),
    muteSegs: kept.slice(-8),
  };
  if (isCurrent) delete next.seg;
  saveRhythm({ ...records, [songId]: next });
  return { songId, title, from, to, record };
}

/**
 * 恢复划掉的一段（v0.196.0）：把划掉时记下的日期 / 次数放回段历史，
 * 如果它当时是「上次只练」那段，也一起还回去；没有快照的老数据按今天、1 次算。
 */
export function unmuteSegment(
  songId: string,
  from: number,
  to: number,
  today: string,
): RhythmRecord | null {
  const records = loadRhythm();
  const record = records[songId];
  if (!record) return null;
  const muteSegs = record.muteSegs ?? [];
  const muted = muteSegs.find((item) => item.from === from && item.to === to);
  if (muted === undefined) return null;

  const rest = muteSegs.filter((item) => item.from !== from || item.to !== to);
  const history = [...(record.segHistory ?? [])].filter(
    (item) => item.from !== from || item.to !== to,
  );
  history.push({ from, to, at: muted.at ?? today, times: muted.times ?? 1 });

  const next: RhythmRecord = {
    ...record,
    segHistory: history.slice(-8),
    ...(muted.wasSeg === true ? { seg: { from, to } } : {}),
  };
  if (rest.length > 0) next.muteSegs = rest;
  else delete next.muteSegs;
  saveRhythm({ ...records, [songId]: next });
  return next;
}

/** 撤销：把划掉之前那条记录原样写回去。 */
export function restoreSegment(dropped: DroppedSegment): void {
  const records = loadRhythm();
  saveRhythm({ ...records, [dropped.songId]: dropped.record });
}

/** 恢复 / 撤销恢复都要能整条换回去（v0.198.0）：先取一份快照，再按它写回。 */
export function snapshotRecord(songId: string): RhythmRecord | undefined {
  return loadRhythm()[songId];
}

/** 把一条记录原样写回（v0.198.0）：撤销「恢复」用，传 undefined 表示这条本来没有。 */
export function writeRecord(songId: string, record: RhythmRecord | undefined): void {
  const records = loadRhythm();
  if (record === undefined) {
    const next = { ...records };
    delete next[songId];
    saveRhythm(next);
    return;
  }
  saveRhythm({ ...records, [songId]: record });
}
