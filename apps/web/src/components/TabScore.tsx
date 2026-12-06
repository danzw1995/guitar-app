import { useMemo } from "react";
import { tabAriaLabel, tabToAlphaTex, type Tab } from "@guitar/core";
import { SCORES_VERSION } from "../lib/scores-version";
import { useScoreBeats, useScoreBeatsReady } from "../lib/score-beats";
import { useScoreImage } from "../hooks/useScoreImage";

interface Props {
  /** 谱面在 `public/scores/` 里的名字，由 `pnpm run gen:scores` 生成。 */
  id: string;
  tab: Tab;
  className?: string;
  /** 正在播第几拍（从 0 数）；播放时谱面上会有一条跟着走的竖条。 */
  beat?: number | null;
  /**
   * 让谱图撑满容器宽度（v0.130.0）。
   *
   * 现画的谱默认按位图 1:1 显示（`width: 位图宽 * 2`），一行小节的谱本来只有四五百像素，
   * 塞进跟练面板里那块宽框就显得比上面整条谱还小。`fluid` 时不写内联宽度，
   * 交给 CSS 拉满——单独放大一小节要用它。
   */
  fluid?: boolean;
  /**
   * 谱底下一排小短线（v0.170.0）：能叠技法的那几拍，`markedBeat` 对上的那条亮起来。
   *
   * 拍号从 0 数，与 `beat` 同一套；位置直接用 `beats.json` / 现画图的拍位，
   * 所以缩放、换行都对得上。
   */
  marks?: number[];
  /** 当前走到第几拍（0 起）：亮 `marks` 里的哪一条。`null` = 没在练。 */
  markedBeat?: number | null;
  /**
   * 当前这一拍的容差（v0.216.0）：跟练时在当前拍两侧画一条半透明的带子，
   * 让你看见「前后多少毫秒都算在拍上」。宽度按 `ms / 一拍多少毫秒` 换算，
   * 所以换速度会自动跟着变。
   */
  tolerance?: { bpm: number; ms: number };
}

/**
 * 一张六线谱。
 *
 * 谱面不是运行时画的：`apps/web/scripts/gen-scores.ts` 把所有练习预渲染成
 * 2 倍图放进 `public/scores/`，这里只负责挑图和写无障碍说明。
 * 这样做前端不用背 alphaTab 那 ~300KB，也不用在浏览器里排队渲染，
 * 卡片上就是一张普通的 `<img>`，能交给浏览器懒加载。
 *
 * 读屏的那句话从 `tabAriaLabel()` 取（core 里的纯函数）——图片本身没有语义。
 * `?v=` 是 `gen:scores` 写进去的内容指纹：谱面重新生成后文件名不变，
 * 不加这个参数浏览器会一直用旧的缓存图。
 *
 * `beat` 有值时叠一条半透明竖条（当前位置）。位置来自 `scores/beats.json`：
 * 图片是死的，哪一拍画在哪个像素只有生成时才量得准。
 *
 * **没有预渲染图的谱**（「我存的进行」「我的谱」里的条目、扒出来的谱，id 都是运行时
 * 生成的）在这里退回现画一张（v0.98.0）——以前会去拿一个不存在的 PNG，跟练面板上
 * 就是一块碎图。现画的图没有 `beats.json` 的拍位置，所以不画竖条。
 */
