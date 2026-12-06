import { useEffect, useMemo, useRef, useState } from "react";
import type { Tab } from "@guitar/core";
import {
  METERS,
  SUBDIVISION_LABEL,
  analyzeTiming,
  detectOnsets,
  sliceTab,
  tabEvents,
  type Subdivision,
} from "@guitar/core";
import { degreeName, degreesOf } from "../lib/degrees";
import { useMetronome } from "../hooks/useMetronome";
import BeatTuneWave from "./BeatTuneWave";
import { useTone } from "../hooks/useTone";
import { useAudioVolume, volumeLabel } from "../lib/audio-bus";
import { loadRhythm, loadSettings, saveSettings } from "../lib/storage";
import { addScore } from "../lib/my-scores";
import { addExtra } from "../lib/plan";
import {
  JUDGE_LEVEL_LABEL as JUDGE_LABEL,
  JUDGE_LEVEL_TOLERANCE as JUDGE_TOLERANCE,
  JUDGE_LEVEL_ORDER as JUDGE_ORDER,
  type JudgeLevel,
} from "../lib/judge-levels";
import TabScore from "./TabScore";
import { DEFAULT_TUNING, tuningOf } from "../lib/beat-tuning";

export interface FollowTarget {
  id: string;
  name: string;
  bpm: [number, number];
  tab: Tab;
  /** 练习自己的拍号（2/4、3/4、6/8…），节拍器按它数拍。 */
  meter?: string;
  /** 一打开就圈住这一小节并开练（v0.167.0）：从生成谱的「小目标」点过来时用。 */
  startBar?: number;
  /** 能叠技法的那几拍（0 起，v0.170.0）：谱底下画一排短线，练到哪一拍就亮哪一条。 */
  candBeats?: number[];
  /** 从统计页那一行点过来时，直接从这个速度起步（v0.172.0）。 */
  startBpm?: number;
  /** 一打开就勾上「这一轮不加码」（v0.172.0）：「再来一轮」那条路的默认行为。 */
  holdSpeed?: boolean;
  /** 一打开就圈住这几小节（v0.173.0）：统计页那一行记着「第 2–3 小节」时照着圈。 */
  loopRange?: { from: number; to: number };
  /** 连着练几轮（v0.173.0）：2–5，练完一轮自动接着下一轮；0/不填＝不连练。 */
  roundsGoal?: number;
}

/** 只练某几小节时，练满几遍自动接回整段（v0.99.0；v0.100.0 起遍数可选）。 */
const LOOP_PASS_CHOICES = [1, 2, 3] as const;
const LOOP_PASSES = 2;

/** 判稳的松紧（v0.177.0）：落在 `analyzeTiming` 的 `tolerance`（允许偏多少拍内算踩上）。
 *  v0.178.0 起曲目页按条目单独记，档位常量搬到 `lib/judge-levels.ts`。 */

/** 跟练时「最卡的一级」：用户点级数方块单独去练的那一处（v0.99.0）。 */
export interface FollowHardest {
  bar: number;
  degree: number;
  name: string;
  /** 点了几次。 */
  count: number;
}

export interface FollowAlongProps {
  target: FollowTarget;
  /** 之前练到过的最高速度（没有就不显示）。 */
  best?: number;
  onFinish: (result: {
    bpm: number;
    minutes: number;
    hardest?: FollowHardest;
    /** 这次圈住练的那一段（v0.132.0），下次打开照着圈回去。 */
    seg?: { from: number; to: number };
    /** 整首从头走到底了没有（v0.180.0）：没圈段、没提前停才算「走通」。 */
    complete: boolean;
    /** 这一遍走到第几小节（v0.211.0）：没走完时记下来，补账里就能说「上次停在哪」 */
    reachedBar: number;
  }) => void;
  onClose: () => void;
  /** 点了「只练这一处」（v0.113.0）：父组件记一笔「这一处单独练过几次」。 */
  onSpot?: (spot: FollowHardest) => void;
  /** 一打开就圈住这一小节并开练（v0.129.0）：从统计页曲线上双击过来时用。 */
  startBar?: number;
  /** 开练前最后一次记下的速度（v0.168.0）：回执里比「这次 vs 上次」用；面板存的是历史，写完会变，所以进来先拍下来。 */
  previous?: { date: string; bpm: number };
  /** 能叠技法的那几拍（0 起，v0.170.0）：跟练时谱底下画一排短线，走到哪一拍亮哪一条。 */
  candBeats?: number[];
  /** 这一轮练完（v0.171.0）：父组件把「第几轮、多少 BPM、几分钟、是不是不加码」记进轮次流水。
   * 圈着练的时候还带上第几到第几小节（v0.172.0）。 */
  onRound?: (entry: {
    round: number;
    bpm: number;
    minutes: number;
    hold: boolean;
    fromBar?: number;
    toBar?: number;
  }) => void;
  /** 自动判稳出结果了（v0.177.0）：父组件把它记进那条跟练曲线的当天点上。 */
  onJudge?: (entry: { bpm: number; stdevMs: number; hits: number }) => void;
  /** 圈着段的时候收起面板（v0.191.0）：父组件记一笔「上次只练了哪几小节」，下次一看就知道。 */
  onSegment?: (seg: { from: number; to: number }) => void;
  /** 这一条自己选的判稳档位（v0.178.0）：有就用它，没有回落到全局默认。 */
  judgeLevel?: JudgeLevel | null;
  /** 用户在这一条上改了档位（v0.178.0）：曲目页按条目存，其它页面不传、继续记全局。 */
  onJudgeLevel?: (level: JudgeLevel) => void;
}

