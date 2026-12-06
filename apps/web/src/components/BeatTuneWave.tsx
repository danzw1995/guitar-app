import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { decodeWave, waveShapePath } from "../lib/wave";
import { saveTuning, tuningOf, type BeatTuning } from "../lib/beat-tuning";

/**
 * 一拍的小波形 + 两根能拖的线（v0.215.0）。
 *
 * 统计页那一套（目标线、容差带、实际落点）在跟练面板里也要能用：练完一段，
 * 回执上直接看见这一拍快慢，顺手挪一下落点，不必再回统计页翻录音。
 * 组件自己解码、拖拽、存 `guitar.beatTuning.v1`；外面只给「哪一天 / 多快 / 第几拍」。
 */
const WIDTH = 220;
const HEIGHT = 34;
const LEAD = 0.25;

interface Props {
  date: string;
  bpm: number;
  beatIndex: number;
  beatCount: number;
  offsets: number[];
  audio: string;
  onBeatChange?: (beat: number) => void;
}

interface Drawn {
  key: string;
  path: string;
  scale: number;
  gridBase: number;
}

export default function BeatTuneWave({ date, bpm, beatIndex, beatCount, offsets, audio, onBeatChange }: Props) {
  const [drawn, setDrawn] = useState<Drawn | null>(null);
  const [tuning, setTuning] = useState<BeatTuning>(() => tuningOf(date, bpm, beatIndex));
  const svgRef = useRef<SVGSVGElement | null>(null);
  const tuningRef = useRef(tuning);
  tuningRef.current = tuning;
  const key = `${date}\u0000${Math.round(bpm)}\u0000${beatIndex}`;

  useEffect(() => {
    let active = true;
    setDrawn(null);
    void (async () => {
      const decoded = await decodeWave(audio, 900);
      if (!active || decoded === null) return;
      const beatSec = 60 / Math.max(30, bpm);
      const span = Math.min(3, beatSec + LEAD * 2);
      const startSec = Math.max(0, beatIndex * beatSec - LEAD);
      const perColumn = decoded.seconds / decoded.peaks.length;
      const from = Math.max(0, Math.floor(startSec / perColumn));
      const to = Math.min(decoded.peaks.length, Math.ceil((startSec + span) / perColumn));
      const slice = decoded.peaks.slice(from, to);
      if (slice.length < 4) return;
      const sampled: number[] = [];
      const step = slice.length / 110;
      for (let index = 0; index < 110; index += 1) {
        let peak = 0;
        const start = Math.floor(index * step);
        const end = Math.min(slice.length, Math.ceil((index + 1) * step));
        for (let cursor = start; cursor < end; cursor += 1) peak = Math.max(peak, slice[cursor] ?? 0);
        sampled.push(peak);
      }
      const scale = WIDTH / span;
      if (!active) return;
      setDrawn({ key, path: waveShapePath(sampled), scale, gridBase: (beatIndex * beatSec - startSec) * scale });
    })();
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, audio, bpm, beatIndex]);

  useEffect(() => {
    setTuning(tuningOf(date, bpm, beatIndex));
  }, [date, bpm, beatIndex]);

  const offsetMs = offsets[beatIndex] ?? 0;
  const scale = drawn?.scale ?? 0;
  const gridBase = drawn?.gridBase ?? 0;
  const clamp = (value: number): number => Math.min(WIDTH - 2, Math.max(2, value));
  const gridX = clamp(gridBase + (tuning.shiftMs / 1000) * scale);
  const hitX = clamp(gridX + (offsetMs / 1000) * scale);
  const band = (tuning.tolMs / 1000) * scale;

  function startTune(event: ReactPointerEvent<SVGElement>, kind: "target" | "tol"): void {
    const svg = svgRef.current;
    if (!svg) return;
    event.preventDefault();
    const rect = svg.getBoundingClientRect();
    const move = (pointer: PointerEvent): void => {
      const x = ((pointer.clientX - rect.left) / rect.width) * WIDTH;
      setTuning((current) => {
        if (kind === "target") {
          const next = Math.min(300, Math.max(-300, Math.round(((x - gridBase) / Math.max(1, scale)) * 1000)));
          return { ...current, shiftMs: next };
        }
        const currentGrid = gridBase + (current.shiftMs / 1000) * scale;
        const next = Math.min(300, Math.max(10, Math.round((Math.abs(x - currentGrid) / Math.max(1, scale)) * 1000)));
        return { ...current, tolMs: next };
      });
    };
    const stop = (): void => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      saveTuning(date, bpm, beatIndex, tuningRef.current);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
  }

  const early = offsetMs < 0;
  const label = useMemo(() => {
    if (drawn === null) return "这段录音还画不出波形";
    if (tuning.shiftMs === 0) return `「该落」在拍点上，容差 ±${tuning.tolMs} 毫秒`;
    return `「该落」${tuning.shiftMs > 0 ? "往后挪了" : "往前挪了"} ${Math.abs(tuning.shiftMs)} 毫秒，容差 ±${tuning.tolMs} 毫秒`;
  }, [drawn, tuning]);

  return (
    <div className="beat-tune" data-beat-tune={date}>
      <div className="beat-tune-head">
        <span className="beat-tune-title">第 {beatIndex + 1} 拍</span>
        {beatCount > 1 && (
          <span className="beat-tune-nav">
            <button type="button" className="chip" disabled={beatIndex === 0} onClick={() => onBeatChange?.(beatIndex - 1)}>
              上一拍
            </button>
            <button type="button" className="chip" disabled={beatIndex >= beatCount - 1} onClick={() => onBeatChange?.(beatIndex + 1)}>
              下一拍
            </button>
          </span>
        )}
        <span className={`beat-tune-ms${early ? " early" : ""}`}>
          实际落点 {offsetMs === 0 ? "正好" : `${early ? "抢" : "拖"} ${Math.abs(offsetMs)} 毫秒`}
        </span>
      </div>
      {drawn === null ? (
        <p className="beat-tune-note">这一遍没留下能画的波形。</p>
      ) : (
        <svg
          ref={svgRef}
          className="beat-tune-svg"
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          preserveAspectRatio="none"
          role="img"
          aria-label={`第 ${beatIndex + 1} 拍的波形，实际落点${early ? "偏早" : offsetMs === 0 ? "正好" : "偏晚"}`}
        >
          <path className="beat-tune-wave" d={drawn.path} />
          <rect className="beat-tune-band" x={Math.max(0, gridX - band)} y={0} width={Math.min(WIDTH, band * 2)} height={HEIGHT} />
          <line className="beat-tune-grid" x1={gridX} x2={gridX} y1={2} y2={HEIGHT - 2} />
          <line className={`beat-tune-hit${early ? " early" : ""}`} x1={hitX} x2={hitX} y1={4} y2={HEIGHT - 4} />
          <rect className="beat-tune-grab" x={gridX - 7} y={HEIGHT / 2} width={14} height={HEIGHT / 2} onPointerDown={(event) => startTune(event, "target")} />
          <rect className="beat-tune-grab" x={Math.max(0, gridX - band) - 5} y={0} width={10} height={HEIGHT / 2} onPointerDown={(event) => startTune(event, "tol")} />
          <rect className="beat-tune-grab" x={Math.min(WIDTH, gridX + band) - 5} y={0} width={10} height={HEIGHT / 2} onPointerDown={(event) => startTune(event, "tol")} />
        </svg>
      )}
      <p className="beat-tune-note">{label}——拖虚线或带子边能改。</p>
    </div>
  );
}