export default function TabScore({ id, tab, className, beat, fluid, marks, markedBeat, tolerance }: Props) {
  const label = useMemo(() => tabAriaLabel(tab), [tab]);
  const beats = useScoreBeats();
  const beatsReady = useScoreBeatsReady();
  const info = beats[id];
  // 只有「拍位表已经拉到、里面又没有这张谱」才现画——否则 103 张卡会在表到之前
  // 全部挤进渲染队列（v0.98.0 的教训）。
  const tex = useMemo(
    () => (beatsReady && !info ? tabToAlphaTex(tab) : null),
    [beatsReady, info, tab],
  );
  // 单独放大一小节（fluid，v0.130.0）：先按宽一点的画布画，再交给 CSS 拉满——
  // 一小节的谱按原尺寸只有一两百像素，直接放大只会糊。
  const generated = useScoreImage(tex, fluid ? 560 : undefined);
  /**
   * 当前拍竖条用哪份坐标（v0.132.0）。
   *
   * 静态图从 `beats.json` 拿；现画的图（单独放大那一小节就是）自己在 `ScoreImage.beats`
   * 里带着一套，坐标与 `width/height` 同一套单位——所以试听时也能看到竖条跟着走。
   */
  const bandInfo = info
    ? { beats: info.beats, width: info.width, height: info.height }
    : generated.image
      ? { beats: generated.image.beats ?? [], width: generated.image.width, height: generated.image.height }
      : null;
  const band = beat !== null && beat !== undefined ? bandInfo?.beats[beat] : undefined;
  const width = bandInfo?.width ?? 0;
  const height = bandInfo?.height ?? 0;
  // 长谱会折成两三行：高亮条只覆盖「这一拍所在的那一行」，否则每一行的同一列都会被照亮。
  const bandTop = band && height > 0 && band.y !== undefined ? (band.y / height) * 100 : null;
  const bandHeight = band && height > 0 && band.h !== undefined ? (band.h / height) * 100 : null;

  return (
    <span className={className ? `tab-score-wrap ${className}` : "tab-score-wrap"}>
      {info || !beatsReady ? (
        <img
          className={fluid ? "tab-score fluid" : "tab-score"}
          src={`${import.meta.env.BASE_URL}scores/${id}.png?v=${SCORES_VERSION}`}
          alt={label}
          loading="lazy"
          decoding="async"
        />
      ) : generated.image ? (
        <img
          className={fluid ? "tab-score fluid" : "tab-score"}
          src={generated.image.dataUrl}
          alt={label}
          style={
            fluid
              ? { width: "100%", height: "auto" }
              : { width: `${generated.image.width * 2}px`, maxWidth: "100%", height: "auto" }
          }
          decoding="async"
        />
      ) : (
        <span className="tab-score-placeholder">{label}</span>
      )}
      {band && width > 0 && (
        <span
          className="tab-score-beat"
          style={{
            left: `${(band.x / width) * 100}%`,
            width: `${(band.w / width) * 100}%`,
            ...(bandTop !== null && bandHeight !== null
              ? { top: `${bandTop}%`, height: `${bandHeight}%` }
              : null),
          }}
          aria-hidden="true"
        />
      )}
      {band && width > 0 && tolerance !== undefined && tolerance.bpm > 0 && (
        // 容差带（v0.216.0）：一拍多少毫秒 = 60000 / bpm，容差化成「这一拍宽度的几分之几」
        <span
          className="tab-score-tol"
          data-tab-tol={Math.round(tolerance.ms)}
          style={{
            left: `${((band.x + band.w / 2) / width) * 100 - ((tolerance.ms / 1000) * (tolerance.bpm / 60) * (band.w / width)) * 100}%`,
            width: `${2 * ((tolerance.ms / 1000) * (tolerance.bpm / 60) * (band.w / width)) * 100}%`,
            ...(bandTop !== null && bandHeight !== null
              ? { top: `${bandTop}%`, height: `${bandHeight}%` }
              : null),
          }}
          aria-hidden="true"
        />
      )}
      {marks && marks.length > 0 && bandInfo && width > 0 && (
        <span className="tab-score-marks" aria-hidden="true">
          {marks.map((mark, index) => {
            const spot = bandInfo.beats[mark];
            if (!spot) return null;
            const on = markedBeat !== null && markedBeat !== undefined && Math.floor(markedBeat) === mark;
            // 长谱折成两三行时，每一拍的落点要画在「它自己那一行」的底下，
            // 不然十几条线全堆到最后一行下面（v0.170.0 第一次就是这样）。
            const topPct =
              height > 0 && spot.y !== undefined && spot.h !== undefined
                ? ((spot.y + spot.h) / height) * 100
                : null;
            return (
              <span
                key={`${mark}-${index}`}
                className={on ? "tab-score-mark on" : "tab-score-mark"}
                style={{
                  left: `${((spot.x + spot.w / 2) / width) * 100}%`,
                  width: `${Math.max(3, (spot.w / width) * 55)}%`,
                  ...(topPct !== null ? { top: `${topPct}%` } : null),
                }}
              />
            );
          })}
        </span>
      )}
      {marks && marks.length > 0 && bandInfo && width > 0
        ? (() => {
            // 长谱折成两行时，标一下每一行对应第几拍到第几拍（v0.171.0）
            const rows = new Map<number, { first: number; last: number }>();
            for (const mark of marks) {
              const spot = bandInfo.beats[mark];
              if (!spot || spot.y === undefined) continue;
              const key = Math.round(spot.y);
              const row = rows.get(key);
              if (row) row.last = mark;
              else rows.set(key, { first: mark, last: mark });
            }
            if (rows.size < 2) return null;
            const labels = [...rows.entries()]
              .sort((a, b) => a[0] - b[0])
              .map(([, row], index) => `第 ${index + 1} 行 ${row.first + 1}–${row.last + 1} 拍`);
            return <span className="tab-score-rows">{labels.join(" · ")}</span>;
          })()
        : null}
    </span>
  );
}