function clock(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

/**
 * 按谱子的内容挑一个默认的「每拍数几下」。
 *
 * 6/8 的谱一拍本来就是八分，按一拍一下数；
 * 其余拍子看最短的音——有八分/十六分就按八分提示，纯四分就只数拍点。
 * 太细的细分（十六分）在慢速时反而吵，所以默认不选它。
 */
function defaultSubdivision(tab: Tab, meter: string): Subdivision {
  if (meter === "6/8") return 1;
  const finest = tab.notes.length
    ? Math.min(...tab.notes.map((note) => note.dur))
    : 1;
  return finest <= 0.51 ? 2 : 1;
}

/**
 * 跟练：选一条练习，节拍器按练习自己的拍号起速，隔几小节往上加一点。
 *
 * 为什么要自动加速：练节奏最容易"待在舒服的速度里"。把提速交给节拍器，
 * 人只需要判断「刚才那遍稳不稳」；结束时记下当前速度，下次从这儿接着来。
 *
 * 起始速度、每次加多少、几小节加一次都可以改——每个人的"卡点"不一样，
 * 有人 86 就能稳，有人得从 60 起。
 */
export default function FollowAlong({
  target,
  best,
  onFinish,
  onClose,
  onSpot,
  startBar,
  previous,
  candBeats,
  onRound,
  onJudge,
  onSegment,
  judgeLevel: judgeLevelOverride,
  onJudgeLevel,
}: FollowAlongProps) {
  const meter = target.meter ?? "4/4";
  const [startBpm, setStartBpm] = useState(target.startBpm ?? target.bpm[0]);
  const [bpm, setBpm] = useState(target.startBpm ?? target.bpm[0]);
  const [ramp, setRamp] = useState(true);
  const [step, setStep] = useState(5);
  const [bars, setBars] = useState(4);
  const [subdivision, setSubdivision] = useState<Subdivision>(() =>
    defaultSubdivision(target.tab, meter),
  );
  const [countIn, setCountIn] = useState(1);
  const [loopOn, setLoopOn] = useState(false);
  const [loopPasses, setLoopPasses] = useState(LOOP_PASSES);
  const [loopFrom, setLoopFrom] = useState(1);
  const [loopTo, setLoopTo] = useState(target.tab.bars);
  const [seconds, setSeconds] = useState(0);
  const [volume, setVolume] = useAudioVolume();
  /** 记录成绩之后显示的那一句（含「最卡的一级」）。 */
  const [done, setDone] = useState<{
    bpm: number;
    hardest: FollowHardest | null;
    spots: FollowHardest[];
    /** 这是这一条连着练的第几轮、上一轮的速度（v0.170.0）。 */
    roundIndex: number;
    roundBefore: number | null;
  } | null>(null);
  /** 「按这次的 BPM 再来一轮」（v0.169.0）：先改速度，等这一轮渲染完再开练。 */
  const [restartAt, setRestartAt] = useState<number | null>(null);
  /**
   * 「再来一轮」时先不加码（v0.170.0）。
   *
   * 上一轮是靠自动加速冲到某个速度的，马上再按原样加码等于跳着走；
   * 这一轮先把速度固定住，练稳了要加速自己勾回来——按钮上也写明「这一轮不加码」。
   */
  const [holdSpeed, setHoldSpeed] = useState(target.holdSpeed === true);
  /** 连着练几轮（v0.173.0）：从统计页「连练 N 轮」点过来时记着，练完一轮自动接下一轮。 */
  const [batchGoal, setBatchGoal] = useState(
    target.roundsGoal && target.roundsGoal >= 2 ? Math.min(5, Math.round(target.roundsGoal)) : 0,
  );
  /** 连练之间那 0.6 秒的定时器：关掉面板就清掉，别在卸载后再 setState。 */
  const batchTimerRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (batchTimerRef.current !== null) window.clearTimeout(batchTimerRef.current);
    },
    [],
  );
  /**
   * 录下来自动判稳（v0.176.0）。
   *
   * 勾上之后：开练时顺手录这一遍，点「停并判稳」就自动记成绩（不用再点「记录成绩」），
   * 几秒后回执里多一句「这一遍 ±N 毫秒」——用 `detectOnsets` + `analyzeTiming` 算，
   * 判的是这一遍的落点散不散，而不是音准。
   */
  const [autoJudge, setAutoJudge] = useState(false);
  /** 判稳的松紧（v0.177.0）：宽一点/标准/严一点，落在 `analyzeTiming` 的 tolerance 上。 */
  const [judgeLevel, setJudgeLevelState] = useState<JudgeLevel>(
    () => judgeLevelOverride ?? loadSettings().judgeTolerance,
  );
  const [judgeNote, setJudgeNote] = useState("");
  // 判完稳把这一遍的逐拍落点与录音留下来（v0.215.0）：回执上能直接拖这两根线
  const [judgeTune, setJudgeTune] = useState<{ date: string; bpm: number; offsets: number[]; audio: string } | null>(null);
  const [tuneBeat, setTuneBeat] = useState(0);
  const [judgeBusy, setJudgeBusy] = useState(false);
  const judgeStreamRef = useRef<MediaStream | null>(null);
  const judgeRecorderRef = useRef<MediaRecorder | null>(null);
  const judgeChunksRef = useRef<Blob[]>([]);
  const judgeStartRef = useRef(0);
  const judgeOriginRef = useRef(0);
  useEffect(
    () => () => {
      const recorder = judgeRecorderRef.current;
      if (recorder && recorder.state === "recording") recorder.stop();
      judgeStreamRef.current?.getTracks().forEach((track) => track.stop());
    },
    [],
  );
  /** 走到能叠技法的那一拍时，轻轻响一下那两个音（v0.171.0，可以在控件里关掉）。 */
  /** 落点要不要轻轻响一下（v0.171.0）：默认每拍都响，也可以只响第一下或者关掉（v0.172.0）。 */
  const [beatAudio, setBeatAudio] = useState<"each" | "first" | "off">("each");
  /** 连着练的第几轮（v0.170.0）：回执里写「第 2 轮，比上一轮快 4」。 */
  const [rounds, setRounds] = useState<{ index: number; lastBpm: number | null }>({
    index: 1,
    lastBpm: null,
  });
  /** 点级数方块单独去练的次数：点得最多的那一处就是「最卡的」。 */
  const hardRef = useRef(new Map<string, FollowHardest>());
  const loopPassRef = useRef(0);
  /** 开练前最后一次记下的速度（v0.168.0）：回执里「比上次快 / 慢多少」用，换练习时拍下来。 */
  const previousRef = useRef<{ date: string; bpm: number } | null>(null);
  /** 上次记成绩时留下的「最卡的一处」：练到那一小节时提醒一下（v0.101.0）。 */
  const remembered = useMemo(() => loadRhythm()[target.id]?.hardest ?? null, [target.id]);
  /** 这一次记录过成绩的那几处（v0.111.0）：一次跟练可能点了不止一小节，按处记状态。 */
  const [savedSpots, setSavedSpots] = useState<string[]>([]);
  const [planSpots, setPlanSpots] = useState<string[]>([]);
  /** 「这次还点了另外 N 处」要不要展开（v0.111.0）：默认收起，先看最卡的那一处。 */
  const [spotsOpen, setSpotsOpen] = useState(false);
  /**
   * 每一处「只练这一处」单独练过几次（v0.113.0）。
   * 跟 `hardest.count`（跟练里点级数方块的次数）分开：一个是「卡住了」，一个是「回头单独练」。
   */
  const [spotTimes, setSpotTimes] = useState<Record<string, number>>(() => {
    const rows = loadRhythm()[target.id]?.spots ?? [];
    return Object.fromEntries(rows.map((row) => [`${row.bar}-${row.degree}`, row.times]));
  });

  /**
   * 试听那一段时，谱面上那条竖条走到第几拍（v0.132.0）。
   * 试听不开节拍器，也就没有 `useMetronome` 的 `active`，所以按拍自己排一串定时器推着走。
   */
  const [auditionBeat, setAuditionBeat] = useState<number | null>(null);
  const auditionTimers = useRef<number[]>([]);
  /** 长按「上一小节 / 下一小节」连翻用的两个计时器（v0.132.0）。 */
  const holdTimer = useRef<number | null>(null);
  const repeatTimer = useRef<number | null>(null);
  /** 连翻要读「现在圈在哪」，而 interval 里读到的 state 是旧的——每帧同步一份（v0.133.0）。 */
  const loopRef = useRef({ from: loopFrom, to: loopTo });
  loopRef.current = { from: loopFrom, to: loopTo };
  const runningRef = useRef(false);
  /** 这一遍走到过第几小节（v0.180.0）：判「整首走通」用，循环 / 只练某段不算。 */
  const maxBarRef = useRef(0);
  const wasRunningRef = useRef(false);
  /** 走通就自动收尾只收一次（v0.181.0）；换一条/重开都清掉。 */
  const autoDoneRef = useRef(false);
  /** 这一遍是自动收尾的（v0.182.0）：回执里写清楚「没圈段、算整首」。 */
  const [autoFinished, setAutoFinished] = useState(false);

  const totalBars = target.tab.bars;
  const loop = loopOn
    ? { from: Math.min(loopFrom, loopTo), to: Math.max(loopFrom, loopTo) }
    : null;

  /**
   * 带着「第几小节」进来（v0.129.0）：先把那一小节圈住再开练。
   *
   * 只按挂载那一刻的值跑一次——父组件把这一小节设进去之后就不再管它，
   * 用户进去自己改 A-B 也不会被拽回来。`count: false`：这不是用户手点的，不算「卡住」。
   *
   * **不能单独写一个 effect**：下面「换一条练习就重置」那个 effect 挂在 `[target.id]` 上，
   * 挂载时也会跑一遍，会把这里设好的 A-B 清回 1…末小节再 `stop()`。所以并进那一个。
   */

  /** 点级数方块：只反复练那一小节（v0.98.0）。没在跑就顺手开始。 */
  function practiceBar(wanted: number, count = true): void {
    const next = Math.min(Math.max(1, wanted), totalBars);
    setLoopOn(true);
    setLoopFrom(next);
    setLoopTo(next);
    loopPassRef.current = 0;
    // 点得最多的小节 = 最卡的地方（v0.99.0），记录成绩时一起存
    const row = degrees.find(
      (item) => Math.floor(item.beat / target.tab.beatsPerBar) + 1 === next,
    );
    if (row && count) {
      const key = String(next);
      const previous = hardRef.current.get(key);
      hardRef.current.set(key, {
        bar: next,
        degree: row.degree,
        name: row.name,
        count: (previous?.count ?? 0) + 1,
      });
    }
    if (!running) start();
  }

  /**
   * 把「最卡的那一小节」单独切出来存进「我的谱」（v0.101.0）。
   *
   * 存的是一小节切片、不是整段：下次想单练不用再进跟练、也不用自己数小节。
   */
  function sliceOf(hit: FollowHardest): { tab: ReturnType<typeof sliceTab>; title: string } {
    const width = target.tab.beatsPerBar;
    return {
      tab: sliceTab(target.tab, (hit.bar - 1) * width, width),
      title: `最卡的一小节 · ${target.name} 第 ${hit.bar} 小节`,
    };
  }

  /** 一处「卡住的地方」的键：同一小节里不同级数算两处（v0.111.0）。 */
  function spotKey(hit: FollowHardest): string {
    return `${hit.bar}-${hit.degree}`;
  }

  function saveHardestBar(hit: FollowHardest): void {
    const { tab, title } = sliceOf(hit);
    addScore({
      title,
      ascii: "",
      source: "slice",
      tab,
      meter: `${tab.beatsPerBar}/4`,
      bpm,
    });
    setSavedSpots((list) => (list.includes(spotKey(hit)) ? list : [...list, spotKey(hit)]));
    window.dispatchEvent(new Event("guitar:scores"));
  }

  /** 加进「今日计划」（v0.102.0）：练习页顶部会多出一块，练完也算今天的量。 */
  function addHardestToPlan(hit: FollowHardest): void {
    const { tab, title } = sliceOf(hit);
    addExtra({ title, tab, meter: `${tab.beatsPerBar}/4`, bpm });
    setPlanSpots((list) => (list.includes(spotKey(hit)) ? list : [...list, spotKey(hit)]));
    window.dispatchEvent(new Event("guitar:plan"));
  }

  /**
   * 回执里直接「只练这一处」（v0.112.0）。
   *
   * 以前要单练某小节得回上面的级数方块再点一下；回执关掉就看不到那些方块的当前状态了，
   * 手指上还记着刚才是哪一小节，所以在这里给一个入口：收起回执、把 A-B 循环挪到这一小节。
   */
  function practiceSpot(hit: FollowHardest): void {
    setDone(null);
    setSpotsOpen(false);
    // 只练这一处也算一次「回头练」（v0.113.0）：记在父组件的 records 里，面板上也立刻显示
    onSpot?.(hit);
    setSpotTimes((before) => {
      const key = `${hit.bar}-${hit.degree}`;
      return { ...before, [key]: (before[key] ?? 0) + 1 };
    });
    // 只是把循环挪过去，不再给「卡了几次」加一——刚才那一下已经记过了
    practiceBar(hit.bar, false);
  }

  const { playTab: playBarTone, hint: hintTone } = useTone();

  /**
   * 只放圈住的那一段（v0.131.0）：不开节拍器，直接把这一段按当前速度弹一遍。
   * 先停掉正在跑的节拍器——音频是单例（`claimAudio` 会停掉别人），不然界面还在「跑」、
   * 声音却已经被试听抢走了。
   *
   * v0.132.0：弹的时候谱面上那条竖条要跟着走，所以按拍排一串定时器（一拍一个）。
   */
  function auditionBar(): void {
    if (!zoomTab) return;
    if (running) stop();
    clearAuditionTimers();
    const total = zoomTab.beatsPerBar * Math.max(1, zoomTab.bars);
    const beatMs = 60000 / bpm;
    setAuditionBeat(0);
    for (let index = 1; index < total; index += 1) {
      auditionTimers.current.push(
        window.setTimeout(() => setAuditionBeat(index), index * beatMs),
      );
    }
    auditionTimers.current.push(
      window.setTimeout(() => setAuditionBeat(null), total * beatMs + 150),
    );
    playBarTone(zoomTab, bpm);
  }

  function clearAuditionTimers(): void {
    for (const id of auditionTimers.current) window.clearTimeout(id);
    auditionTimers.current = [];
  }

  useEffect(() => clearAuditionTimers, []);

  /**
   * 翻一段（v0.132.0）：把 A-B 的起止**一起**往前/往后挪一小节，窗口宽度不变。
   *
   * 单小节时（宽度 1）就是原来那个「上一小节 / 下一小节」；圈成 2–4 小节时按两下是
   * 3–5 小节，而不是把范围缩成一小节——「连着练这几小节」是用户特意圈的。
   *
   * 长按连翻走的是 `setInterval`，闭包里拿到的 state 是**按下那一刻**的旧值（连翻三次
   * 会一直算同一个 from），所以读每次渲染都同步的 `loopRef`，不直接读 state。
   */
  function stepWindow(delta: number): void {
    const { from: a, to: b } = loopRef.current;
    const width = Math.abs(b - a) + 1;
    const from = Math.min(Math.max(1, Math.min(a, b) + delta), totalBars - width + 1);
    setLoopOn(true);
    setLoopFrom(from);
    setLoopTo(from + width - 1);
    loopPassRef.current = 0;
    if (!runningRef.current) start();
  }

  /**
   * 长按连翻（v0.132.0）：按下去先不挪，等 400ms 才开始每 420ms 挪一格。
   *
   * 单点还是走 `onClick` 挪一格——按下去就挪的话，一次点击会变成两格。
   */
  function stopStepHold(): void {
    if (holdTimer.current !== null) window.clearTimeout(holdTimer.current);
    if (repeatTimer.current !== null) window.clearInterval(repeatTimer.current);
    holdTimer.current = null;
    repeatTimer.current = null;
  }

  function startStepHold(delta: number): void {
    stopStepHold();
    holdTimer.current = window.setTimeout(() => {
      repeatTimer.current = window.setInterval(() => stepWindow(delta), 420);
    }, 400);
  }

  useEffect(() => stopStepHold, []);

  const { running, bar, pass, active, countingIn, start, stop } = useMetronome({
    bpm,
    meterId: meter,
    subdivision,
    ramp: ramp && !holdSpeed ? { bars, step } : undefined,
    onBpm: setBpm,
    countIn,
    loop,
  });
  runningRef.current = running;

  // 这一遍走到过第几小节（v0.180.0）：开练清零，不循环时把 bar 折成 1..总小节数
  useEffect(() => {
    if (running && !wasRunningRef.current) {
      maxBarRef.current = 0;
      autoDoneRef.current = false;
    }
    wasRunningRef.current = running;
    if (!running || loopOn) return;
    const barNumber = Math.min(totalBars, (bar % totalBars) + 1);
    if (barNumber > maxBarRef.current) maxBarRef.current = barNumber;
  }, [bar, loopOn, running, totalBars]);

  /**
   * 记完成绩「按这次的 BPM 再来一轮」（v0.169.0）。
   *
   * 速度是 `useMetronome` 的入参，`start()` 闭包里拿的是**这一次渲染**的值；所以先把速度改掉、
   * 等下一轮渲染（`start` 也跟着换了）再由 effect 开练，别在同一次事件里直接调 `start()`——
   * 那样会拿旧速度数拍。
   */
  useEffect(() => {
    if (restartAt === null) return;
    setRestartAt(null);
    setDone(null);
    setSeconds(0);
    start();
  }, [restartAt, start]);

  function restartAtBpm(speed: number): void {
    setStartBpm(speed);
    setBpm(speed);
    // 这一轮先不加码（v0.170.0）：刚靠加速冲到这个速度，紧接着再往上加会一直在慌的速度上弹
    setHoldSpeed(true);
    setRestartAt(speed);
  }

  /** 开练时顺手打开录音（v0.176.0）；麦克风没开成就在面板上说一句。 */
  async function beginJudgeRecording(): Promise<void> {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      setJudgeNote("这个浏览器没法用麦克风，自动判稳不可用。");
      return;
    }
    try {
      if (!judgeStreamRef.current) {
        judgeStreamRef.current = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
        });
      }
      if (typeof MediaRecorder === "undefined") {
        setJudgeNote("这个浏览器不支持录音，自动判稳不可用。");
        return;
      }
      judgeChunksRef.current = [];
      const recorder = new MediaRecorder(judgeStreamRef.current);
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) judgeChunksRef.current.push(event.data);
      };
      recorder.start();
      judgeRecorderRef.current = recorder;
      judgeStartRef.current = performance.now();
      setJudgeNote("");
      setJudgeBusy(false);
    } catch {
      setJudgeNote("麦克风没开成，这一遍没法自动判稳。");
    }
  }

  /** 停下来就把这一遍解码、找起音、算标准差（v0.176.0）。 */
  function endJudgeRecording(): void {
    const recorder = judgeRecorderRef.current;
    if (!recorder || recorder.state !== "recording") return;
    judgeRecorderRef.current = null;
    setJudgeBusy(true);
    recorder.onstop = () => {
      const blob = new Blob(judgeChunksRef.current, { type: recorder.mimeType || "audio/webm" });
      judgeChunksRef.current = [];
      void (async () => {
        try {
          const Ctor =
            window.AudioContext ??
            (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
          if (!Ctor) throw new Error("no audio context");
          const context = new Ctor();
          const buffer = await context.decodeAudioData(await blob.arrayBuffer());
          const onsets = detectOnsets(buffer.getChannelData(0), buffer.sampleRate);
          void context.close();
          if (onsets.length < 4) {
            setJudgeNote("这一遍听得不太清，判不出稳不稳。");
            return;
          }
          // 第一声「哒」就是第 0 拍：录音的第一下起音当原点，
          // 整体平移不影响标准差（判的是散不散，不是音准）。
          const report = analyzeTiming(onsets, bpm, {
            beatsPerBar: 4,
            origin: onsets[0],
            tolerance: JUDGE_TOLERANCE[judgeLevel],
          });
          if (!report) {
            setJudgeNote("这一遍的起音太少，判不出稳不稳。");
            return;
          }
          void (async () => {
            const readUrl = await new Promise<string>((resolve) => {
              const reader = new FileReader();
              reader.onload = () => resolve(String(reader.result ?? ""));
              reader.onerror = () => resolve("");
              reader.readAsDataURL(blob);
            });
            if (readUrl === "") return;
            const worst = report.offsets.reduce(
              (worstIndex, value, index) =>
                Math.abs(value) > Math.abs(report.offsets[worstIndex] ?? 0) ? index : worstIndex,
              0,
            );
            setJudgeTune({
              date: new Date().toLocaleDateString("sv-SE"),
              bpm,
              offsets: report.offsets,
              audio: readUrl,
            });
            setTuneBeat(worst);
          })();
          setJudgeNote(
            `这一遍 ±${Math.round(report.stdevMs)} 毫秒（踩到 ${report.hits.length} 下，按「${JUDGE_LABEL[judgeLevel]}」算）：${report.verdict}`,
          );
          onJudge?.({ bpm, stdevMs: report.stdevMs, hits: report.hits.length });
        } catch {
          setJudgeNote("这一遍没判成——录音解不开，或者环境不支持。");
        } finally {
          setJudgeBusy(false);
        }
      })();
    };
    recorder.stop();
  }

  // 开练 / 停下时自动接管录音（v0.176.0）：勾着这个开关才有动作
  useEffect(() => {
    if (!autoJudge) return;
    if (running) void beginJudgeRecording();
    else endJudgeRecording();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoJudge, running]);

  // 现在弹到第几级（v0.96.0）：按起音拍往后找，找不到就退回第一个
  const degrees = useMemo(() => degreesOf(target.tab), [target.tab]);
  /** 圈住的那一段切出来（放大块、试听、上一小节/下一小节 都用这一份）。
   * v0.132.0 起跟着 A-B 的**整段**走，不只单小节。 */
  const loopWidth = Math.abs(loopTo - loopFrom) + 1;
  const loopStart = Math.min(loopFrom, loopTo);
  const loopEnd = Math.max(loopFrom, loopTo);
  const zoomTab = useMemo(
    () =>
      // 圈的范围就是整条谱时不再放大——上面那张整谱已经一模一样了（v0.135.0）
      loopOn && loopWidth < target.tab.bars
        ? sliceTab(
            target.tab,
            (loopStart - 1) * target.tab.beatsPerBar,
            loopWidth * target.tab.beatsPerBar,
          )
        : null,
    [loopOn, loopStart, loopWidth, target.tab],
  );
  /** 圈住的那一小节里有哪些音（放大块的标题里点一下是第几级）。 */
  const zoomDegree = useMemo(() => {
    if (!loopOn || loopWidth !== 1) return null;
    return (
      degrees.find(
        (item) => Math.floor(item.beat / target.tab.beatsPerBar) + 1 === loopStart,
      ) ?? null
    );
    // loopStart / loopWidth 是变化源，degrees 跟着 target 走
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [degrees, loopOn, loopStart, loopWidth, target.tab.beatsPerBar]);
  /** 圈住的那一段里，有没有「上次最卡」的那一处（v0.132.0）。 */
  const zoomRemembered =
    remembered && remembered.bar >= loopStart && remembered.bar <= loopEnd ? remembered : null;
  /** 这一段里「只练这一处」一共单独练过几次（v0.132.0）。 */
  const zoomSpotTimes = useMemo(() => {
    let total = 0;
    for (const [key, times] of Object.entries(spotTimes)) {
      const bar = Number(key.split("-")[0]);
      if (bar >= loopStart && bar <= loopEnd) total += times;
    }
    return total;
  }, [spotTimes, loopStart, loopEnd]);

  /** 试听走到哪一拍、那一拍上是哪几根弦（v0.132.0）。 */
  const auditionNotes = useMemo(() => {
    if (auditionBeat === null || !zoomTab) return [];
    return zoomTab.notes
      .filter((note) => Math.floor(note.beat) === auditionBeat)
      .map((note) => ({
        s: note.s,
        f: note.f,
        label: `第 ${note.s} 弦${note.f > 0 ? `第 ${note.f} 品` : "空弦"}`,
      }));
  }, [auditionBeat, zoomTab]);
  const beatNow = bar * target.tab.beatsPerBar + Math.max(0, active);
  /**
   * 现在走到整条谱的第几拍（v0.170.0）：候选落点跟着它亮。
   *
   * `bar` 在不循环时从 0 数、A-B 循环时从 `loop.from` 数（`useMetronome` 的 `plan()`）；
   * `active` 是「每拍数几下」的格子，要除回拍。预备拍阶段一律不亮。
   */
  const beatCursor = (() => {
    if (!running || countingIn) return null;
    const perBeat = Math.max(1, subdivision);
    const barsIn = (loop ? bar - 1 : bar) * target.tab.beatsPerBar;
    return barsIn + Math.floor(Math.max(0, active) / perBeat);
  })();
  /** 候选落点的集合（v0.171.0）：判断当前拍要不要轻响用。 */
  const candSet = useMemo(() => new Set(candBeats ?? []), [candBeats]);
  /**
   * 当前这一拍的容差（v0.216.0）：跟练时在谱上画一条带子，让「前后多少算在拍上」
   * 看得见。取这条最近一次判稳那天的微调；没调过就用默认 25 毫秒。
   */
  const toleranceOfBeat = (beat: number): number => {
    const lastDate = loadRhythm()[target.id]?.steadyHistory?.slice(-1)[0]?.date;
    if (lastDate === undefined) return DEFAULT_TUNING.tolMs;
    return tuningOf(lastDate, bpm, beat).tolMs;
  };
  /** 每一拍有哪些音（v0.171.0）：走到候选拍时把这一拍的音轻轻放一下。 */
  const beatMidis = useMemo(() => {
    const perBeat = 60 / Math.max(1, bpm);
    const map = new Map<number, number[]>();
    for (const event of tabEvents(target.tab, bpm)) {
      const index = Math.floor(event.at / perBeat + 1e-6);
      const list = map.get(index);
      if (list) list.push(event.midi);
      else map.set(index, [event.midi]);
    }
    return map;
  }, [target.tab, bpm]);
  /** 上一次轻响过的那一拍：同一拍只响一次（state 与 effect 之间可能会有重复渲染）。 */
  const hintBeatRef = useRef<number | null>(null);

  // 走到能做技法的那一拍，轻轻把这一拍的音放一下（v0.171.0）：
  // 比节拍器轻得多，只是为了「手该放哪儿」有个听感上的锚点。
  // v0.172.0：可以选「每拍都响 / 只响第一下 / 关」——快曲子里每拍都响会吵。
  useEffect(() => {
    if (beatAudio === "off" || beatCursor === null) {
      if (beatCursor === null) hintBeatRef.current = null;
      return;
    }
    if (!candSet.has(beatCursor)) return;
    if (hintBeatRef.current === beatCursor) return;
    if (beatAudio === "first") {
      // 只在这「一遍 / 这一段」里最先出现的那一拍响（v0.172.0；v0.173.0 起严格在圈住的段内找）：
      // 段里一处候选都没有就干脆不响，不回绕到段外去
      const perBar = target.tab.beatsPerBar;
      const start = loopOn ? (loopStart - 1) * perBar : 0;
      const end = loopOn ? loopTo * perBar - 1 : target.tab.bars * perBar - 1;
      const inRange = (candBeats ?? []).filter((beat) => beat >= start && beat <= end);
      if (inRange.length === 0) return;
      const first = Math.min(...inRange);
      if (beatCursor !== first) return;
    }
    hintBeatRef.current = beatCursor;
    const midis = beatMidis.get(beatCursor) ?? [];
    if (midis.length > 0) hintTone(midis);
  }, [beatAudio, beatCursor, beatMidis, candSet, candBeats, hintTone, loopOn, loopStart, target.tab.bars, target.tab.beatsPerBar]);
  const degreeIndex = degrees.length
    ? Math.max(
        0,
        degrees.reduce((acc, row, index) => (row.beat <= beatNow ? index : acc), 0),
      )
    : -1;
  const degreeNow = degreeIndex >= 0 ? degrees[degreeIndex] : null;
  // 下一级预告（v0.97.0）：练到最后一个就不再往后指
  const degreeNext =
    degreeIndex >= 0 && degreeIndex + 1 < degrees.length ? degrees[degreeIndex + 1] : null;

  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setSeconds((value) => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, [running]);

  /**
   * 只练某几小节时，练满 `loopPasses` 遍就自动接回整段（v0.99.0，v0.100.0 起遍数可选）。
   *
   * 用节拍器给的 `pass`（循环里第几遍）数圈：单小节循环时 `bar` 一直是同一个值，
   * 靠小节读数根本数不出圈（v0.100.0 踩到的 bug——只练一小节时一挂上就白算一遍）。
   */
  useEffect(() => {
    if (!running || !loop) {
      loopPassRef.current = 0;
      return;
    }
    if (pass < 1) return;
    if (pass <= loopPassRef.current) return;
    loopPassRef.current = pass;
    if (pass < loopPasses) return;
    loopPassRef.current = 0;
    // 只有「只练一部分」才需要接回整段；本来就在整段里打圈就让它继续
    if (loop.to - loop.from + 1 < totalBars) setLoopOn(false);
  }, [pass, running, loop, totalBars, loopPasses]);

  /** 这一段里最卡的一处：点级数方块点得最多的那一小节。 */
  function hardestSoFar(): FollowHardest | null {
    let best: FollowHardest | null = null;
    for (const item of hardRef.current.values()) {
      if (!best || item.count > best.count) best = item;
    }
    return best;
  }

  /** 这一次点过的所有处，按点得多的在前（v0.111.0）。 */
  function spotsSoFar(): FollowHardest[] {
    return [...hardRef.current.values()]
      .filter((item) => item.count > 0)
      .sort((a, b) => b.count - a.count || a.bar - b.bar || b.degree - a.degree);
  }

  function finish() {
    // 这一遍没点过方块时退回「上次记下的那一处」（v0.101.0）：
    // 不然「把第 N 小节存成练习」只在点过方块的这一遍里才有，等于白做。
    const spots = spotsSoFar();
    const hardest = spots[0] ?? remembered;
    onFinish({
      bpm,
      minutes: Math.max(1, Math.round(seconds / 60)),
      hardest: hardest ?? undefined,
      seg: loopOn ? { from: loopStart, to: loopEnd } : undefined,
      complete: !loopOn && !countingIn && maxBarRef.current >= totalBars,
      reachedBar: Math.max(1, Math.min(totalBars, maxBarRef.current)),
    });
    setDone({ bpm, hardest, spots, roundIndex: rounds.index, roundBefore: rounds.lastBpm });
    // 这一轮也记进轮次流水（v0.171.0）：看得出「不加码这几轮稳了没有」
    onRound?.({
      round: rounds.index,
      bpm,
      minutes: Math.max(1, Math.round(seconds / 60)),
      hold: holdSpeed,
      // 圈着练的那几小节也记下来（v0.172.0）：统计页才说得清「第 2–3 小节练了几轮」
      ...(loopOn ? { fromBar: loopStart, toBar: loopEnd } : {}),
    });
    // 这一轮记完就变成「上一轮」（v0.170.0）：下一轮回执里跟它比
    setRounds({ index: rounds.index + 1, lastBpm: bpm });
    // 连练（v0.173.0）：还没到轮数就自动接着下一轮——速度不变、不加码，隔 0.6 秒再开
    if (batchGoal >= 2 && rounds.index < batchGoal) {
      if (batchTimerRef.current !== null) window.clearTimeout(batchTimerRef.current);
      batchTimerRef.current = window.setTimeout(() => {
        batchTimerRef.current = null;
        restartAtBpm(bpm);
      }, 600);
    }
    setSpotsOpen(false);
    stop();
    setSeconds(0);
  }

  // 整首走到底是什么时候（v0.181.0）：不圈段、走到最后一小节、开着判稳，
  // 就让它自己收尾记一条——不用再回来点「停并判稳」。
  useEffect(() => {
    if (!running || loopOn || !autoJudge) return;
    if (bar < totalBars || autoDoneRef.current) return;
    autoDoneRef.current = true;
    setAutoFinished(true);
    const timer = window.setTimeout(() => {
      if (runningRef.current) finish();
    }, 500);
    return () => window.clearTimeout(timer);
  }, [autoJudge, bar, loopOn, running, totalBars]);

  // 换一条练习就重置速度与计时（卸载时由 useMetronome 自己收尾）
  useEffect(() => {
    setStartBpm(target.startBpm ?? target.bpm[0]);
    setBpm(target.startBpm ?? target.bpm[0]);
    setSeconds(0);
    setSubdivision(defaultSubdivision(target.tab, meter));
    setLoopFrom(1);
    setLoopTo(target.tab.bars);
    setLoopOn(false);
    setDone(null);
    setHoldSpeed(target.holdSpeed === true);
    setBatchGoal(
      target.roundsGoal && target.roundsGoal >= 2 ? Math.min(5, Math.round(target.roundsGoal)) : 0,
    );
    setRounds({ index: 1, lastBpm: null });
    maxBarRef.current = 0;
    wasRunningRef.current = false;
    autoDoneRef.current = false;
    setAutoFinished(false);
    // 这一条自己的判稳档位（v0.178.0）：没有就回落到全局默认
    setJudgeLevelState(judgeLevelOverride ?? loadSettings().judgeTolerance);
    setJudgeNote("");
    setSavedSpots([]);
    setPlanSpots([]);
    setSpotsOpen(false);
    // 「比上次」的基准拍下来（v0.168.0）：record 写完父组件的 history 就变成本次的了，不能现读
    previousRef.current = previous ?? null;
    // 换练习时把「单独练过几次」也换成这一条的
    const rows = loadRhythm()[target.id]?.spots ?? [];
    setSpotTimes(Object.fromEntries(rows.map((row) => [`${row.bar}-${row.degree}`, row.times])));
    hardRef.current.clear();
    loopPassRef.current = 0;
    hintBeatRef.current = null;
    stop();
    // 带着小节进来（v0.129.0）：重置完再圈，别被上面的 reset 清掉
    if (target.loopRange) {
      // 统计页那一行记着「第 2–3 小节」（v0.173.0）：照着圈好，等用户点开始
      const from = Math.min(Math.max(1, target.loopRange.from), target.tab.bars);
      const to = Math.min(Math.max(from, target.loopRange.to), target.tab.bars);
      setLoopOn(true);
      setLoopFrom(from);
      setLoopTo(to);
    } else if (startBar) practiceBar(startBar, false);
    else {
      // 上次圈住练的那一段（v0.132.0）：照着圈回去，不用再从头挑一遍
      const saved = loadRhythm()[target.id]?.seg;
      if (saved) {
        const from = Math.min(Math.max(1, saved.from), target.tab.bars);
        const to = Math.min(Math.max(from, saved.to), target.tab.bars);
        setLoopOn(true);
        setLoopFrom(from);
        setLoopTo(to);
      }
    }
  }, [target.id]);

  /**
   * 键盘操作（v0.135.0）：空格开始 / 停，← → 换一小节。
   *
   * 输入框和下拉里按键不抢——速度是数字框，方向键在那儿是用来改数值的；
   * 焦点落在按钮上时空格会自己触发一次 click，这里再拦一手就成了点两次。
   *
   * 处理函数每帧写进 ref、effect 只挂一次：`start` / `stepWindow` 这些每次渲染都是
   * 新函数，写进依赖数组会一路抖下去。
   */
  const keyHandlerRef = useRef<(event: KeyboardEvent) => void>(() => {});
  keyHandlerRef.current = (event: KeyboardEvent) => {
    const node = event.target instanceof HTMLElement ? event.target : null;
    const tag = node?.tagName ?? "";
    if (node?.isContentEditable) return;
    if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === " ") {
      if (tag === "BUTTON") return;
      event.preventDefault();
      if (running) stop();
      else start();
      return;
    }
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      stepWindow(-1);
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      stepWindow(1);
    }
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => keyHandlerRef.current(event);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  /** 谱面显示用的小节号：不循环时一直往下数，数到末尾绕回第 1 小节（v0.99.0）。 */
  const currentBar = loop ? bar : (bar % totalBars) + 1;

  return (
    <section className="follow" aria-label={`跟练：${target.name}`}>
      <header className="follow-head">
        <div>
          <h3>跟练 · {target.name}</h3>
          <p>
            {meter} · 起始 {bpm} BPM，目标 {target.bpm[1]} BPM
            {best ? ` · 之前最高 ${best} BPM` : ""}
          </p>
        </div>
        <button
          type="button"
          className="btn"
          onClick={() => {
            // 圈着段收起来也算「练过这一段」（v0.191.0）：记一笔，卡片上就能写「上次只练了 2–3 小节」
            if (loopOn) onSegment?.({ from: loopStart, to: loopEnd });
            onClose();
          }}
        >
          收起
        </button>
      </header>

      <div className="follow-main">
        <div className="follow-tempo">
          <b>{bpm}</b>
          <span>BPM</span>
          {running ? (
            <em className="follow-bar">
              {countingIn ? "预备…" : `第 ${currentBar} 小节`}
            </em>
          ) : null}
          {running && !countingIn && degreeNow && degreeNow.degree > 0 ? (
            <em className="follow-degree">
              第 {degreeNow.degree} 级 · {degreeNow.name}
            </em>
          ) : null}
          {/* 读屏也听得到「现在第几级、下一个第几级」（v0.98.0） */}
          <span className="visually-hidden" role="status" aria-live="polite">
            {running && !countingIn && degreeNow && degreeNow.degree > 0
              ? `现在第 ${degreeNow.degree} 级${
                  degreeNext && degreeNext.degree > 0 ? `，下一个第 ${degreeNext.degree} 级` : ""
                }`
              : ""}
          </span>
        </div>

        {/* 级数方块单独一行（v0.98.0）：塞在 .follow-tempo 里会被挤成一条 */}
        {running && !countingIn && degrees.length >= 2 ? (
          <div className="follow-degrees" role="group" aria-label="这一段的级数，点一个就从那一小节反复练">
            {degrees.map((row, index) => {
              const bar = Math.floor(row.beat / target.tab.beatsPerBar) + 1;
              const active = index === degreeIndex;
              const hard =
                remembered !== null && remembered.bar === bar && remembered.degree === row.degree;
              const nowHard = hard && active;
              const base = active
                ? "follow-degree-chip on"
                : row.degree === 1
                  ? "follow-degree-chip lv1"
                  : row.degree === 5
                    ? "follow-degree-chip lv5"
                    : "follow-degree-chip";
              const className = `${base}${hard ? " hard" : ""}${nowHard ? " now-hard" : ""}`;
              return (
                <button
                  key={`${row.beat}-${index}`}
                  type="button"
                  className={className}
                  aria-pressed={active}
                  aria-label={`第 ${bar} 小节${row.degree > 0 ? `，第 ${row.degree} 级` : "，调外音"}${
                    hard ? "（上次最卡的地方）" : ""
                  }；点一下只反复练这一小节`}
                  onClick={() => practiceBar(bar)}
                >
                  {row.degree > 0 ? `${bar}·${row.degree}` : `${bar}·?`}
                </button>
              );
            })}
            {degreeNext ? (
              <em className="follow-next">
                下一个 {degreeNext.degree > 0 ? `第 ${degreeNext.degree} 级` : "调外音"}
              </em>
            ) : null}
            {remembered && running && !countingIn && currentBar === remembered.bar ? (
              <em className="follow-hard-note">
                就是这里：第 {remembered.bar} 小节第 {remembered.degree} 级（{remembered.name}）
                {remembered.count > 0 ? `，上次单独练了 ${remembered.count} 次` : ""}
              </em>
            ) : null}
            {loop && (loop.to - loop.from + 1) < totalBars ? (
              <em className="follow-loop-note">
                只练第 {loop.from === loop.to ? loop.from : `${loop.from}–${loop.to}`} 小节 · 练完{" "}
                {loopPasses} 遍自动接回整段
              </em>
            ) : null}
          </div>
        ) : null}

        <div className="follow-controls">
          <button
            type="button"
            className={running ? "btn primary" : "btn"}
            onClick={() => (running ? (autoJudge ? finish() : stop()) : start())}
            title={autoJudge ? "停下来并自动记成绩，几秒后回执里会写这一遍的落点" : undefined}
          >
            {running ? (autoJudge ? "停并判稳" : "停止") : "开始跟练"}
          </button>

          <label className="follow-field">
            <span>起始</span>
            <input
              type="number"
              min={30}
              max={220}
              step={1}
              value={startBpm}
              aria-label="起始速度（每分钟拍数）"
              onChange={(event) => {
                const value = Number(event.target.value);
                setStartBpm(value);
                setBpm(value);
              }}
            />
          </label>

          <label className="follow-field">
            <span>速度</span>
            <input
              type="range"
              min={30}
              max={220}
              step={1}
              value={bpm}
              aria-label="跟练速度（每分钟拍数）"
              onChange={(event) => setBpm(Number(event.target.value))}
            />
          </label>

          <label className="follow-field">
            <span>数拍</span>
            <select
              value={subdivision}
              aria-label="节拍器按几分音符数拍"
              onChange={(event) => setSubdivision(Number(event.target.value) as Subdivision)}
            >
              {([1, 2, 3, 4] as Subdivision[]).map((value) => (
                <option key={value} value={value}>
                  {SUBDIVISION_LABEL[value]}
                </option>
              ))}
            </select>
          </label>

          <label className="follow-check">
            <input
              type="checkbox"
              checked={ramp}
              onChange={(event) => {
                setRamp(event.target.checked);
                // 自己动过加速开关，就按自己的来（v0.170.0 的「这一轮不加码」到此结束）
                setHoldSpeed(false);
                setBpm(startBpm);
              }}
            />
            自动加速
          </label>

          {/* 上一轮冲到的速度先固定住练一遍（v0.170.0）：勾回「自动加速」就恢复 */}
          {holdSpeed && (
            <span className="follow-hold" data-hold-speed="">
              这一轮不加码
            </span>
          )}

          {/* 连练（v0.173.0）：从统计页「连练 N 轮」点过来，记完一轮自动接下一轮 */}
          {batchGoal >= 2 && (
            <span className="follow-batch" data-batch-goal={batchGoal}>
              连练 {batchGoal} 轮 · 第 {Math.min(rounds.index, batchGoal)} 轮
            </span>
          )}

          {/* 走到能叠技法的那一拍时，轻轻响一下那一拍的两个音（v0.171.0；v0.172.0 可选频率） */}
          <label className="follow-tip-toggle">
            <span>落点轻响</span>
            <select
              className="follow-tip-select"
              aria-label="落点轻响的频率"
              value={beatAudio}
              onChange={(event) => setBeatAudio(event.target.value as "each" | "first" | "off")}
            >
              <option value="each">每拍</option>
              <option value="first">只第一下</option>
              <option value="off">关</option>
            </select>
          </label>

          {/* 录下来自动判稳（v0.176.0）：开练时录音，停下就自动记成绩并算出这一遍的落点 */}
          <label className="follow-tip-toggle follow-judge-toggle">
            <input
              type="checkbox"
              checked={autoJudge}
              onChange={(event) => {
                setAutoJudge(event.target.checked);
                if (!event.target.checked) setJudgeNote("");
              }}
            />
            录下来自动判稳
          </label>
          {/* 判稳的松紧（v0.177.0）：宽一点/标准/严一点，记在设置里 */}
          <label className="follow-tip-toggle follow-judge-level">
            <span>判稳</span>
            <select
              className="follow-tip-select"
              aria-label="判稳的松紧"
              value={judgeLevel}
              onChange={(event) => {
                const next = event.target.value as JudgeLevel;
                setJudgeLevelState(next);
                // 有 onJudgeLevel 的（曲目页）按条目记，没有的仍记全局默认（v0.178.0）
                if (onJudgeLevel) onJudgeLevel(next);
                else saveSettings({ ...loadSettings(), judgeTolerance: next });
              }}
            >
              <option value="wide">宽松</option>
              <option value="normal">标准</option>
              <option value="tight">严格</option>
            </select>
          </label>

          <label className="follow-field">
            <span>每</span>
            <select
              value={bars}
              aria-label="每几小节加速一次"
              disabled={!ramp}
              onChange={(event) => setBars(Number(event.target.value))}
            >
              {[2, 4, 8, 16].map((value) => (
                <option key={value} value={value}>
                  {value} 小节
                </option>
              ))}
            </select>
          </label>

          <label className="follow-field">
            <span>加</span>
            <select
              value={step}
              aria-label="每次加速多少"
              disabled={!ramp}
              onChange={(event) => setStep(Number(event.target.value))}
            >
              {[2, 3, 5, 8, 10].map((value) => (
                <option key={value} value={value}>
                  {value} BPM
                </option>
              ))}
            </select>
          </label>

          <label className="follow-field">
            <span>预备</span>
            <select
              value={countIn}
              aria-label="开始前空打几小节"
              onChange={(event) => setCountIn(Number(event.target.value))}
            >
              {[0, 1, 2].map((value) => (
                <option key={value} value={value}>
                  {value === 0 ? "不用" : `${value} 小节`}
                </option>
              ))}
            </select>
          </label>

          <label className="follow-check">
            <input
              type="checkbox"
              checked={loopOn}
              onChange={(event) => setLoopOn(event.target.checked)}
            />
            只练
          </label>

          <label className="follow-field">
            <span>练</span>
            <select
              value={loopPasses}
              aria-label="只练几遍后自动接回整段"
              disabled={!loopOn}
              onChange={(event) => setLoopPasses(Number(event.target.value))}
            >
              {LOOP_PASS_CHOICES.map((value) => (
                <option key={value} value={value}>
                  {value} 遍
                </option>
              ))}
            </select>
          </label>

          <label className="follow-field">
            <span>第</span>
            <select
              value={loopFrom}
              aria-label="循环从第几小节开始"
              disabled={!loopOn}
              onChange={(event) => setLoopFrom(Number(event.target.value))}
            >
              {Array.from({ length: totalBars }, (_, index) => index + 1).map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </label>

          <label className="follow-field">
            <span>到第</span>
            <select
              value={loopTo}
              aria-label="循环到第几小节结束"
              disabled={!loopOn}
              onChange={(event) => setLoopTo(Number(event.target.value))}
            >
              {Array.from({ length: totalBars }, (_, index) => index + 1).map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </label>

          <label className="follow-field">
            <span>音量</span>
            <input
              type="range"
              min={0}
              max={100}
              step={5}
              value={Math.round(volume * 100)}
              aria-label="节拍器音量"
              onChange={(event) => setVolume(Number(event.target.value) / 100)}
            />
            <b className="follow-volume">{volumeLabel(volume)}</b>
          </label>

          <span className="follow-clock" role="timer" aria-live="off">
            {clock(seconds)}
          </span>

          <button type="button" className="btn" onClick={finish} disabled={seconds === 0}>
            记录成绩
          </button>
        </div>

        {/* 键盘提示（v0.135.0）：手机上根本用不到，窄屏里藏起来 */}
        <p className="follow-keys">
          键盘：<kbd>空格</kbd> 开始 / 停 · <kbd>←</kbd> <kbd>→</kbd> 换一小节（只练某几小节时）
        </p>
      </div>

      {done ? (
        <div className="follow-done" role="status">
          {autoFinished && (
            <p className="follow-auto">这一次没圈段、弹到最后一小节，自动按整首收尾。</p>
          )}
          <p className="follow-done-text">
            记下了：{done.bpm} BPM
            {previousRef.current
              ? previousRef.current.bpm === done.bpm
                ? ` · 跟上次（${previousRef.current.date.slice(5)}）的 ${previousRef.current.bpm} BPM 持平`
                : done.bpm > previousRef.current.bpm
                  ? ` · 比上次（${previousRef.current.date.slice(5)}）的 ${previousRef.current.bpm} BPM 快了 ${done.bpm - previousRef.current.bpm}`
                  : ` · 比上次（${previousRef.current.date.slice(5)}）的 ${previousRef.current.bpm} BPM 慢了 ${previousRef.current.bpm - done.bpm}`
              : ""}
            {done.hardest
              ? ` · 这段最卡的是第 ${done.hardest.bar} 小节${degreeName(done.hardest.degree)}（${done.hardest.name}），点了 ${done.hardest.count} 次`
              : " · 这一段没有单独去练哪一小节"}
            {done.roundIndex > 1 && done.roundBefore !== null
              ? done.bpm === done.roundBefore
                ? ` · 第 ${done.roundIndex} 轮，跟上一轮（${done.roundBefore} BPM）持平`
                : done.bpm > done.roundBefore
                  ? ` · 第 ${done.roundIndex} 轮，比上一轮（${done.roundBefore} BPM）快 ${done.bpm - done.roundBefore}`
                  : ` · 第 ${done.roundIndex} 轮，比上一轮（${done.roundBefore} BPM）慢 ${done.roundBefore - done.bpm}`
              : ""}
          </p>
          {judgeTune !== null && (
            <BeatTuneWave
              date={judgeTune.date}
              bpm={judgeTune.bpm}
              beatIndex={Math.min(tuneBeat, judgeTune.offsets.length - 1)}
              beatCount={judgeTune.offsets.length}
              offsets={judgeTune.offsets}
              audio={judgeTune.audio}
              onBeatChange={setTuneBeat}
            />
          )}
          {(judgeBusy || judgeNote !== "") && (
            <p className="follow-judge" role="status">
              {judgeBusy ? "在算这一遍的落点…" : judgeNote}
            </p>
          )}
          <div className="follow-done-again-row">
            <button
              type="button"
              className="btn-quiet follow-done-again"
              onClick={() => restartAtBpm(done.bpm)}
              title="速度已经按这次记下的改好，按一下就从这个速度重新数预备拍"
            >
              按这次的 {done.bpm} BPM 再来一轮
            </button>
            <span className="follow-done-note">
              {holdSpeed
                ? "这一轮不加码：就在这个速度上练稳，想加速自己勾回「自动加速」。"
                : "不用再回上面改速度——按一下就从这个速度重新数拍，这一轮先不加码。"}
            </span>
          </div>
          {done.hardest ? (
            <div className="follow-done-actions">
              <button
                type="button"
                className="btn-quiet"
                onClick={() => saveHardestBar(done.hardest!)}
                disabled={savedSpots.includes(spotKey(done.hardest))}
              >
                {savedSpots.includes(spotKey(done.hardest))
                  ? "已存进「我的谱」"
                  : `把第 ${done.hardest.bar} 小节存成练习`}
              </button>
              <button
                type="button"
                className="btn-quiet"
                onClick={() => addHardestToPlan(done.hardest!)}
                disabled={planSpots.includes(spotKey(done.hardest))}
              >
                {planSpots.includes(spotKey(done.hardest)) ? "已加进今日计划" : "加进今日计划"}
              </button>
              <span className="follow-done-note">
                存成练习的会进「我的谱」（能单独试听、跟练、导出）；加进计划的会出现在
                「练习」页最上面，练完也算今天的量。
              </span>
            </div>
          ) : null}

          {/* 这一次点了不止一处（v0.111.0）：其余几处收在下面，按小节分组，一处一份按钮 */}
          {done.spots.length > 1 ? (
            <div className="follow-spots">
              <button
                type="button"
                className="follow-spots-toggle"
                aria-expanded={spotsOpen}
                onClick={() => setSpotsOpen((open) => !open)}
              >
                <span>这次还点了另外 {done.spots.length - 1} 处</span>
                <span className="follow-spots-go">{spotsOpen ? "收起" : "展开"}</span>
              </button>
              {spotsOpen ? (
                <ol className="follow-spot-list">
                  {done.spots.slice(1).map((spot) => (
                    <li key={spotKey(spot)} className="follow-spot">
                      <span className="follow-spot-where">
                        第 {spot.bar} 小节 · {degreeName(spot.degree)}（{spot.name}）
                      </span>
                      <span className="follow-spot-count">点了 {spot.count} 次</span>
                      {(spotTimes[spotKey(spot)] ?? 0) > 0 ? (
                        <span className="follow-spot-times">
                          单独练过 {spotTimes[spotKey(spot)]} 次
                        </span>
                      ) : null}
                      <button
                        type="button"
                        className="btn-quiet"
                        onClick={() => practiceSpot(spot)}
                        title="把这一小节单独反复练，不用再回上面点方块"
                      >
                        只练这一处
                      </button>
                      <button
                        type="button"
                        className="btn-quiet"
                        onClick={() => saveHardestBar(spot)}
                        disabled={savedSpots.includes(spotKey(spot))}
                      >
                        {savedSpots.includes(spotKey(spot)) ? "已存" : "存成练习"}
                      </button>
                      <button
                        type="button"
                        className="btn-quiet"
                        onClick={() => addHardestToPlan(spot)}
                        disabled={planSpots.includes(spotKey(spot))}
                      >
                        {planSpots.includes(spotKey(spot)) ? "已加进计划" : "加进计划"}
                      </button>
                    </li>
                  ))}
                </ol>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      <TabScore
        id={target.id}
        tab={target.tab}
        {...(candBeats && candBeats.length > 0 ? { marks: candBeats } : {})}
        markedBeat={beatCursor}
        {...(beatCursor === null
          ? {}
          : { tolerance: { bpm, ms: toleranceOfBeat(beatCursor) } })}
      />

      {/* 容差比例条（v0.216.0）：整首连弹这种运行时画的谱没有「每拍在哪」的数据，
          谱上那条带子画不出来，就单独给一条「一拍有多宽、容差占多少」的尺子 */}
      {running && beatCursor !== null && (
        <div className="follow-tol" data-follow-tol={toleranceOfBeat(beatCursor)}>
          <span className="follow-tol-label" aria-hidden="true">
            容差 ±{toleranceOfBeat(beatCursor)} 毫秒
          </span>
          <span className="follow-tol-track" aria-hidden="true">
            <span
              className="follow-tol-band"
              style={{
                left: `${50 - (toleranceOfBeat(beatCursor) / (60000 / Math.max(1, bpm))) * 50}%`,
                width: `${(toleranceOfBeat(beatCursor) / (60000 / Math.max(1, bpm))) * 100}%`,
              }}
            />
          </span>
        </div>
      )}

      {/*
        只圈一小节时，把那一小节单独放大一份（v0.130.0）。
        整条谱在跟练里常常要横向扫，眼睛跟不上；圈住的这一小节单独排一遍，看清该落哪根弦。
        `sliceTab` 按时值切，跨行的谱也只取这一段。
        v0.131.0：这块里加「试听这一小节」（不开节拍器）和「上一小节 / 下一小节」，
        翻的时候一只手就够，不用再去动上面两个下拉。
        v0.132.0：范围不再限死一小节——A-B 圈成 2–4 小节时这里就画整段，箭头把起止
        一起平移（3–5、4–6……）；试听时谱面上那条竖条按拍跟着走。
      */}
      {zoomTab ? (
        <div className="follow-zoom" data-zoom-bar={loopStart} data-zoom-width={loopWidth}>
          <div className="follow-zoom-head">
            <p className="follow-zoom-title">
              {loopWidth === 1
                ? `第 ${loopStart} 小节单独放大`
                : `第 ${loopStart}–${loopEnd} 小节（${loopWidth} 小节连着练）`}
              {zoomDegree ? ` · ${degreeName(zoomDegree.degree)}（${zoomDegree.name}）` : ""}
              {zoomRemembered ? (
                <span className="follow-zoom-note">
                  上次最卡：第 {zoomRemembered.bar} 小节
                  {zoomRemembered.degree > 0
                    ? `第 ${zoomRemembered.degree} 级（${zoomRemembered.name}）`
                    : "（调外音）"}
                  {zoomRemembered.count > 0 ? ` · 卡了 ${zoomRemembered.count} 次` : ""}
                </span>
              ) : null}
              {zoomSpotTimes > 0 ? (
                <span className="follow-zoom-note">这一段单独练过 {zoomSpotTimes} 次</span>
              ) : null}
            </p>
            <div className="follow-zoom-actions">
              <button
                type="button"
                className="btn-quiet"
                onClick={() => stepWindow(-1)}
                onPointerDown={() => startStepHold(-1)}
                onPointerUp={stopStepHold}
                onPointerLeave={stopStepHold}
                onPointerCancel={stopStepHold}
                disabled={loopStart <= 1}
                aria-label={`上一小节：第 ${Math.max(1, loopStart - 1)} 小节`}
              >
                ← 上一小节
              </button>
              <button
                type="button"
                className="btn-quiet"
                onClick={auditionBar}
                aria-label={loopWidth === 1 ? `只放第 ${loopStart} 小节` : `放第 ${loopStart}–${loopEnd} 小节`}
              >
                {loopWidth === 1 ? "试听这一小节" : "试听这一段"}
              </button>
              <button
                type="button"
                className="btn-quiet"
                onClick={() => stepWindow(1)}
                onPointerDown={() => startStepHold(1)}
                onPointerUp={stopStepHold}
                onPointerLeave={stopStepHold}
                onPointerCancel={stopStepHold}
                disabled={loopEnd >= totalBars}
                aria-label={`下一小节：第 ${Math.min(totalBars, loopEnd + 1)} 小节`}
              >
                下一小节 →
              </button>
            </div>
          </div>
          {auditionNotes.length > 0 ? (
            <p className="follow-zoom-now" role="status">
              正在响：
              {auditionNotes.map((note) => (
                <span key={`${note.s}-${note.f}`} className="follow-zoom-note-chip">
                  {note.label}
                </span>
              ))}
            </p>
          ) : null}
          <TabScore
            id={`${target.id}-bar-${loopStart}-${loopWidth}`}
            tab={zoomTab}
            fluid
            beat={auditionBeat}
          />
        </div>
      ) : null}

      <p className="follow-hint">
        先跟着节拍器把这一遍弹稳；稳不住就按「停止」，把速度退回去再练。
        「记录成绩」只记当前速度，不判分——判断稳不稳的还是你的耳朵。拍号跟着练习走（
        {METERS.find((item) => item.id === meter)?.label ?? meter}）。
      </p>
    </section>
  );
}
