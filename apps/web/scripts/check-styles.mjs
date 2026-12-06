// 移动端样式的静态检查：只保证「规则在」，不保证渲染出来的像素。
// 真实设备的表现仍要人眼看着，但规则被删/被覆盖时这里会红。
import { readFileSync } from "node:fs";

const CSS_PATH = new URL("../src/styles.css", import.meta.url);
const NARROW_MAX = 720;
const TAP_MIN = 40;
const IOS_NO_ZOOM_FONT = 16;

const css = readFileSync(CSS_PATH, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

/** 递归解析出所有规则（含 @media 内的），按源码顺序返回。 */
function parseRules(src, media = "") {
  const rules = [];
  let i = 0;
  while (i < src.length) {
    const open = src.indexOf("{", i);
    if (open < 0) break;
    const selector = src.slice(i, open).trim();
    let depth = 1;
    let j = open + 1;
    while (j < src.length && depth > 0) {
      if (src[j] === "{") depth++;
      else if (src[j] === "}") depth--;
      j++;
    }
    const body = src.slice(open + 1, j - 1);
    if (selector.startsWith("@media")) {
      rules.push(...parseRules(body, selector));
    } else if (!selector.startsWith("@")) {
      const decls = new Map();
      for (const part of body.split(";")) {
        const idx = part.indexOf(":");
        if (idx < 0) continue;
        decls.set(part.slice(0, idx).trim(), part.slice(idx + 1).trim());
      }
      rules.push({ selector, decls, media });
    }
    i = j;
  }
  return rules;
}

const rules = parseRules(css);

const mediaMax = (media) => {
  const m = /max-width:\s*(\d+)px/.exec(media || "");
  return m ? Number(m[1]) : Infinity;
};

const selectorsOf = (rule) => rule.selector.split(",").map((s) => s.trim());

/**
 * 合并某选择器在「窄屏（≤720px）」下的有效声明：先基础规则，再窄屏媒体块，
 * 后出现的覆盖前面的，跟浏览器层叠顺序一致。
 */
function narrowDecls(selector) {
  const merged = new Map();
  for (const rule of rules) {
    if (!selectorsOf(rule).includes(selector)) continue;
    // 没有媒体查询的规则始终生效；只在 max-width > 720 的块里才跳过
    if (rule.media && mediaMax(rule.media) > NARROW_MAX) continue;
    for (const [prop, value] of rule.decls) merged.set(prop, value);
  }
  return merged;
}

/**
 * 跟 `narrowDecls` 一样合并，但**不跳过** max-width > 720 的媒体块。
 * 手机上才出现的东西（底部「更多」面板 ≤900px 才显示）用这个查。
 */
function anyDecls(selector) {
  const merged = new Map();
  for (const rule of rules) {
    if (!selectorsOf(rule).includes(selector)) continue;
    for (const [prop, value] of rule.decls) merged.set(prop, value);
  }
  return merged;
}

const px = (value) => {
  const m = /^(-?\d+(?:\.\d+)?)px$/.exec(String(value ?? "").trim());
  return m ? Number(m[1]) : null;
};

const failures = [];
let checked = 0;

function expect(label, ok, detail) {
  checked++;
  if (ok) {
    console.log(`✔ ${label}`);
  } else {
    console.log(`✖ ${label} — ${detail}`);
    failures.push(label);
  }
}

// 1. 点按目标 ≥ 40px（窄屏也不能被媒体查询压小）
for (const selector of [".fb-cell", ".btn", ".tab", ".toolbar select", ".note-btn", ".settings-row", ".mode-switch .chip", ".settings-row select"]) {
  const decls = narrowDecls(selector);
  const minHeight = px(decls.get("min-height"));
  expect(
    `${selector} 最小高度 ≥ ${TAP_MIN}px`,
    minHeight !== null && minHeight >= TAP_MIN,
    `窄屏下 min-height = ${decls.get("min-height") ?? "未设置"}`,
  );
}

// 2. 指板格子的最小宽度同样 ≥ 40px
{
  const decls = narrowDecls(".fb-cell");
  const minWidth = px(decls.get("min-width"));
  expect(
    `.fb-cell 最小宽度 ≥ ${TAP_MIN}px`,
    minWidth !== null && minWidth >= TAP_MIN,
    `窄屏下 min-width = ${decls.get("min-width") ?? "未设置"}`,
  );
}

// 3. 音点是圆形、尺寸足够看清（30px 直径，里面可能放两行字）
{
  const dot = narrowDecls(".fb-dot");
  const w = px(dot.get("width"));
  const h = px(dot.get("height"));
  expect(
    ".fb-dot 是 30px 左右的圆形音点",
    w !== null && w >= 26 && h !== null && h >= 26 && dot.get("border-radius") === "50%",
    `width = ${dot.get("width")}, height = ${dot.get("height")}, border-radius = ${dot.get("border-radius")}`,
  );
}

// 4. 弦名列在滚动容器外面（结构性，不靠 sticky）：.fb-labels 不参与横向滚动
{
  const labels = narrowDecls(".fb-labels");
  const scroll = narrowDecls(".fb-scroll");
  expect(
    ".fb-labels 固定宽度且不收缩",
    labels.get("flex") === "0 0 auto" && px(labels.get("width")) !== null,
    `flex = ${labels.get("flex")}, width = ${labels.get("width")}`,
  );
  expect(
    ".fb-scroll 才是横向滚动容器",
    scroll.get("overflow-x") === "auto",
    `overflow-x = ${scroll.get("overflow-x")}`,
  );
}

// 5. iOS Safari：表单控件字号 ≥ 16px，否则聚焦会放大页面
for (const selector of ["select", "input", "textarea"]) {
  const decls = narrowDecls(selector);
  const size = px(decls.get("font-size"));
  expect(
    `${selector} 窄屏字号 ≥ ${IOS_NO_ZOOM_FONT}px（避免 iOS 聚焦缩放）`,
    size !== null && size >= IOS_NO_ZOOM_FONT,
    `窄屏下 font-size = ${decls.get("font-size") ?? "未设置（继承）"}`,
  );
}

// 6. CAGED 形状按钮：宽度不能随「第 9 品 / 第 10 品」变化，否则切换时会跳
{
  const tab = narrowDecls(".caged-tab");
  const width = px(tab.get("min-width"));
  expect(
    ".caged-tab 固定最小宽度（切形状时不因位数变宽而跳动）",
    width !== null && width >= 70,
    `min-width = ${tab.get("min-width") ?? "未设置"}`,
  );
  expect(
    ".caged-tab 使用等宽数字（tabular-nums）",
    tab.get("font-variant-numeric") === "tabular-nums",
    `font-variant-numeric = ${tab.get("font-variant-numeric") ?? "未设置"}`,
  );
  expect(
    ".caged-tab 不换行（white-space: nowrap）",
    tab.get("white-space") === "nowrap",
    `white-space = ${tab.get("white-space") ?? "未设置"}`,
  );
}

// 7. 乐理挑战的答题弹层要够宽：7–9 品的指板宽度约 414–522px
{
  const player = narrowDecls(".quiz.theory-player");
  const width = px(player.get("max-width"));
  expect(
    ".quiz.theory-player 比普通弹窗宽（≥ 700px，7 品指板不出现横向滚动）",
    width !== null && width >= 700,
    `max-width = ${player.get("max-width") ?? "未设置"}`,
  );
}

// 8. 关卡下拉的章节必须来自数据：写死 [1,2,3,4] 会让新增章节的关卡静默消失
{
  const game = readFileSync(new URL("../src/pages/Game.tsx", import.meta.url), "utf8");
  expect(
    "关卡下拉用 CHAPTERS（章节号不写死）",
    game.includes("{CHAPTERS.map("),
    "Game.tsx 里没有用 CHAPTERS 遍历章节",
  );
}

// 9. 节奏格：十六分音符一小节 16 格，窄屏必须能横向滚动，格子不能被压成一条线
{
  const strip = narrowDecls(".rhythm-strip");
  const slot = narrowDecls(".rhythm-slot");
  const minWidth = px(slot.get("min-width"));
  expect(
    ".rhythm-strip 横向滚动（16 分音符一小节 16 格，窄屏放不下）",
    strip.get("overflow-x") === "auto",
    `overflow-x = ${strip.get("overflow-x") ?? "未设置"}`,
  );
  expect(
    ".rhythm-slot 最小宽度 ≥ 32px（数拍词 + 扫弦箭头要放得下）",
    minWidth !== null && minWidth >= 32,
    `min-width = ${slot.get("min-width") ?? "未设置"}`,
  );
}

// 10. 节拍器的拍点要看得出来：非零尺寸 + 圆形 + 有「正在响」的状态样式
{
  const dot = narrowDecls(".metro-dot");
  const w = px(dot.get("width"));
  const on = narrowDecls(".metro-dot.on");
  expect(
    ".metro-dot 是可见的圆点（≥ 8px）",
    w !== null && w >= 8 && dot.get("border-radius") === "50%",
    `width = ${dot.get("width")}, border-radius = ${dot.get("border-radius")}`,
  );
  expect(
    ".metro-dot.on 有高亮状态（否则节拍器没有视觉反馈）",
    (on.get("background") ?? "") !== "",
    `background = ${on.get("background") ?? "未设置"}`,
  );
}

// 11. 乐理课时数：12 节（第 12 节是时值）
{
  const theory = readFileSync(new URL("../src/pages/Theory.tsx", import.meta.url), "utf8");
  const lessonNos = [...theory.matchAll(/className="lesson-no">(\d+)</g)].map((m) => Number(m[1]));
  expect(
    "乐理页有 12 节课，编号连续",
    lessonNos.length === 12 && lessonNos.every((n, i) => n === i + 1),
    `找到的编号：${lessonNos.join(", ") || "无"}`,
  );
}

// 12. 练习页：窄屏下七个 Tab 要能换行，计时器和控件不能被压扁
{
  const tabs = narrowDecls(".tabs");
  expect(
    ".tabs 窄屏换行（七个 Tab 一行放不下）",
    tabs.get("flex-wrap") === "wrap",
    `flex-wrap = ${tabs.get("flex-wrap") ?? "未设置"}`,
  );

  const field = narrowDecls(".practice-field select");
  const minHeight = px(field.get("min-height"));
  expect(
    ".practice-field select 最小高度 ≥ 40px",
    minHeight !== null && minHeight >= 40,
    `min-height = ${field.get("min-height") ?? "未设置"}`,
  );

  const timer = narrowDecls(".pb-timer");
  expect(
    ".pb-timer 用等宽数字（计时跳秒时不左右抖）",
    timer.get("font-variant-numeric") === "tabular-nums",
    `font-variant-numeric = ${timer.get("font-variant-numeric") ?? "未设置"}`,
  );

  const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
  expect(
    "练习页挂进了导航（TABS + 渲染）",
    app.includes('{ id: "practice"') && app.includes("<Practice />"),
    "App.tsx 里没找到 practice 标签或页面",
  );
}

// 13. 六线谱：桌面端不横滑（靠换行），只有手机才允许
{
  const scroll = narrowDecls(".tab-scroll");
  const wide = rules.find(
    (rule) => !rule.media && selectorsOf(rule).includes(".tab-scroll"),
  );
  const fret = narrowDecls(".tab-fret");
  const string = narrowDecls(".tab-string");
  const size = px(fret.get("font-size"));
  expect(
    ".tab-scroll 桌面端不滚动（放开滚动条）",
    (wide?.decls.get("overflow") ?? "") === "visible",
    `overflow = ${wide?.decls.get("overflow") ?? "未设置"}`,
  );
  expect(
    ".tab-scroll 手机端才允许横滑",
    scroll.get("overflow-x") === "auto",
    `窄屏 overflow-x = ${scroll.get("overflow-x") ?? "未设置"}`,
  );
  expect(
    ".tab-fret 字号 ≥ 12px（品数字要看得清）",
    size !== null && size >= 12,
    `font-size = ${fret.get("font-size") ?? "未设置"}`,
  );
  expect(
    ".tab-string 有描边色（弦线不能透明）",
    (string.get("stroke") ?? "") !== "",
    `stroke = ${string.get("stroke") ?? "未设置"}`,
  );
}

// 14. 阶段条：六个阶段的按钮要够大、能横向滚动
{
  const btn = narrowDecls(".stage-btn");
  const track = narrowDecls(".stage-track");
  const height = px(btn.get("min-height"));
  expect(
    ".stage-btn 最小高度 ≥ 44px",
    height !== null && height >= 44,
    `min-height = ${btn.get("min-height") ?? "未设置"}`,
  );
  expect(
    ".stage-track 横向滚动（六个阶段放不下一行）",
    track.get("overflow-x") === "auto",
    `overflow-x = ${track.get("overflow-x") ?? "未设置"}`,
  );
  expect(
    ".stage-btn.on 有选中样式",
    (narrowDecls(".stage-btn.on").get("border-color") ?? "") !== "",
    "选中态没有视觉区别",
  );
}

// 15. 顶部导航：七个 Tab 必须能换行，按钮不折字
{
  const tabs = narrowDecls(".tabs");
  const tab = narrowDecls(".tab");
  expect(
    ".tabs 允许换行（七个 Tab 一行放不下时不要溢出）",
    tabs.get("flex-wrap") === "wrap",
    `flex-wrap = ${tabs.get("flex-wrap") ?? "未设置"}`,
  );
  expect(
    ".tab 不折字（white-space: nowrap）",
    tab.get("white-space") === "nowrap",
    `white-space = ${tab.get("white-space") ?? "未设置"}`,
  );
}

// 16. 时值：符干、符梁、符尾都要有颜色，不能不可见
{
  const stem = narrowDecls(".tab-stem");
  const beam = narrowDecls(".tab-beam");
  const flag = narrowDecls(".tab-flag");
  expect(
    ".tab-stem / .tab-beam 有描边色",
    (stem.get("stroke") ?? "") !== "" && (beam.get("stroke") ?? "") !== "",
    "符干或符梁没有描边色",
  );
  expect(
    ".tab-flag 有描边色（独立八分音符的符尾）",
    (flag.get("stroke") ?? "") !== "",
    `stroke = ${flag.get("stroke") ?? "未设置"}`,
  );
  expect(
    "谱面不再有单独的节奏轨横线",
    !readFileSync(new URL("../src/styles.css", import.meta.url), "utf8").includes(
      ".tab-rhythm-line",
    ),
    "styles.css 里还留着 .tab-rhythm-line",
  );
}

// 17. 节奏专项：难度标签与数拍词
{
  const badge = narrowDecls(".level-badge");
  expect(
    ".level-badge 不折行（难度标签）",
    badge.get("white-space") === "nowrap",
    `white-space = ${badge.get("white-space") ?? "未设置"}`,
  );
  const count = narrowDecls(".rhythm-count b");
  expect(
    ".rhythm-count b 用等宽字体（数拍词要对齐）",
    (count.get("font-family") ?? "").includes("monospace"),
    `font-family = ${count.get("font-family") ?? "未设置"}`,
  );
  const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
  expect(
    "节奏页挂进了导航",
    app.includes('{ id: "rhythm"') && app.includes("<Rhythm />"),
    "App.tsx 里没有 rhythm 标签或页面",
  );
}

// 18. 试听：点亮的弦要看得出，两个按钮横排
{
  const on = narrowDecls(".chord-string.on");
  const audition = narrowDecls(".chord-audition");
  const width = Number(String(on.get("stroke-width") ?? "").replace("px", ""));
  expect(
    ".chord-string.on 有高亮（试听时点亮正在响的弦）",
    (on.get("stroke") ?? "") !== "" && Number.isFinite(width) && width >= 2,
    `stroke = ${on.get("stroke") ?? "未设置"}, stroke-width = ${on.get("stroke-width") ?? "未设置"}`,
  );
  expect(
    ".chord-audition 是横排按钮组",
    audition.get("display") === "flex",
    `display = ${audition.get("display") ?? "未设置"}`,
  );
}

// 18b. 和弦转换：当前和弦要一眼看得见，进度条要撑满
{
  const now = narrowDecls(".cd-now");
  const size = Number(String(now.get("font-size") ?? "").replace("px", ""));
  expect(
    ".cd-now 是整块里最大的字（≥ 36px）",
    Number.isFinite(size) && size >= 36,
    `font-size = ${now.get("font-size") ?? "未设置"}`,
  );
  const bar = narrowDecls(".cd-bar span");
  expect(
    ".cd-bar span 用强调色画进度",
    (bar.get("background") ?? "").includes("var(--accent)") && bar.get("display") === "block",
    `background = ${bar.get("background") ?? "未设置"}`,
  );
}

// 18c. 乐理课末尾的「练一练」按钮：点得着（≥ 40px），跳过去要有反馈（.flash 动画）
{
  const go = narrowDecls(".lesson-go");
  const height = Number(String(go.get("min-height") ?? "").replace("px", ""));
  expect(
    ".lesson-go 的点击高度不小于 40px",
    Number.isFinite(height) && height >= 40,
    `min-height = ${go.get("min-height") ?? "未设置"}`,
  );
  expect(
    ".flash 是动画（跳过去时闪一下边框）",
    css.includes(".flash {") && css.includes("@keyframes flash-ring"),
    css.includes("@keyframes flash-ring") ? "有 flash-ring" : "缺 @keyframes flash-ring",
  );
}

// 19. 朗读谱：X 要比品数更醒目
{
  const x = narrowDecls(".tab-fret.rhythm");
  const size = Number(String(x.get("font-size") ?? "").replace("px", ""));
  expect(
    ".tab-fret.rhythm 字号 ≥ 15px（朗读时一眼认出 X）",
    Number.isFinite(size) && size >= 15,
    `font-size = ${x.get("font-size") ?? "未设置"}`,
  );
}

// 20. 切音点：箭头上面那一点要看得出
{
  const mute = narrowDecls(".tab-mute");
  const size = Number(String(mute.get("font-size") ?? "").replace("px", ""));
  expect(
    ".tab-mute 有颜色且字号 ≥ 12px（切音点）",
    (mute.get("fill") ?? "") !== "" && Number.isFinite(size) && size >= 12,
    `fill = ${mute.get("fill") ?? "未设置"}, font-size = ${mute.get("font-size") ?? "未设置"}`,
  );
}

// 21. 附点与休止：都要看得出是"另一个东西"，不能和音符一个样
{
  const dot = narrowDecls(".tab-dot");
  const dotSize = Number(String(dot.get("font-size") ?? "").replace("px", ""));
  expect(
    ".tab-dot 有颜色且比音符大（附点）",
    (dot.get("fill") ?? "") !== "" && Number.isFinite(dotSize) && dotSize >= 14,
    `fill = ${dot.get("fill") ?? "未设置"}, font-size = ${dot.get("font-size") ?? "未设置"}`,
  );

  const rest = narrowDecls(".tab-rest");
  expect(
    ".tab-rest 有填充也有描边（休止符）",
    (rest.get("fill") ?? "") !== "" && (rest.get("stroke") ?? "") !== "",
    `fill = ${rest.get("fill") ?? "未设置"}, stroke = ${rest.get("stroke") ?? "未设置"}`,
  );
  // 折线画的休止符（四分、八分）不能填充，填了就是一块实心波浪
  const restLine = narrowDecls(".tab-rest-line");
  expect(
    ".tab-rest-line 只描边不填充（四分/八分休止符的折线）",
    restLine.get("fill") === "none" && (restLine.get("stroke") ?? "") !== "",
    `fill = ${restLine.get("fill") ?? "未设置"}, stroke = ${restLine.get("stroke") ?? "未设置"}`,
  );

  // 三连音的「3」和括号：太小就看不见，等于没标
  const tuplet = narrowDecls(".tab-tuplet");
  const tupletSize = Number(String(tuplet.get("font-size") ?? "").replace("px", ""));
  expect(
    ".tab-tuplet 有颜色且不小于 12px（三连音的数字）",
    (tuplet.get("fill") ?? "") !== "" && Number.isFinite(tupletSize) && tupletSize >= 12,
    `fill = ${tuplet.get("fill") ?? "未设置"}, font-size = ${tuplet.get("font-size") ?? "未设置"}`,
  );
  const bracket = narrowDecls(".tab-tuplet-bracket");
  expect(
    ".tab-tuplet-bracket 有描边（四分三连音的括号）",
    (bracket.get("stroke") ?? "") !== "",
    `stroke = ${bracket.get("stroke") ?? "未设置"}`,
  );

  // 每拍之间的分割线：要是虚线、要比小节线淡，不然整张谱会像表格
  const beatLine = narrowDecls(".tab-beat-line");
  expect(
    ".tab-beat-line 有描边而且是虚线（拍与拍的分割线）",
    (beatLine.get("stroke") ?? "") !== "" && (beatLine.get("stroke-dasharray") ?? "") !== "",
    `stroke = ${beatLine.get("stroke") ?? "未设置"}, dasharray = ${beatLine.get("stroke-dasharray") ?? "未设置"}`,
  );

  // 今日三条：进度条与「已练 N/M」得排在标题右边，不能把标题挤下去
  const todayBox = narrowDecls(".today-box");
  expect(
    ".today-box 有边框和底色（今日三条）",
    (todayBox.get("border") ?? "") !== "" && (todayBox.get("background") ?? "") !== "",
    `border = ${todayBox.get("border") ?? "未设置"}, background = ${todayBox.get("background") ?? "未设置"}`,
  );
  const blockMeter = narrowDecls(".block-meter");
  expect(
    ".block-meter 靠右显示（每块的完成度）",
    blockMeter.get("margin-left") === "auto",
    `margin-left = ${blockMeter.get("margin-left") ?? "未设置"}`,
  );

  // 我的谱：输入框要能和卡片区分开，预览里的谱不能溢出去
  const myInput = narrowDecls(".my-input");
  expect(
    ".my-input 有边框、等宽字体（粘谱用的输入框）",
    (myInput.get("border") ?? "") !== "" &&
      (myInput.get("font-family") ?? "").includes("monospace"),
    `border = ${myInput.get("border") ?? "未设置"}, font-family = ${myInput.get("font-family") ?? "未设置"}`,
  );
  const previewImage = narrowDecls(".alpha-preview img.tab-score");
  expect(
    "预览里的谱和内置谱同一个尺寸上限（600，不撑破卡片）",
    previewImage.get("max-width") === "600px" && previewImage.get("height") === "auto",
    `max-width = ${previewImage.get("max-width") ?? "未设置"}, height = ${previewImage.get("height") ?? "未设置"}`,
  );
  expect(
    "预览区和内置谱用同一个 .tab-score 尺寸（600 上限）",
    (narrowDecls(".tab-score").get("max-width") ?? "") === "600px",
    `.tab-score max-width = ${narrowDecls(".tab-score").get("max-width") ?? "未设置"}`,
  );

  // 统计页「节奏与伴奏」的分组进度条：名字、条、计数三列对齐
  const group = narrowDecls(".stat-group");
  expect(
    ".stat-group 是三列网格（名字 / 进度条 / 计数）",
    (group.get("display") ?? "") === "grid" &&
      (group.get("grid-template-columns") ?? "").split(/\s+/).length === 3,
    `display = ${group.get("display") ?? "未设置"}, columns = ${group.get("grid-template-columns") ?? "未设置"}`,
  );
  const groupBar = narrowDecls(".stat-group .practice-progress");
  expect(
    "统计页分组进度条不吃掉行距（margin 归零）",
    (groupBar.get("margin-bottom") ?? "") === "0",
    `margin-bottom = ${groupBar.get("margin-bottom") ?? "未设置"}`,
  );

  // 节奏页搜索框：能看清边界（有边框与底色）
  const searchInput = narrowDecls(".rhythm-search input");
  expect(
    "节奏页搜索框有边框和底色（不是一条裸线）",
    Boolean(searchInput.get("border")) && Boolean(searchInput.get("background")),
    `border = ${searchInput.get("border") ?? "未设置"}, background = ${searchInput.get("background") ?? "未设置"}`,
  );
  const emptyNote = narrowDecls(".rhythm-empty");
  expect(
    "搜不到的提示用弱化色，不抢卡片",
    (emptyNote.get("color") ?? "") === "#6e7681",
    `color = ${emptyNote.get("color") ?? "未设置"}`,
  );

  // 手机上跟练与我的谱编辑器改成整屏面板（窄屏媒体查询里）
  const narrowBlock = (selector) => {
    const index = css.indexOf(selector);
    if (index < 0) return "";
    const open = css.indexOf("{", index);
    const close = css.indexOf("}", open);
    return open < 0 || close < 0 ? "" : css.slice(open + 1, close);
  };
  const followNarrow = narrowBlock(".follow {\n    position: fixed");
  expect(
    "窄屏下跟练是整屏面板（fixed + 贴边）",
    followNarrow.includes("inset: 0") && followNarrow.includes("position: fixed"),
    "没找到 @media (max-width: 900px) 里 .follow 的 fixed/inset",
  );
  const editorNarrow = narrowBlock(".my-scores.editing .my-editor {\n    position: fixed");
  expect(
    "窄屏下编辑我的谱是整屏面板（fixed + 贴边）",
    editorNarrow.includes("inset: 0") && editorNarrow.includes("position: fixed"),
    "没找到 @media (max-width: 900px) 里 .my-scores.editing .my-editor 的 fixed/inset",
  );

  // 新版本提示：贴底固定，不随页面滚走
  const toast = narrowDecls(".update-toast");
  expect(
    "新版本提示固定在底部（position: fixed + bottom）",
    (toast.get("position") ?? "") === "fixed" && Boolean(toast.get("bottom")),
    `position = ${toast.get("position") ?? "未设置"}, bottom = ${toast.get("bottom") ?? "未设置"}`,
  );
  const toastButton = narrowDecls(".update-toast-refresh");
  expect(
    "新版本提示的「刷新」按钮是主按钮（有底色）",
    Boolean(toastButton.get("background")),
    `background = ${toastButton.get("background") ?? "未设置"}`,
  );

  // 撤销提示（v0.52.0）：贴底固定，「撤销」按钮手指点得到
  const undoToast = narrowDecls(".undo-toast");
  expect(
    "撤销提示固定在底部（position: fixed + bottom）",
    (undoToast.get("position") ?? "") === "fixed" && Boolean(undoToast.get("bottom")),
    `position = ${undoToast.get("position") ?? "未设置"}, bottom = ${undoToast.get("bottom") ?? "未设置"}`,
  );
  const undoButton = narrowDecls(".undo-toast-btn");
  expect(
    "撤销按钮高 40px、不折行",
    (undoButton.get("min-height") ?? "") === "40px" &&
      (undoButton.get("white-space") ?? "") === "nowrap",
    `min-height = ${undoButton.get("min-height") ?? "未设置"}, white-space = ${undoButton.get("white-space") ?? "未设置"}`,
  );

  // 先不练的（v0.55.0）：一行三格（名字 / 回来的日子 / 恢复），名字长了省略
  const pauseItem = narrowDecls(".pause-item");
  const pauseCols = pauseItem.get("grid-template-columns") ?? "";
  expect(
    "压后条目是一行三格（名字、日子、恢复）",
    (pauseItem.get("display") ?? "") === "grid" &&
      pauseCols.startsWith("minmax(0, 1fr)") &&
      pauseCols.endsWith("auto auto"),
    `display = ${pauseItem.get("display") ?? "未设置"}, columns = ${pauseCols || "未设置"}`,
  );
  const pauseName = narrowDecls(".pause-name");
  expect(
    "压后条目的名字长了省略，不把「恢复」挤出去",
    (pauseName.get("min-width") ?? "") === "0" &&
      (pauseName.get("text-overflow") ?? "") === "ellipsis",
    `min-width = ${pauseName.get("min-width") ?? "未设置"}, text-overflow = ${pauseName.get("text-overflow") ?? "未设置"}`,
  );

  // 乐理目录：12 节排成可换行的网格；手机上看单节时其余要收起来
  const tocList = narrowDecls(".lesson-toc-list");
  expect(
    "乐理目录是会自动换行的网格",
    (tocList.get("display") ?? "") === "grid" &&
      (tocList.get("grid-template-columns") ?? "").includes("auto-fill"),
    `display = ${tocList.get("display") ?? "未设置"}, columns = ${tocList.get("grid-template-columns") ?? "未设置"}`,
  );
  const hiddenLesson = narrowDecls(".theory .lesson[hidden]");
  expect(
    "手机上看单节时其余小节收起来",
    (hiddenLesson.get("display") ?? "") === "none",
    `display = ${hiddenLesson.get("display") ?? "未设置"}`,
  );

  // 统计页热力图：一列一周、一行一天；五档深浅各不相同；手机格子更小
  const heatGrid = narrowDecls(".heat-grid");
  expect(
    "热力图是一列一周的七行网格",
    (heatGrid.get("display") ?? "") === "grid" &&
      (heatGrid.get("grid-template-rows") ?? "").includes("repeat(7") &&
      (heatGrid.get("grid-auto-flow") ?? "") === "column",
    `display = ${heatGrid.get("display") ?? "未设置"}, rows = ${heatGrid.get("grid-template-rows") ?? "未设置"}`,
  );
  const heatLevels = [1, 2, 3, 4].map((level) => narrowDecls(`.heat-cell.lv${level}`).get("background") ?? "");
  expect(
    "热力图五档颜色由浅到深",
    heatLevels.every((color) => color.startsWith("rgba(232, 176, 75")) &&
      new Set(heatLevels).size === 4,
    heatLevels.join(" / "),
  );
  const heatNarrow = narrowDecls(".heat");
  expect(
    "手机上热力图的格子更小",
    px(heatNarrow.get("--heat-cell")) !== null && px(heatNarrow.get("--heat-cell")) < 13,
    `--heat-cell = ${heatNarrow.get("--heat-cell") ?? "未设置"}`,
  );

  // 本周目标：进度条是细长圆角，填充条是强调色
  const goalBar = narrowDecls(".goal-bar");
  const goalFill = narrowDecls(".goal-bar span");
  expect(
    "本周目标的进度条是细长圆角",
    px(goalBar.get("height")) !== null && px(goalBar.get("height")) <= 10 && /999px|50%/.test(goalBar.get("border-radius") ?? ""),
    `height=${goalBar.get("height") ?? "未设置"} radius=${goalBar.get("border-radius") ?? "未设置"}`,
  );
  expect(
    "本周目标的填充条是强调色",
    goalFill.get("display") === "block" && (goalFill.get("background") ?? "").includes("var(--accent)"),
    `display=${goalFill.get("display") ?? "未设置"} background=${goalFill.get("background") ?? "未设置"}`,
  );
  const goalStreak = narrowDecls(".goal-streak");
  expect(
    "「连续 N 周达成」是圆角小标签，不抢进度条的视线",
    /999px|50%/.test(goalStreak.get("border-radius") ?? "") && (px(goalStreak.get("font-size")) ?? 99) <= 12,
    `radius=${goalStreak.get("border-radius") ?? "未设置"} size=${goalStreak.get("font-size") ?? "未设置"}`,
  );

  // 练习页顶部那条：比统计页的更细，一行放得下「本周 x / y 分钟」+ 进度 + 「还差 z 分钟」
  const weekGoal = narrowDecls(".week-goal");
  const weekFill = narrowDecls(".week-goal-bar span");
  expect(
    "练习页的本周目标是一行三格",
    (weekGoal.get("display") ?? "") === "grid" && (weekGoal.get("grid-template-columns") ?? "").startsWith("auto "),
    `display=${weekGoal.get("display") ?? "未设置"} columns=${weekGoal.get("grid-template-columns") ?? "未设置"}`,
  );
  expect(
    "练习页的本周目标进度条更细",
    px(narrowDecls(".week-goal-bar").get("height")) !== null &&
      px(narrowDecls(".week-goal-bar").get("height")) <= 8 &&
      (weekFill.get("background") ?? "").includes("var(--accent)"),
    `height=${narrowDecls(".week-goal-bar").get("height") ?? "未设置"}`,
  );

  // 调音器：指针是按音分百分比定位的，轨道得能当定位基准；六根弦的按钮要够手指点
  const needle = narrowDecls(".tuner-needle");
  expect(
    "调音器的指针浮在轨道上（按音分定位）",
    (needle.get("position") ?? "") === "absolute" && needle.get("left") === undefined,
    `position=${needle.get("position") ?? "未设置"} left=${needle.get("left") ?? "(运行时给)"}`,
  );
  expect(
    "调音器的轨道是定位容器",
    (narrowDecls(".tuner-track").get("position") ?? "") === "relative",
    `position=${narrowDecls(".tuner-track").get("position") ?? "未设置"}`,
  );
  const tunerString = narrowDecls(".tuner-string");
  expect(
    "调音器六根弦的按钮不小于 40 高",
    (px(tunerString.get("min-height")) ?? 0) >= 40,
    `min-height=${tunerString.get("min-height") ?? "未设置"}`,
  );

  // 扒谱页：四节课是网格卡片，练习的四个选项要够手指点
  const earLessons = narrowDecls(".ear-lessons");
  expect(
    "扒谱页的课程是网格排列",
    (earLessons.get("display") ?? "") === "grid",
    `display=${earLessons.get("display") ?? "未设置"}`,
  );
  const earOption = narrowDecls(".ear-option");
  expect(
    "扒谱练习的选项不小于 44 高（手指点得准）",
    (px(earOption.get("min-height")) ?? 0) >= 44,
    `min-height=${earOption.get("min-height") ?? "未设置"}`,
  );
  const earPractice = narrowDecls(".ear-practice");
  expect(
    "扒谱练习区有底色，和课程卡片分得开",
    (earPractice.get("background") ?? "").includes("var(--panel-2)"),
    `background=${earPractice.get("background") ?? "未设置"}`,
  );
  expect(
    "手机上收起的课真的不占位置",
    (narrowDecls(".ear-lesson-body[hidden]").get("display") ?? "") === "none",
    `display=${narrowDecls(".ear-lesson-body[hidden]").get("display") ?? "未设置"}`,
  );

  // 听和弦（v0.76.0）
  const clName = narrowDecls(".cl-name");
  expect(
    "听和弦认出来的和弦名是大字（一眼看到）",
    (px(clName.get("font-size")) ?? 0) >= 28,
    `font-size=${clName.get("font-size") ?? "未设置"}`,
  );
  // v0.82.0：缺了哪个音要显眼（强调色），不能和「多出来的音」一样灰
  const clMissing = narrowDecls(".cl-missing b");
  expect(
    "听和弦「少了哪个音」用强调色，不和次要说明混在一起",
    (clMissing.get("color") ?? "").includes("var(--accent)"),
    `color=${clMissing.get("color") ?? "未设置"}`,
  );
  const clBar = narrowDecls(".cl-progress");
  expect(
    "听和弦的进度是细长圆角条",
    (px(clBar.get("height")) ?? 99) <= 10 && (clBar.get("border-radius") ?? "").includes("999px"),
    `height=${clBar.get("height") ?? "未设置"}`,
  );
  const clFill = narrowDecls(".cl-progress > span");
  expect(
    "听和弦的进度填充是强调色",
    (clFill.get("background") ?? "").includes("var(--accent)"),
    `background=${clFill.get("background") ?? "未设置"}`,
  );
  // v0.85.0：一段扫弦切出来的和弦，一行三段（名字 / 时间 / 性质），不能挤成一坨
  const seqItem = narrowDecls(".cl-seq-item");
  const seqCols = seqItem.get("grid-template-columns") ?? "";
  expect(
    "听和弦切出来的每一段是「名字 / 时间 / 性质」三格",
    (seqItem.get("display") ?? "") === "grid" && seqCols.includes("1fr") && seqCols.includes("auto"),
    `display=${seqItem.get("display") ?? "未设置"} columns=${seqCols || "未设置"}`,
  );
  // v0.88.0：调顺序的两个箭头也是手指点的，得够 40×40
  const seqMove = narrowDecls(".cl-seq-move-btn");
  const moveH = parseFloat(seqMove.get("min-height") ?? "0");
  const moveW = parseFloat(seqMove.get("min-width") ?? "0");
  expect(
    "切段调顺序的箭头按钮不小于 40×40",
    moveH >= 40 && moveW >= 40,
    `min-height=${seqMove.get("min-height") ?? "未设置"} min-width=${seqMove.get("min-width") ?? "未设置"}`,
  );
  // v0.88.0：存谱时的速度 / 拍号输入框也得够高
  const saveField = narrowDecls(".cl-save-field input");
  expect(
    "存和弦谱的速度 / 拍号输入框不小于 40px 高",
    parseFloat(saveField.get("min-height") ?? "0") >= 40,
    `min-height=${saveField.get("min-height") ?? "未设置"}`,
  );
  // v0.90.0：低音走线里「换了低音」的那几段要能一眼看出来
  const bassStep = narrowDecls(".cl-bass-step.alt");
  expect(
    "低音走线里换过低音的那段用强调色",
    (bassStep.get("color") ?? "").includes("var(--accent)"),
    `color=${bassStep.get("color") ?? "未设置"}`,
  );
  // v0.90.0：和弦谱的节拍标记是给眼睛扫的小字，别抢标题
  const myBeats = narrowDecls(".my-beats");
  expect(
    "和弦谱卡上的节拍标记是小号等宽数字",
    parseFloat(myBeats.get("font-size") ?? "0") <= 13 &&
      (myBeats.get("font-variant-numeric") ?? "").includes("tabular-nums"),
    `font-size=${myBeats.get("font-size") ?? "未设置"} numeric=${myBeats.get("font-variant-numeric") ?? "未设置"}`,
  );
  const voicingImg = narrowDecls(".chord-voicing-img");
  expect(
    "和弦页的六线谱图按原尺寸显示，不拉宽也不超出",
    (voicingImg.get("width") ?? "") === "auto" && (voicingImg.get("max-width") ?? "") === "100%",
    `width=${voicingImg.get("width") ?? "未设置"} max=${voicingImg.get("max-width") ?? "未设置"}`,
  );
  // v0.86.0：切段结果里每段一个「试听」，按钮不能小于 40 高
  const seqPlay = narrowDecls(".cl-seq-play");
  expect(
    "听和弦每一段的「试听」按钮够大",
    Number.parseInt(seqPlay.get("min-height") ?? "0", 10) >= 40,
    `min-height=${seqPlay.get("min-height") ?? "未设置"}`,
  );
  // v0.86.0：我的谱里和弦卡的指法图是固定小图，别跟谱抢地方
  const chordDiagram = narrowDecls(".my-chord-diagram .chord-svg");
  expect(
    "我的谱和弦卡的指法图是 132px 的小图",
    Number.parseInt(chordDiagram.get("width") ?? "0", 10) === 132,
    `width=${chordDiagram.get("width") ?? "未设置"}`,
  );

  // v0.83.0：听辨正确率曲线是个小图，别占满整行
  const earTrend = narrowDecls(".ear-trend");
  const earTrendSvg = narrowDecls(".ear-trend .curve-svg");
  expect(
    "听辨正确率曲线是一行「小图 + 一句话」，图不撑满",
    (earTrend.get("display") ?? "") === "flex" &&
      (px(earTrendSvg.get("width")) ?? 999) <= 140 &&
      (px(earTrendSvg.get("height")) ?? 999) <= 40,
    `width=${earTrendSvg.get("width") ?? "未设置"} height=${earTrendSvg.get("height") ?? "未设置"}`,
  );

  // v0.91.0：低音走线的折线是个小图；v0.96.0 起底下的折线压成灰的，颜色交给线段
  const bassChart = narrowDecls(".cl-basschart");
  const bassLine = narrowDecls(".cl-basschart polyline");
  expect(
    "低音走线是一条小折线，颜色交给线段",
    (px(bassChart.get("height")) ?? 999) <= 40 &&
      (bassLine.get("stroke") ?? "").includes("var(--muted)"),
    `height=${bassChart.get("height") ?? "未设置"} stroke=${bassLine.get("stroke") ?? "未设置"}`,
  );

  // v0.96.0：折线的线段按级数上色（1 级强调色、5 级绿色）
  const segLv1 = narrowDecls(".cl-basschart line.lv1");
  const segLv5 = narrowDecls(".cl-basschart line.lv5");
  expect(
    "低音折线的线段按级数上色",
    (segLv1.get("stroke") ?? "").includes("var(--accent)") &&
      (segLv5.get("stroke") ?? "").includes("var(--green)"),
    `lv1=${segLv1.get("stroke") ?? "未设置"} lv5=${segLv5.get("stroke") ?? "未设置"}`,
  );

  // v0.91.0：我存的进行里的谱图不能撑出卡片
  const patternImg = narrowDecls(".my-pattern .tab-score");
  expect(
    "我存的进行里的谱图有最大宽度，不会撑出卡片",
    (patternImg.get("max-width") ?? "") === "100%",
    `max-width=${patternImg.get("max-width") ?? "未设置"}`,
  );

  // v0.92.0：低音折线叠在谱上是绝对定位，不把谱撑大
  const overlay = narrowDecls(".cl-basschart-overlay");
  const overlayWrap = narrowDecls(".cl-score-wrap");
  expect(
    "低音折线叠在谱上是绝对定位，不把谱撑大",
    (overlay.get("position") ?? "") === "absolute" &&
      (overlayWrap.get("position") ?? "") === "relative",
    `overlay=${overlay.get("position") ?? "未设置"} wrap=${overlayWrap.get("position") ?? "未设置"}`,
  );

  // v0.94.0：级数是贴在和弦后面的小角标，不能抢和弦名的视线
  const degree = narrowDecls(".cl-degree");
  expect(
    "级数角标是小字号、带一点强调色底",
    Number((degree.get("font-size") ?? "99px").replace("px", "")) <= 11 &&
      (degree.get("background") ?? "").includes("rgba(232, 176, 75"),
    `font-size=${degree.get("font-size") ?? "未设置"} background=${degree.get("background") ?? "未设置"}`,
  );

  // v0.94.0：和弦谱卡改速度 / 拍号的那一行是自动换行的，手机上不挤成一条
  const timing = narrowDecls(".my-timing");
  expect(
    "改速度 / 拍号那一行会自动换行",
    (timing.get("display") ?? "") === "flex" && (timing.get("flex-wrap") ?? "") === "wrap",
    `display=${timing.get("display") ?? "未设置"} wrap=${timing.get("flex-wrap") ?? "未设置"}`,
  );

  // v0.95.0：低音点按级数着色（1 级强调色、5 级绿色、其余压暗）
  const lv1 = narrowDecls(".cl-basschart circle.lv1");
  const lv5 = narrowDecls(".cl-basschart circle.lv5");
  expect(
    "低音点按级数着色：1 级亮、5 级次亮",
    (lv1.get("fill") ?? "").includes("var(--accent)") &&
      (lv5.get("fill") ?? "").includes("var(--green)"),
    `lv1=${lv1.get("fill") ?? "未设置"} lv5=${lv5.get("fill") ?? "未设置"}`,
  );

  // v0.97.0：跟练面板里那一排级数
  const degreeRow = narrowDecls(".follow-degrees");
  const degreeOn = narrowDecls(".follow-degree-chip.on");
  expect(
    "跟练里的级数序列是一排会换行的小方块，当前那个高亮",
    (degreeRow.get("display") ?? "") === "flex" &&
      (degreeRow.get("flex-wrap") ?? "") === "wrap" &&
      (degreeOn.get("color") ?? "").includes("var(--accent)"),
    `display=${degreeRow.get("display") ?? "未设置"} wrap=${degreeRow.get("flex-wrap") ?? "未设置"} on=${degreeOn.get("color") ?? "未设置"}`,
  );

  // v0.98.0：级数方块能点（要够得着）
  const degreeChip = narrowDecls(".follow-degree-chip");
  expect(
    "跟练里的级数方块是能点的，够 40×40",
    (px(degreeChip.get("min-width")) ?? 0) >= 40 && (px(degreeChip.get("min-height")) ?? 0) >= 40,
    `min-width=${degreeChip.get("min-width") ?? "未设置"} min-height=${degreeChip.get("min-height") ?? "未设置"}`,
  );

  // v0.99.0：记完成绩那句回执要说清「最卡的是哪一小节」，所以得显眼
  const doneLine = narrowDecls(".follow-done");
  expect(
    "跟练记完成绩的回执用绿色，和错误提示区分开",
    (doneLine.get("color") ?? "").includes("var(--green)"),
    `color=${doneLine.get("color") ?? "未设置"}`,
  );

  // v0.99.0：「练完两遍自动接回整段」这句是说明文字，不能抢节拍器读数
  const loopNote = narrowDecls(".follow-loop-note");
  expect(
    "跟练里「只练几小节」的说明是小字，不抢读数",
    (px(loopNote.get("font-size")) ?? 99) <= 12,
    `font-size=${loopNote.get("font-size") ?? "未设置"}`,
  );

  // v0.100.0：最卡的那一处——卡上是强调色小字，统计页是一行一级的列表
  const myHardest = narrowDecls(".my-hardest");
  expect(
    "「我存的进行」卡上的最卡一处用强调色，一眼能看到",
    (myHardest.get("color") ?? "").includes("var(--accent)"),
    `color=${myHardest.get("color") ?? "未设置"}`,
  );
  const hardestList = narrowDecls(".hardest-list");
  expect(
    "统计页「最卡的地方」是一列网格，不是挤成一段话",
    (hardestList.get("display") ?? "") === "grid",
    `display=${hardestList.get("display") ?? "未设置"}`,
  );

  // v0.101.0：上次最卡的那一处用虚线框标出来；按条目列的那份也是一列
  const hardChip = narrowDecls(".follow-degree-chip.hard");
  expect(
    "跟练里「上次最卡的那一处」用虚线框标出来，不跟当前小节抢高亮",
    (hardChip.get("border-style") ?? "") === "dashed",
    `border-style=${hardChip.get("border-style") ?? "未设置"}`,
  );
  const hardItems = narrowDecls(".hardest-items");
  expect(
    "统计页按条目列的那份也是一列网格",
    (hardItems.get("display") ?? "") === "grid",
    `display=${hardItems.get("display") ?? "未设置"}`,
  );

  // v0.102.0：练习页那句「最近最卡的是第几级」整行是按钮；统计页的条目也是按钮
  const hardestBar = narrowDecls(".practice-hardest");
  expect(
    "练习页「最近最卡的是第几级」整行是能点的，够 40 高",
    (px(hardestBar.get("min-height")) ?? 0) >= 40 && (hardestBar.get("width") ?? "") === "100%",
    `min-height=${hardestBar.get("min-height") ?? "未设置"} width=${hardestBar.get("width") ?? "未设置"}`,
  );
  const hardestJump = narrowDecls(".hardest-jump");
  expect(
    "统计页按条目那条整行是按钮，点一下跳回那一段",
    (px(hardestJump.get("min-height")) ?? 0) >= 40 && (hardestJump.get("width") ?? "") === "100%",
    `min-height=${hardestJump.get("min-height") ?? "未设置"} width=${hardestJump.get("width") ?? "未设置"}`,
  );

  // v0.104.0：「今天自己加的」那张统计卡也能点，回练习页
  const linkCard = narrowDecls(".stat-card-link");
  expect(
    "统计页「加餐」那张卡是能点的，够 40 高",
    (px(linkCard.get("min-height")) ?? 0) >= 40 && (linkCard.get("cursor") ?? "") === "pointer",
    `min-height=${linkCard.get("min-height") ?? "未设置"} cursor=${linkCard.get("cursor") ?? "未设置"}`,
  );

  // v0.105.0：加餐的 ↑↓ 够 40×40，拖动时整块变淡
  const moveBtn = narrowDecls(".pb-move-btn");
  expect(
    "加餐的 ↑↓ 按钮够 40×40",
    (px(moveBtn.get("min-width")) ?? 0) >= 40 && (px(moveBtn.get("min-height")) ?? 0) >= 40,
    `min-width=${moveBtn.get("min-width") ?? "未设置"} min-height=${moveBtn.get("min-height") ?? "未设置"}`,
  );
  const dragging = narrowDecls(".practice-extra.dragging");
  expect(
    "拖动中的那一块会变淡，看得出在拖哪条",
    (dragging.get("opacity") ?? "") === "0.55",
    `opacity=${dragging.get("opacity") ?? "未设置"}`,
  );

  // v0.106.0：拖拽落点那条插入线用强调色，贴在块的上下边
  const dropLine = narrowDecls(".pb-drop-line");
  expect(
    "拖拽落点画一条强调色的插入线",
    dropLine.get("position") === "absolute" &&
      (dropLine.get("background") ?? "").includes("var(--accent)") &&
      dropLine.get("top") === "-1px",
    `position=${dropLine.get("position") ?? "未设置"} background=${dropLine.get("background") ?? "未设置"}`,
  );
  const dropLineAfter = narrowDecls(".pb-drop-line.after");
  expect(
    "插在后面的那条线贴下边",
    dropLineAfter.get("bottom") === "-1px" && dropLineAfter.get("top") === "auto",
    `top=${dropLineAfter.get("top") ?? "未设置"} bottom=${dropLineAfter.get("bottom") ?? "未设置"}`,
  );

  // v0.107.0：拖到末尾那条落点平时是虚线，拖上去变强调色
  const dropEnd = narrowDecls(".practice-drop-end");
  const dropEndOn = narrowDecls(".practice-drop-end.on");
  expect(
    "拖到末尾的落点是虚线框，拖上去变强调色",
    (dropEnd.get("border") ?? "").includes("dashed") &&
      (dropEndOn.get("border-color") ?? "") === "var(--accent)",
    `border=${dropEnd.get("border") ?? "未设置"} hover=${dropEndOn.get("border-color") ?? "未设置"}`,
  );

  // v0.108.0：加餐按阶段分组的小标题不能像正文一样抢眼；拿起来的那条要有强调色外框
  const extrasGroup = narrowDecls(".extras-group");
  const heldExtra = narrowDecls(".practice-extra.held");
  expect(
    "加餐的分组小标题是灰色小字，拿起来的那条有强调色外框",
    (extrasGroup.get("color") ?? "") === "var(--muted)" &&
      parseFloat(extrasGroup.get("font-size") ?? "0") <= 12 &&
      (heldExtra.get("border-color") ?? "") === "var(--accent)" &&
      extrasGroup.get("list-style") === "none",
    `group color=${extrasGroup.get("color") ?? "未设置"} size=${extrasGroup.get("font-size") ?? "未设置"} held=${heldExtra.get("border-color") ?? "未设置"}`,
  );

  // v0.108.0：归堆那几行也做成能点的行，高度够手指点
  const hardestRow = narrowDecls(".hardest-row");
  const hardestRowOn = narrowDecls('.hardest-row[aria-pressed="true"]');
  expect(
    "归堆那几行是能点的整行按钮，选中有强调色外框",
    parseFloat(hardestRow.get("min-height") ?? "0") >= 40 &&
      (hardestRow.get("cursor") ?? "") === "pointer" &&
      (hardestRowOn.get("border-color") ?? "") === "var(--accent)",
    `min-height=${hardestRow.get("min-height") ?? "未设置"} cursor=${hardestRow.get("cursor") ?? "未设置"} pressed=${hardestRowOn.get("border-color") ?? "未设置"}`,
  );

  // v0.109.0：拿起来的时候其余几条淡虚线提示可以放这儿；分组标题是 40 高的按钮；收起的整块真的不占位置
  const droppable = narrowDecls(".practice-extra.droppable");
  const groupToggle = narrowDecls(".extras-group-toggle");
  const hiddenExtra = narrowDecls(".practice-extra[hidden]");
  expect(
    "拿着一条时其余几条是淡虚线，分组标题够 40 高，收起的块不占位置",
    (droppable.get("border-style") ?? "") === "dashed" &&
      (droppable.get("border-color") ?? "").startsWith("rgba(232, 176, 75") &&
      parseFloat(groupToggle.get("min-height") ?? "0") >= 40 &&
      (hiddenExtra.get("display") ?? "") === "none",
    `droppable=${droppable.get("border-color") ?? "未设置"} toggle=${groupToggle.get("min-height") ?? "未设置"} hidden=${hiddenExtra.get("display") ?? "未设置"}`,
  );

  // v0.110.0：分组标题右边那枚「几条 · 多少分钟」是小药丸，数字不跳；第二种筛法前面有小字标签
  const groupMeta = narrowDecls(".extras-group-meta");
  const filterLabel = narrowDecls(".hardest-filter-label");
  expect(
    "分组标题的「几条 · 多少分钟」是小药丸，按阶段筛选有标签",
    (groupMeta.get("white-space") ?? "") === "nowrap" &&
      (groupMeta.get("font-variant-numeric") ?? "") === "tabular-nums" &&
      (filterLabel.get("color") ?? "") === "var(--muted)",
    `meta=${groupMeta.get("white-space") ?? "未设置"} label=${filterLabel.get("color") ?? "未设置"}`,
  );

  // v0.111.0：存下的视角是一枚圆角胶囊（里面还有删除的 ×）；跟练里「这次还点了另外 N 处」整行够 40 高
  const viewPill = narrowDecls(".view-pill");
  const viewDel = narrowDecls(".view-del");
  const spotsToggle = narrowDecls(".follow-spots-toggle");
  expect(
    "存的视角是圆角胶囊、「另外 N 处」那行够 40 高",
    (viewPill.get("border-radius") ?? "") === "999px" &&
      parseFloat(viewDel.get("min-height") ?? "0") >= 40 &&
      parseFloat(spotsToggle.get("min-height") ?? "0") >= 40,
    `pill=${viewPill.get("border-radius") ?? "未设置"} del=${viewDel.get("min-height") ?? "未设置"} spots=${spotsToggle.get("min-height") ?? "未设置"}`,
  );

  // v0.112.0：「今天这一套」存成的组合也是胶囊；起名字那个输入框够 40 高，手机上点得到
  const setPill = narrowDecls(".set-pill");
  const setName = narrowDecls(".set-name");
  const viewName = narrowDecls(".view-name");
  expect(
    "存成组合是圆角胶囊，起名字的输入框够 40 高",
    (setPill.get("border-radius") ?? "") === "999px" &&
      parseFloat(setName.get("height") ?? "0") >= 40 &&
      parseFloat(viewName.get("height") ?? "0") >= 40,
    `set=${setPill.get("border-radius") ?? "未设置"} set-name=${setName.get("height") ?? "未设置"} view-name=${viewName.get("height") ?? "未设置"}`,
  );

  // v0.113.0：「只加没练过的」是按下去的开关；「单独练过 N 次」用强调色、字号比正文小
  const setSkip = narrowDecls(".set-skip");
  const setSkipOn = narrowDecls('.set-skip[aria-pressed="true"]');
  const spotTimes = narrowDecls(".follow-spot-times");
  expect(
    "「只加没练过的」是按下去的开关，「单独练过 N 次」用强调色",
    parseFloat(setSkip.get("min-height") ?? "0") >= 40 &&
      (setSkipOn.get("color") ?? "") === "var(--accent)" &&
      (spotTimes.get("color") ?? "") === "var(--accent)" &&
      parseFloat(spotTimes.get("font-size") ?? "0") <= 12,
    `skip=${setSkip.get("min-height") ?? "未设置"} on=${setSkipOn.get("color") ?? "未设置"} times=${spotTimes.get("color") ?? "未设置"}/${spotTimes.get("font-size") ?? "未设置"}`,
  );

  // v0.114.0：加餐的「按阶段 / 按组合」两行是一条能折的行；「单独练过」那排单独一个类、chip 够 40 高
  const extraBy = narrowDecls(".extra-by");
  const spotChip = narrowDecls(".hardest-spot .chip");
  expect(
    "加餐的阶段 / 组合两行能并排折行，「单独练过」那排的 chip 够 40 高",
    (extraBy.get("display") ?? "") === "flex" &&
      (extraBy.get("flex-wrap") ?? "") === "wrap" &&
      parseFloat(spotChip.get("min-height") ?? "0") >= 40,
    `by=${extraBy.get("display") ?? "未设置"}/${extraBy.get("flex-wrap") ?? "未设置"} spot=${spotChip.get("min-height") ?? "未设置"}`,
  );

  // v0.115.0：练过的那条标题淡下去 + 一枚小标签（只淡标题，谱子和按钮不动）
  const extraDone = narrowDecls(".practice-extra.done h4");
  const doneTag = narrowDecls(".pb-done-tag");
  expect(
    "组合里练过的那条只淡标题，「今天练过」是小圆角标签",
    (extraDone.get("color") ?? "") === "var(--muted)" &&
      (doneTag.get("border-radius") ?? "") === "999px" &&
      parseFloat(doneTag.get("font-size") ?? "0") <= 12,
    `done=${extraDone.get("color") ?? "未设置"} tag=${doneTag.get("border-radius") ?? "未设置"}/${doneTag.get("font-size") ?? "未设置"}`,
  );

  // v0.116.0：「今天练过」能点（撤回），所以要去掉浏览器默认的按钮外观
  const tagButton = narrowDecls(".pb-done-tag");
  expect(
    "「今天练过」那枚标签是按钮：去掉默认边框、鼠标变手",
    (tagButton.get("border") ?? "") === "0" && (tagButton.get("cursor") ?? "") === "pointer",
    `border=${tagButton.get("border") ?? "未设置"} cursor=${tagButton.get("cursor") ?? "未设置"}`,
  );

  // v0.117.0：组合的小标题（统计页）+ 手机上标签独占一行
  const setHead = narrowDecls(".hardest-set");
  const tagNarrow = narrowDecls(".pb-done-tag");
  expect(
    "统计页的组合小标题是灰色小字，手机上「今天练过」单独占一行",
    (setHead.get("list-style") ?? "") === "none" &&
      parseFloat(setHead.get("font-size") ?? "0") <= 12 &&
      (tagNarrow.get("display") ?? "") === "block",
    `set=${setHead.get("font-size") ?? "未设置"}/${setHead.get("list-style") ?? "未设置"} tag=${tagNarrow.get("display") ?? "未设置"}`,
  );

  // v0.118.0：组合那行小标题变成了按钮（点一下只看这一套）
  const setBtn = narrowDecls(".hardest-set-btn");
  const setBtnOn = narrowDecls('.hardest-set-btn[aria-pressed="true"]');
  expect(
    "组合小标题能点：整行够 40 高、按下去用强调色",
    parseFloat(setBtn.get("min-height") ?? "0") >= 40 &&
      (setBtn.get("border") ?? "") === "0" &&
      (setBtnOn.get("color") ?? "") === "var(--accent)",
    `min-height=${setBtn.get("min-height") ?? "未设置"} border=${setBtn.get("border") ?? "未设置"} on=${setBtnOn.get("color") ?? "未设置"}`,
  );

  // v0.118.1：手机上提示条撑满宽度、文字独占一行（否则折行后缩成一条窄柱）
  const toastNarrow = narrowDecls(".undo-toast");
  const toastText = narrowDecls(".undo-toast-text");
  expect(
    "手机上提示条撑满宽度，文字不截断",
    (toastNarrow.get("flex-wrap") ?? "") === "wrap" &&
      (toastNarrow.get("left") ?? "") === "12px" &&
      String(toastText.get("flex") ?? "").replace(/\s+/g, " ").trim() === "1 1 100%",
    `toast=${toastNarrow.get("left") ?? "未设置"}/${toastNarrow.get("flex-wrap") ?? "未设置"} text=${toastText.get("flex") ?? "未设置"}`,
  );

  // v0.119.0：「这套整体卡在第几级」是灰字附注，别跟「只看这套」抢
  const setWeakDecl = narrowDecls(".hardest-set-weak");
  expect(
    "组合标题里的「整体卡在第几级」是灰色小字",
    parseFloat(setWeakDecl.get("font-size") ?? "0") <= 12 &&
      (setWeakDecl.get("color") ?? "") === "var(--muted)",
    `font-size=${setWeakDecl.get("font-size") ?? "未设置"} color=${setWeakDecl.get("color") ?? "未设置"}`,
  );

  // v0.120.0：它是能点的（够 40 高、按下去用强调色），旁边那句「练了几次」是等宽灰字
  const setMetaDecl = narrowDecls(".hardest-set-meta");
  expect(
    "「整体卡在第几级」能点，旁边「练了几次」用等宽数字",
    (setWeakDecl.get("min-height") ?? "") === "40px" &&
      (setWeakDecl.get("cursor") ?? "") === "pointer" &&
      (setMetaDecl.get("font-variant-numeric") ?? "") === "tabular-nums",
    `min-height=${setWeakDecl.get("min-height") ?? "未设置"} cursor=${setWeakDecl.get("cursor") ?? "未设置"} num=${setMetaDecl.get("font-variant-numeric") ?? "未设置"}`,
  );

  // v0.121.0 折两行 → v0.123.0 并回一行：窄屏用 flex 单行排（挤不下才自动折），
  // 触屏没有 hover，右端那个箭头得一直显形；「只看这套」四个字在窄屏收起来
  const setRowNarrow = narrowDecls(".hardest-set-row");
  const setGoNarrow = narrowDecls(".hardest-set-go");
  const setGoLongNarrow = narrowDecls(".hardest-set-go-long");
  expect(
    "手机上组合那行并回一行，右端箭头一直显形",
    (setRowNarrow.get("display") ?? "") === "flex" &&
      (setRowNarrow.get("flex-wrap") ?? "") === "wrap" &&
      (setGoNarrow.get("opacity") ?? "") === "1" &&
      (setGoLongNarrow.get("display") ?? "") === "none",
    `display=${setRowNarrow.get("display") ?? "未设置"} wrap=${setRowNarrow.get("flex-wrap") ?? "未设置"} go=${setGoNarrow.get("opacity") ?? "未设置"} long=${setGoLongNarrow.get("display") ?? "未设置"}`,
  );

  // v0.122.0：视角胶囊上顺手写「练了 N 次」（10px，不能挤掉名字）；
  // 手机上把「整体卡在」省掉，换成「第 5 级 ×6 次」——用 ::after + attr(data-short)，
  // 完整那句仍留在 DOM 里，读屏和既有断言都不受影响
  const viewMetaDecl = narrowDecls(".view-meta");
  const weakLongNarrow = narrowDecls(".hardest-set-weak-long");
  const weakShortNarrow = narrowDecls(".hardest-set-weak::after");
  expect(
    "视角胶囊上写着练了几次，手机上的弱点换成短文案",
    (viewMetaDecl.get("font-size") ?? "") === "10px" &&
      (weakLongNarrow.get("display") ?? "") === "none" &&
      String(weakShortNarrow.get("content") ?? "").includes("attr(data-short)"),
    `meta=${viewMetaDecl.get("font-size") ?? "未设置"} long=${weakLongNarrow.get("display") ?? "未设置"} short=${weakShortNarrow.get("content") ?? "未设置"}`,
  );

  // v0.123.0：「卡了几次」那排是独立的类（不混进上面两排的计数），chip 一样要够 40 高
  const countRowDecl = narrowDecls(".hardest-count");
  const countChipDecl = narrowDecls(".hardest-count .chip");
  expect(
    "「卡了几次」是第三排筛选，chip 够 40 高",
    (countRowDecl.get("display") ?? "") === "flex" &&
      (countRowDecl.get("flex-wrap") ?? "") === "wrap" &&
      (px(countChipDecl.get("min-height")) ?? 0) >= 40,
    `display=${countRowDecl.get("display") ?? "未设置"} wrap=${countRowDecl.get("flex-wrap") ?? "未设置"} chip=${countChipDecl.get("min-height") ?? "未设置"}`,
  );

  // v0.124.0：组合行上的「比上周快 / 慢」用强调色（只有变快才亮），chip 角上的条数是小药丸；
  // 手机上练习量换成「4 次 · 80 BPM · 11/18」——同样用 ::after + attr(data-short)
  const paceUpDecl = narrowDecls(".hardest-set-pace.up");
  const chipNDecl = narrowDecls(".chip-n");
  const metaLongNarrow = narrowDecls(".hardest-set-meta-long");
  const metaShortNarrow = narrowDecls(".hardest-set-meta::after");
  expect(
    "「比上周快」用强调色，chip 上的条数是小药丸，手机上练习量换短文案",
    (paceUpDecl.get("color") ?? "") === "var(--accent)" &&
      (px(chipNDecl.get("font-size")) ?? 99) <= 10 &&
      (metaLongNarrow.get("display") ?? "") === "none" &&
      String(metaShortNarrow.get("content") ?? "").includes("attr(data-short)"),
    `pace=${paceUpDecl.get("color") ?? "未设置"} chipN=${chipNDecl.get("font-size") ?? "未设置"} long=${metaLongNarrow.get("display") ?? "未设置"} short=${metaShortNarrow.get("content") ?? "未设置"}`,
  );

  // v0.125.0：一条都筛不出来的 chip 淡下去；窄屏把「比上周快 10 BPM」压成「快 10」、
  // 「只看这套」压成一个「看」字——两者都用 ::after + attr(data-short)
  const emptyChipDecl = narrowDecls(".chip-empty");
  // narrowDecls 会把基础规则与窄屏块合并，所以这里读到的是「窄屏下的有效值」
  const goShortNarrow = narrowDecls(".hardest-set-go-short");
  const paceLongNarrow = narrowDecls(".hardest-set-pace-long");
  const paceShortNarrow = narrowDecls(".hardest-set-pace::after");
  expect(
    "一条都筛不出来的 chip 淡下去，手机上「快 10」「看 →」用短文案",
    (emptyChipDecl.get("opacity") ?? "") === "0.55" &&
      (goShortNarrow.get("display") ?? "") === "inline" &&
      (paceLongNarrow.get("display") ?? "") === "none" &&
      String(paceShortNarrow.get("content") ?? "").includes("attr(data-short)"),
    `empty=${emptyChipDecl.get("opacity") ?? "未设置"} goShort=${goShortNarrow.get("display") ?? "未设置"} paceLong=${paceLongNarrow.get("display") ?? "未设置"} paceShort=${paceShortNarrow.get("content") ?? "未设置"}`,
  );

  // v0.126.0：胶囊上那枚「快 26」是等宽小字（变快才亮）；筛空了那句是灰色说明，不该抢眼
  const viewPaceDecl = narrowDecls(".view-pace");
  const hardestEmptyDecl = narrowDecls(".hardest-empty");
  expect(
    "视角胶囊上的「快 26」是等宽小字，筛空了那句是灰色说明",
    (px(viewPaceDecl.get("font-size")) ?? 99) <= 10 &&
      viewPaceDecl.get("font-variant-numeric") === "tabular-nums" &&
      (viewPaceDecl.get("color") ?? "") === "var(--muted)" &&
      (narrowDecls(".view-pace.up").get("color") ?? "") === "var(--accent)" &&
      (hardestEmptyDecl.get("color") ?? "") === "var(--muted)" &&
      (px(hardestEmptyDecl.get("font-size")) ?? 99) <= 12,
    `pace=${viewPaceDecl.get("font-size") ?? "未设置"} empty=${hardestEmptyDecl.get("color") ?? "未设置"}/${hardestEmptyDecl.get("font-size") ?? "未设置"}`,
  );

  // v0.127.0：「练了 N 次」能点（去掉默认边框、够 40 高）；空结果那个「放宽一档」是小药丸
  const setMetaBtnDecl = narrowDecls(".hardest-set-meta");
  const emptyActionDecl = narrowDecls(".hardest-empty-action");
  expect(
    "「练了 N 次」能点，「放宽一档」是小药丸",
    setMetaBtnDecl.get("border") === "0" &&
      (px(setMetaBtnDecl.get("min-height")) ?? 0) >= 40 &&
      setMetaBtnDecl.get("cursor") === "pointer" &&
      (px(emptyActionDecl.get("min-height")) ?? 0) >= 40 &&
      emptyActionDecl.get("border-radius") === "999px",
    `meta=${setMetaBtnDecl.get("min-height") ?? "未设置"} cursor=${setMetaBtnDecl.get("cursor") ?? "未设置"} action=${emptyActionDecl.get("min-height") ?? "未设置"}/${emptyActionDecl.get("border-radius") ?? "未设置"}`,
  );

  // v0.128.0：曲线点得动（鼠标变手）；选中的那一天占满整行，不把三列网格挤歪
  const curveHitDecl = narrowDecls(".curve-list .curve-svg");
  const curveDayDecl = narrowDecls(".curve-day");
  const relaxNoteDecl = narrowDecls(".hardest-relax");
  expect(
    "曲线点得动，选中的那天占满整行",
    curveHitDecl.get("cursor") === "pointer" &&
      (curveDayDecl.get("grid-column") ?? "") === "1 / -1" &&
      (relaxNoteDecl.get("color") ?? "") === "var(--accent)" &&
      (px(relaxNoteDecl.get("font-size")) ?? 99) <= 12,
    `cursor=${curveHitDecl.get("cursor") ?? "未设置"} day=${curveDayDecl.get("grid-column") ?? "未设置"} relax=${relaxNoteDecl.get("color") ?? "未设置"}`,
  );

  // v0.129.0：最卡那一天的圈只是描边，不填满——它和「选中的点」会叠在一起
  const hardDotDecl = narrowDecls(".curve-hard");
  expect(
    "最卡那天的点画成空心圈",
    hardDotDecl.get("fill") === "none" &&
      (hardDotDecl.get("stroke") ?? "") === "var(--accent)" &&
      Number.parseFloat(hardDotDecl.get("stroke-width") ?? "9") <= 1.5,
    `fill=${hardDotDecl.get("fill") ?? "未设置"} stroke=${hardDotDecl.get("stroke") ?? "未设置"} width=${hardDotDecl.get("stroke-width") ?? "未设置"}`,
  );

  // v0.130.0：圈上「卡了几次」是小字、先描一圈底色（压在折线上也看得清）；
  // 单独放大那一小节用虚线圆角框，谱图拉满这块宽度
  const hardCountDecl = narrowDecls(".curve-hard-n");
  const zoomBoxDecl = narrowDecls(".follow-zoom");
  const zoomFluidDecl = narrowDecls(".follow-zoom .tab-score.fluid");
  expect(
    "圈上的次数是小字带底色，放大那一小节是虚线框里拉满的谱",
    (px(hardCountDecl.get("font-size")) ?? 99) <= 7 &&
      String(hardCountDecl.get("paint-order") ?? "") === "stroke" &&
      (hardCountDecl.get("stroke") ?? "") === "var(--halo)" &&
      String(zoomBoxDecl.get("border") ?? "").includes("dashed") &&
      (px(zoomBoxDecl.get("border-radius")) ?? 0) >= 8 &&
      (zoomFluidDecl.get("width") ?? "") === "100%",
    `count=${hardCountDecl.get("font-size") ?? "未设置"}/${hardCountDecl.get("paint-order") ?? "未设置"} zoom=${zoomBoxDecl.get("border") ?? "未设置"} fluid=${zoomFluidDecl.get("width") ?? "未设置"}`,
  );

  // v0.131.0：放大块里那三个小按钮够高；圈上的小字有块透明命中区（空心圈只有 1px 描边）
  const zoomBtnDecl = narrowDecls(".follow-zoom .btn-quiet");
  const hitDecl = narrowDecls(".curve-hard-hit");
  expect(
    "放大块的小按钮够 40 高，圈上的小字有透明命中区",
    (px(zoomBtnDecl.get("min-height")) ?? 0) >= 40 &&
      String(hitDecl.get("fill") ?? "") === "transparent",
    `btn=${zoomBtnDecl.get("min-height") ?? "未设置"} hit=${hitDecl.get("fill") ?? "未设置"}`,
  );

  // v0.132.0：放大块标题边上的「上次最卡 / 单独练过」是灰色小字，窄屏各占一行
  const zoomNoteDecl = narrowDecls(".follow-zoom-note");
  expect(
    "放大块的「上次最卡 / 单独练过」是小字，手机上各占一行",
    (px(zoomNoteDecl.get("font-size")) ?? 99) <= 12 &&
      String(zoomNoteDecl.get("color") ?? "") === "var(--muted)" &&
      String(zoomNoteDecl.get("display") ?? "") === "block" &&
      String(zoomNoteDecl.get("white-space") ?? "") === "normal",
    `note=${zoomNoteDecl.get("font-size") ?? "未设置"}/${zoomNoteDecl.get("display") ?? "未设置"}/${zoomNoteDecl.get("white-space") ?? "未设置"}`,
  );

  // v0.133.0：试听时「正在响：第 N 弦」那几枚是小圆片
  const nowDecl = narrowDecls(".follow-zoom-now");
  const nowChipDecl = narrowDecls(".follow-zoom-note-chip");
  expect(
    "试听时「正在响」那行能折行，弦号是强调色小圆片",
    String(nowDecl.get("display") ?? "") === "flex" &&
      String(nowDecl.get("flex-wrap") ?? "") === "wrap" &&
      (px(nowChipDecl.get("border-radius")) ?? 0) >= 999 &&
      String(nowChipDecl.get("color") ?? "") === "var(--accent)",
    `row=${nowDecl.get("display") ?? "未设置"}/${nowDecl.get("flex-wrap") ?? "未设置"} chip=${nowChipDecl.get("border-radius") ?? "未设置"}/${nowChipDecl.get("color") ?? "未设置"}`,
  );

  // v0.134.0：调弦预设的 chip 与「改音」那一排按钮都够 40 高
  const tuningChipDecl = narrowDecls(".tuner-tunings .chip");
  const noteBtnDecl = narrowDecls(".my-note-btn");
  const noteRowDecl = narrowDecls(".my-note-row");
  expect(
    "调弦 chip 和「改音」的按钮都够 40 高，一行放不下能折行",
    (px(tuningChipDecl.get("min-height")) ?? 0) >= 40 &&
      (px(noteBtnDecl.get("min-height")) ?? 0) >= 40 &&
      String(noteRowDecl.get("flex-wrap") ?? "") === "wrap",
    `chip=${tuningChipDecl.get("min-height") ?? "未设置"} btn=${noteBtnDecl.get("min-height") ?? "未设置"} row=${noteRowDecl.get("flex-wrap") ?? "未设置"}`,
  );

  // v0.135.0：键盘提示在手机上藏掉（没键盘），桌面那一行是小灰字配键帽
  const keysDecl = anyDecls(".follow-keys");
  const kbdDecl = anyDecls(".follow-keys kbd");
  expect(
    "键盘提示在手机上藏掉，桌面是灰色小字配键帽",
    String(keysDecl.get("display") ?? "") === "none" &&
      (px(keysDecl.get("font-size")) ?? 99) <= 12 &&
      String(kbdDecl.get("border") ?? "").includes("1px"),
    `keys=${keysDecl.get("display") ?? "未设置"}/${keysDecl.get("font-size") ?? "未设置"} kbd=${kbdDecl.get("border") ?? "未设置"}`,
  );

  // v0.135.0：「更多」里每一项是两行——名字 + 一句说明，说明用灰字
  const moreItemDecl = anyDecls(".more-item");
  const moreHintDecl = anyDecls(".more-item-hint");
  expect(
    "「更多」每一项是上下两行，说明那句是灰字",
    String(moreItemDecl.get("display") ?? "") === "flex" &&
      String(moreItemDecl.get("flex-direction") ?? "") === "column" &&
      String(moreHintDecl.get("color") ?? "") === "var(--muted)" &&
      (px(moreHintDecl.get("font-size")) ?? 99) <= 12,
    `item=${moreItemDecl.get("display") ?? "未设置"}/${moreItemDecl.get("flex-direction") ?? "未设置"} hint=${moreHintDecl.get("color") ?? "未设置"}/${moreHintDecl.get("font-size") ?? "未设置"}`,
  );

  // v0.136.0：浅色主题只换调色板，谱图反色，热力图空格子另有一个变量
  const lightDecl = anyDecls('html[data-theme="light"]');
  const lightTabDecl = anyDecls('html[data-theme="light"] .tab-score');
  const heatDecl = anyDecls(".heat-cell");
  expect(
    "浅色主题有独立调色板，谱图反色，热力图空格子用 --heat-empty",
    lightDecl.get("--bg") === "#f6f7f9" &&
      lightDecl.get("--panel") === "#ffffff" &&
      lightDecl.get("color-scheme") === "light" &&
      String(lightTabDecl.get("filter") ?? "").includes("invert(1)") &&
      heatDecl.get("background") === "var(--heat-empty)",
    `bg=${lightDecl.get("--bg") ?? "未设置"} panel=${lightDecl.get("--panel") ?? "未设置"} scheme=${lightDecl.get("color-scheme") ?? "未设置"} filter=${lightTabDecl.get("filter") ?? "未设置"} heat=${heatDecl.get("background") ?? "未设置"}`,
  );
}

// ---- 稳不稳（v0.137.0）：偏早的条往左长、偏晚的往右长，稳的一遍用绿框 ----
{
  const early = narrowDecls(".st-bar.early");
  const late = narrowDecls(".st-bar.late");
  const ok = narrowDecls(".st-result.ok");
  const bars = narrowDecls(".st-bars");
  expect(
    "「稳不稳」的刻度条：偏早往左长、偏晚往右长，稳的一遍用绿框",
    early.get("margin-right") === "50%" &&
      late.get("margin-left") === "50%" &&
      early.get("background") === "var(--blue)" &&
      late.get("background") === "var(--accent)" &&
      ok.get("border-color") === "var(--green)" &&
      Number.parseFloat(bars.get("padding") ?? "0") >= 6,
    `early=${early.get("margin-right") ?? "未设置"} late=${late.get("margin-left") ?? "未设置"} ok=${ok.get("border-color") ?? "未设置"} pads=${bars.get("padding") ?? "未设置"}`,
  );
}

expect(
  "趋势线上的最稳那枚圈是空心、整张图放大到 220、图例是小字",
  narrowDecls(".curve-svg .curve-best").get("fill") === "none" &&
    Number.parseFloat(narrowDecls(".ear-trend .curve-svg.steady-svg").get("width")) >= 200 &&
    narrowDecls(".steady-marks").get("font-size") === "11px",
);

expect(
  "「比上次稳了多少」用强调色，「最散的那一小节」用灰字",
  narrowDecls(".st-delta").get("color") === "var(--accent)" &&
    narrowDecls(".st-bars-note").get("color") === "var(--muted)",
);

expect(
  "趋势线（点一下看那一遍）有手型光标，明细自占一行",
  narrowDecls(".steady-svg").get("cursor") === "pointer" &&
    narrowDecls(".steady-day").get("font-size") === "12px" &&
    narrowDecls(".steady-day").get("flex") === "1 1 100%",
);

expect(
  "「顺手弹一遍」「按这个速度再弹一遍」「清掉几遍」都够 40 高",
  Number.parseFloat(narrowDecls(".pb-steady").get("min-height")) >= 40 &&
    Number.parseFloat(narrowDecls(".steady-again").get("min-height")) >= 40 &&
    Number.parseFloat(narrowDecls(".steady-clear-pick").get("min-height")) >= 40,
);

expect(
  "「比上一遍」那行是灰字，「已记到这条练习」是绿字",
  Number.parseFloat(narrowDecls(".steady-vs").get("font-size")) === 12 &&
    (narrowDecls(".st-linked").get("color") || "").includes("--green"),
);

expect(
  "「只弹第几到第几小节」两个下拉够 40 高，计划里那句「稳不稳」是能点的虚线强调色",
  narrowDecls(".st-range").get("display") === "flex" &&
    Number.parseFloat(narrowDecls(".st-range select").get("min-height")) >= 40 &&
    (narrowDecls(".pb-due-link").get("text-decoration") || "").includes("underline") &&
    narrowDecls(".pb-due-link").get("color") === "var(--accent)",
);

expect(
  "「这几条的稳度」是列表，折线那一列定宽 120",
  narrowDecls(".steady-curves").get("display") === "grid" &&
    Number.parseFloat(narrowDecls(".steady-curves").get("max-width")) >= 600 &&
    (narrowDecls(".steady-curves li").get("grid-template-columns") || "").includes("120px"),
);

expect(
  "稳度曲线点得动（手型光标），点开那天是 12 号灰字，「只弹过」是小药丸",
  narrowDecls(".steady-curve-svg").get("cursor") === "pointer" &&
    Number.parseFloat(narrowDecls(".steady-curve-day").get("font-size")) === 12 &&
    (narrowDecls(".steady-curve-day").get("grid-column") || "").includes("1 / -1") &&
    Number.parseFloat(narrowDecls(".steady-range-tag").get("font-size")) <= 10 &&
    Number.parseFloat(narrowDecls(".steady-range-tag").get("border-radius")) >= 99,
);

expect(
  "「按这个速度再弹一遍」「同速再来一遍」都够 40 高，「同速的上一遍」那行是 12 号字",
  Number.parseFloat(narrowDecls(".steady-curve-go").get("min-height")) >= 40 &&
    Number.parseFloat(narrowDecls(".st-same-go").get("min-height")) >= 40 &&
    Number.parseFloat(narrowDecls(".st-same").get("font-size")) === 12,
);

expect(
  "「只看只弹过某几小节」是一排能折行的 chip，每个够 40 高",
  narrowDecls(".steady-filter").get("flex-wrap") === "wrap" &&
    Number.parseFloat(narrowDecls(".steady-filter .chip").get("min-height")) >= 40,
);

expect(
  "「最稳 MM-DD」是绿色小药丸，曲线上的最稳那点画成空心圈（绿描边、不填色）",
  Number.parseFloat(narrowDecls(".steady-best-tag").get("font-size")) <= 10 &&
    Number.parseFloat(narrowDecls(".steady-best-tag").get("border-radius")) >= 99 &&
    narrowDecls(".steady-curve-svg circle.steady-curve-best").get("fill") === "none" &&
    narrowDecls(".steady-curve-svg circle.steady-curve-best").get("stroke") === "var(--green)",
);

expect(
  "「先听同速的节拍」和「同速再来一遍」一样够 40 高",
  Number.parseFloat(narrowDecls(".st-same-listen").get("min-height")) >= 40,
);

expect(
  "「共几小节」和「只弹 2 到 3」并排但不挤：一行放不下会折，下拉够 40 高",
  narrowDecls(".st-range").get("display") === "flex" &&
    narrowDecls(".st-range").get("flex-wrap") === "wrap" &&
    Number.parseFloat(narrowDecls(".st-range select").get("min-height")) >= 40,
);

expect(
  "「这一遍比上一遍」那行是 12 号灰字，占满一整行不跟数字挤",
  Number.parseFloat(narrowDecls(".steady-vs").get("font-size")) === 12 &&
    (narrowDecls(".steady-vs").get("flex") || "").startsWith("1 1 100%"),
);

expect(
  "「录下这一遍」那一行够 40 高，录音条也不挤",
  Number.parseFloat(narrowDecls(".st-audio-toggle").get("min-height")) >= 40 &&
    Number.parseFloat(narrowDecls(".st-audio-play").get("min-height")) >= 40,
);

expect(
  "前后半段的两条线：前半蓝、后半强调色，都没填充",
  narrowDecls(".steady-halves-svg .steady-half-first").get("fill") === "none" &&
    (narrowDecls(".steady-halves-svg .steady-half-first").get("stroke") || "").includes("--blue") &&
    narrowDecls(".steady-halves-svg .steady-half-second").get("fill") === "none" &&
    (narrowDecls(".steady-halves-svg .steady-half-second").get("stroke") || "").includes("--accent"),
);

expect(
  "「存成文件」够 40 高，节拍参考线按 220 宽画",
  Number.parseFloat(narrowDecls(".st-audio-export").get("min-height")) >= 40 &&
    Number.parseFloat(narrowDecls(".beat-ruler").get("width")) === 220,
);

expect(
  "节拍参考线的点分三种颜色：在拍上绿、抢蓝、拖强调色",
  narrowDecls(".beat-ruler-dot.on").get("fill") === "var(--green)" &&
    narrowDecls(".beat-ruler-dot.early").get("fill") === "var(--blue)" &&
    narrowDecls(".beat-ruler-dot.late").get("fill") === "var(--accent)",
);

expect(
  "波形按 220×34 画，轮廓是填充的（不是一条线）",
  Number.parseFloat(narrowDecls(".wave-ruler").get("width")) === 220 &&
    Number.parseFloat(narrowDecls(".wave-ruler").get("height")) === 34 &&
    (narrowDecls(".wave-ruler-shape").get("fill") || "") !== "none" &&
    (narrowDecls(".wave-ruler-shape").get("fill") || "").includes("rgba"),
);

expect(
  "「这一遍 / 最稳的一遍」并排两栏，窄屏自动堆成一栏",
  (narrowDecls(".st-compare").get("display") || "") === "grid" &&
    (narrowDecls(".st-compare").get("grid-template-columns") || "").includes("auto-fit"),
);

expect(
  "叠在后面那条波形只描边，拖选出来的区间有底色 + 虚线框",
  narrowDecls(".wave-ruler-ghost").get("fill") === "none" &&
    (narrowDecls(".wave-ruler-ghost").get("stroke") || "").includes("--accent") &&
    (narrowDecls(".wave-ruler-ghost").get("opacity") || "") !== "" &&
    (narrowDecls(".wave-ruler-pick").get("fill") || "").includes("rgba") &&
    (narrowDecls(".wave-ruler-pick").get("stroke-dasharray") || "") !== "" &&
    Number.parseFloat(narrowDecls(".st-pick-go").get("min-height")) >= 40,
);

expect(
  "「后面那条叠的是哪一遍」是一行能折行的说明 + 够高的下拉",
  narrowDecls(".st-ghost-pick").get("display") === "flex" &&
    (narrowDecls(".st-ghost-pick").get("flex-wrap") || "") === "wrap" &&
    Number.parseFloat(narrowDecls(".st-ghost-select").get("min-height")) >= 40,
);

expect(
  "叠在后面那一遍的落点只描边，按偏早偏晚分色",
  narrowDecls(".wave-ruler-ghost-dot").get("fill") === "none" &&
    (narrowDecls(".wave-ruler-ghost-dot").get("stroke-width") || "") !== "" &&
    (narrowDecls(".wave-ruler-ghost-dot.on").get("stroke") || "").includes("--green") &&
    (narrowDecls(".wave-ruler-ghost-dot.early").get("stroke") || "").includes("--blue") &&
    (narrowDecls(".wave-ruler-ghost-dot.late").get("stroke") || "").includes("--accent"),
);

expect(
  "只留最偏的三拍亮着，循环轮数是够高的下拉",
  Number.parseFloat(narrowDecls(".wave-ruler-ghost-dot.dim").get("opacity")) < 0.4 &&
    Number.parseFloat(narrowDecls(".st-loop-rounds select").get("min-height")) >= 40 &&
    narrowDecls(".st-loop-rounds").get("display") === "inline-flex",
);

expect(
  "落点差是细虚线 + 带描边的小字，「最近循环」是一行能折行的药丸",
  (narrowDecls(".wave-ruler-diff").get("stroke-dasharray") || "") !== "none" &&
    narrowDecls(".wave-ruler-diff").get("stroke") !== "none" &&
    Number.parseFloat(narrowDecls(".wave-ruler-diff-label").get("font-size")) <= 7 &&
    (narrowDecls(".wave-ruler-diff-label").get("paint-order") || "").includes("stroke") &&
    narrowDecls(".st-loops").get("display") === "flex" &&
    narrowDecls(".st-loops").get("flex-wrap") === "wrap" &&
    narrowDecls(".st-loop-item").get("white-space") === "nowrap" &&
    narrowDecls(".st-loop-item").get("border-radius") === "999px",
);

expect(
  "循环流水是三列（名字 / 折线 / 次数），点落点差有手型",
  narrowDecls(".loop-list").get("display") === "grid" &&
    (narrowDecls(".loop-row").get("grid-template-columns") || "").includes("1fr") &&
    Number.parseFloat(narrowDecls(".loop-row").get("min-height")) >= 40 &&
    narrowDecls(".loop-row").get("cursor") === "pointer" &&
    (narrowDecls(".loop-svg path").get("stroke") || "").includes("--green") &&
    narrowDecls(".wave-ruler-diff-hit").get("cursor") === "pointer",
);

expect(
  "跟着走的那根竖线是强调色、比波形线粗一点（长按往下听时看得到）",
  (narrowDecls(".wave-ruler-playhead").get("stroke") || "").includes("--accent") &&
    Number.parseFloat(narrowDecls(".wave-ruler-playhead").get("stroke-width")) >= 1.4,
);

expect(
  "那根竖线能拖：外面套一条看不见的粗线，鼠标上去变抓取；循环流水上的快慢用绿/橙区分",
  Number.parseFloat(narrowDecls(".wave-ruler-playhead-hit").get("stroke-width")) >= 10 &&
    narrowDecls(".wave-ruler-playhead-hit").get("cursor") === "grab" &&
    (narrowDecls(".loop-delta.up").get("color") || "").includes("--green") &&
    (narrowDecls(".loop-delta.down").get("color") || "").includes("--accent"),
);

expect(
  "音程表一行行读得下来：表格最宽 620，闯关的四个选项够高（≥ 44）",
  narrowDecls(".interval-table").get("max-width") === "620px" &&
    Number.parseFloat(narrowDecls(".interval-option").get("min-height")) >= 44,
);

expect(
  "次要按钮有自己的样子（不再露浏览器默认灰底），手机上四个选项排两列",
  px(narrowDecls(".btn-quiet").get("min-height")) === 40 &&
    (narrowDecls(".btn-quiet").get("border") || "").startsWith("1px solid") &&
    /repeat\(2,/.test(narrowDecls(".interval-options").get("grid-template-columns") || ""),
);

expect(
  "生成谱那块：技能 chips 与下拉都够 40 高，谱图能缩进卡片里",
  px(anyDecls(".generate-skills .chip").get("min-height")) >= 40 &&
    px(anyDecls(".generate-field select").get("min-height")) >= 40 &&
    (anyDecls(".generate-score img").get("max-width") || "") === "100%" &&
    anyDecls(".generate-score img").get("height") === "auto",
);

expect(
  "生成谱那块：没有能当骨架的谱时给的是一句灰字说明，不是空白",
  px(anyDecls(".generate-none").get("font-size")) <= 13 &&
    anyDecls(".generate-none").get("color") === "var(--muted)",
);

expect(
  "生成谱那块：小目标是「小目标」药丸 + 一句正文，长谱切段那行紧贴在骨架行下面",
  px(anyDecls(".generate-goal").get("font-size")) <= 13 &&
    px(anyDecls(".generate-goal-tag").get("font-size")) <= 10 &&
    (anyDecls(".generate-goal-tag").get("background") || "").includes("rgba(232, 176, 75") &&
    px(anyDecls(".generate-segments").get("margin-top")) <= 4,
);

expect(
  "生成谱那块：「只练第 N 小节」够高、「哪块肌肉」是灰字小字、候选最多那一段的小字用强调色 (v0.167.0)",
  px(anyDecls(".generate-goal-go").get("min-height")) >= 40 &&
    px(anyDecls(".generate-muscle").get("font-size")) <= 12 &&
    anyDecls(".generate-muscle").get("color") === "var(--muted)" &&
    (anyDecls(".generate-seg-hot .generate-lv").get("color") || "") === "var(--accent)",
);

expect(
  "生成谱那块：候选落点是灰字小字，存下来的卡上那行小目标跟生成面板同款 (v0.168.0)",
  px(anyDecls(".generate-cand").get("font-size")) <= 12 &&
    anyDecls(".generate-cand").get("color") === "var(--muted)" &&
    px(anyDecls(".my-goal").get("font-size")) <= 13 &&
    (anyDecls(".my-goal").get("flex-wrap") || "") === "wrap",
);

expect(
  "候选落点在谱底下一小段强调色；回执里的「再来一轮」和卡上的「只练第 N 小节」都够 40 高 (v0.169.0)",
  anyDecls(".generate-cand-mark").get("position") === "absolute" &&
    anyDecls(".generate-cand-mark").get("background") === "var(--accent)" &&
    px(anyDecls(".follow-done-again").get("min-height")) >= 40 &&
    px(anyDecls(".my-goal-go").get("min-height")) >= 40 &&
    (anyDecls(".follow-done-again-row").get("flex-wrap") || "") === "wrap",
);

expect(
  "跟练里的候选落点：没走到时是灰的、走到就换成强调色，叠在谱上但不吃点击 (v0.170.0)",
  anyDecls(".tab-score-marks").get("position") === "absolute" &&
    anyDecls(".tab-score-marks").get("pointer-events") === "none" &&
    (anyDecls(".tab-score-mark").get("background") || "") === "var(--muted)" &&
    (anyDecls(".tab-score-mark.on").get("background") || "") === "var(--accent)",
);

expect(
  "谱底下那排橙线能点：三像素的线上下各借一截当命中区，键盘也够得着 (v0.170.0)",
  anyDecls(".generate-cand-mark").get("pointer-events") === "auto" &&
    anyDecls(".generate-cand-mark").get("cursor") === "pointer" &&
    (anyDecls(".generate-cand-mark::before").get("inset") || "") === "-7px 0" &&
    (anyDecls(".generate-cand-mark:focus-visible").get("outline") || "").includes("2px"),
);

expect(
  "「落点轻响」够 40 高，两行谱的行号是小字，轮次流水那一行是够 40 高的整行按钮 (v0.171.0)",
  parseInt(anyDecls(".follow-tip-toggle").get("min-height") || "0", 10) >= 40 &&
    (anyDecls(".tab-score-rows").get("font-size") || "") === "11px" &&
    (anyDecls(".generate-rows").get("font-size") || "") === "11px" &&
    (anyDecls(".round-row").get("grid-template-columns") || "").includes("minmax(0, 1fr)") &&
    Number.parseFloat(anyDecls(".round-row").get("min-height") || "0") >= 40 &&
    (anyDecls(".round-svg path").get("stroke") || "").includes("--blue"),
);

expect(
  "「落点轻响」的频率是个够 40 高的下拉，轮次那一行有手型 (v0.172.0)",
  Number.parseFloat(anyDecls(".follow-tip-select").get("min-height") || "0") >= 40 &&
    (anyDecls(".round-row").get("cursor") || "") === "pointer",
);

expect(
  "「连练 3 轮」够 40 高，连练进度是蓝色小牌子 (v0.173.0)",
  Number.parseFloat(anyDecls(".round-batch").get("min-height") || "0") >= 40 &&
    (anyDecls(".follow-batch").get("color") || "").includes("--blue") &&
    (anyDecls(".follow-batch").get("border-radius") || "") === "999px",
);

expect(
  "曲目卡片：谱子能缩进卡片，四个按钮都够 40 高 (v0.174.0)",
  (anyDecls(".song-grid").get("display") || "") === "grid" &&
    (anyDecls(".song-grid").get("gap") || "") === "12px" &&
    Number.parseFloat(anyDecls(".song-actions .btn").get("min-height") || "0") >= 40 &&
    (anyDecls(".song-card").get("border-radius") || "") === "12px" &&
    (anyDecls(".song-card").get("display") || "") === "grid" &&
    (anyDecls(".song-tip").get("font-size") || "") === "12px",
);

expect(
  "曲目页的「练哪一段」下拉与「听两个声部一起」都够 40 高 (v0.175.0)",
  Number.parseFloat(anyDecls(".song-sections select").get("min-height") || "0") >= 40 &&
    Number.parseFloat(anyDecls(".song-sections .btn-quiet").get("min-height") || "0") >= 40 &&
    (anyDecls(".song-sections").get("display") || "") === "flex" &&
    (anyDecls(".song-sections").get("flex-wrap") || "") === "wrap",
);

expect(
  "曲目那几行左右排开，伴奏音量滑杆够 40 高，判稳那句是强调色小字 (v0.176.0)",
  (anyDecls(".song-stat-list").get("display") || "") === "grid" &&
    (anyDecls(".song-stat-list li").get("display") || "") === "flex" &&
    (anyDecls(".song-stat-list li").get("justify-content") || "") === "space-between" &&
    Number.parseFloat(anyDecls('.song-balance input[type="range"]').get("min-height") || "0") >= 40 &&
    (anyDecls(".follow-judge").get("font-size") || "") === "12px" &&
    (anyDecls(".follow-judge").get("color") || "").includes("--accent"),
);

expect(
  "曲目卡上的「整首都练过」是圆角小药丸，判稳的松紧下拉够 40 高 (v0.177.0)",
  (anyDecls(".song-badge").get("border-radius") || "") === "999px" &&
    (anyDecls(".song-badge").get("font-size") || "") === "11px" &&
    (anyDecls(".song-badge.both").get("color") || "").includes("--green") &&
    (anyDecls(".song-badge.none").get("color") || "").includes("--muted") &&
    Number.parseFloat(anyDecls(".follow-judge-level select").get("min-height") || "0") >= 40,
);

expect(
  "曲目页的筛子是一排够 40 高的 chip，筛空那句是灰字小字 (v0.178.0)",
  (anyDecls(".song-filter").get("display") || "") === "flex" &&
    (anyDecls(".song-filter").get("flex-wrap") || "") === "wrap" &&
    Number.parseFloat(anyDecls(".song-filter .chip").get("min-height") || "0") >= 40 &&
    (anyDecls(".song-empty").get("font-size") || "") === "12px" &&
    (anyDecls(".song-empty").get("color") || "").includes("--muted"),
);

expect(
  "「走通 N 次」是蓝色小药丸，上次看的那张卡有强调色描边，统计页的档位标签点得动 (v0.180.0)",
  (anyDecls(".song-whole").get("border-radius") || "") === "999px" &&
    (anyDecls(".song-whole").get("color") || "").includes("--blue") &&
    (anyDecls(".song-card.song-last").get("border-color") || "").includes("--accent") &&
    (anyDecls(".judge-tag").get("cursor") || "") === "pointer" &&
    (anyDecls(".judge-tag").get("font-size") || "") === "11px",
);

expect(
  "改完判稳档位有一句提示，走通筛子和排序都是普通 chip (v0.181.0)",
  (anyDecls(".judge-hint").get("font-size") || "") === "12px" &&
    (anyDecls(".judge-hint").get("color") || "").includes("--accent") &&
    (anyDecls(".song-filter .chip").get("min-height") || "") === "40px",
);

expect(
  "自动收尾那句是蓝色小字（跟「记下了」分开） (v0.182.0)",
  (anyDecls(".follow-auto").get("font-size") || "") === "12px" &&
    (anyDecls(".follow-auto").get("color") || "").includes("--blue"),
);

expect(
  "走过整首的角标贴在卡片右上角（蓝色），走通最多的那张卡点得动 (v0.183.0)",
  (() => {
    const corner = anyDecls(".song-ran-corner");
    const card = anyDecls(".song-card.song-ran");
    const link = anyDecls(".stat-card-link");
    return (
      corner.get("position") === "absolute" &&
      corner.get("top") === "0" &&
      corner.get("right") === "0" &&
      /--blue/.test(corner.get("color") ?? "") &&
      /--blue|88, 166, 255/.test(card.get("border-color") ?? "") &&
      link.get("cursor") === "pointer"
    );
  })(),
);

expect(
  "走通曲线是蓝色折线，「走过整首」角标点得动，排序 chip 够 40 高 (v0.184.0)",
  (() => {
    const curves = anyDecls(".whole-curves li");
    const path = anyDecls(".whole-curve-svg path");
    const corner = anyDecls(".song-ran-corner");
    const sortChip = anyDecls(".song-stat-sort .chip");
    return (
      (curves.get("grid-template-columns") || "").includes("minmax(0, 1fr)") &&
      (path.get("stroke") || "").includes("--blue") &&
      corner.get("cursor") === "pointer" &&
      sortChip.get("min-height") === "40px"
    );
  })(),
);

expect(
  "走通明细左边一条淡蓝竖线，「走过整首」角标够高且能折行 (v0.185.0)",
  (() => {
    const runs = anyDecls(".whole-runs");
    const row = anyDecls(".whole-row");
    const corner = anyDecls(".song-ran-corner");
    return (
      (runs.get("grid-column") || "") === "1 / -1" &&
      (runs.get("border-left") || "").includes("88, 166, 255") &&
      row.get("min-height") === "40px" &&
      corner.get("cursor") === "pointer" &&
      (corner.get("white-space") || "") === "nowrap"
    );
  })(),
);

expect(
  "走通明细里的「再走一遍」够 40 高，最稳那枚圈是绿色空心，角标按走通次数变亮 (v0.186.0)",
  (() => {
    const again = anyDecls(".whole-again");
    const best = anyDecls(".whole-curve-svg circle.whole-best");
    const tier2 = anyDecls('.song-ran-corner[data-ran-tier="2"]');
    const tier3 = anyDecls('.song-ran-corner[data-ran-tier="3"]');
    return (
      again.get("min-height") === "40px" &&
      (best.get("fill") || "") === "none" &&
      (best.get("stroke") || "").includes("--green") &&
      (tier2.get("background") || "").includes("88, 166, 255") &&
      (tier3.get("background") || "").includes("88, 166, 255") &&
      tier3.get("font-weight") === "600"
    );
  })(),
);

expect(
  "最稳那枚圈有透明的点击区、明细里「判过稳」是绿药丸、角标图例里的标签不绝对定位 (v0.187.0)",
  (() => {
    const name = anyDecls(".whole-name");
    const hit = anyDecls(".whole-curve-svg circle.whole-best-hit-area");
    const yes = anyDecls(".whole-judge.yes");
    const legend = anyDecls(".song-legend-chip");
    return (
      name.get("min-height") === "40px" &&
      name.get("cursor") === "pointer" &&
      (hit.get("fill") || "") === "transparent" &&
      (yes.get("background") || "").includes("63, 185, 80") &&
      (legend.get("border-radius") || "").includes("999px")
    );
  })(),
);

expect(
  "「判过稳」那格点得动、点了有描边，长按说明和「只看量过的」那句都是小字 (v0.188.0)",
  (() => {
    const judge = anyDecls(".whole-judge");
    const on = anyDecls(".whole-judge.on");
    const note = anyDecls(".whole-runs-note");
    const bestNote = anyDecls(".whole-best-note");
    return (
      (judge.get("cursor") || "") === "pointer" &&
      (judge.get("border") || "") === "0" &&
      (on.get("box-shadow") || "").includes("accent") &&
      (note.get("font-size") || "") === "12px" &&
      (bestNote.get("font-size") || "") === "12px" &&
      (bestNote.get("color") || "").includes("accent")
    );
  })(),
);

expect(
  "没走通过时图例位置是一句说明，「只看判过稳」是够 40 高的 chip (v0.189.0)",
  (() => {
    const note = anyDecls(".song-legend-note");
    const chip = anyDecls(".whole-filter .chip");
    return (
      (note.get("font-size") || "") === "12px" &&
      (note.get("color") || "").includes("muted") &&
      Number.parseInt(chip.get("min-height") || "0", 10) >= 40
    );
  })(),
);

expect(
  "长按说明里那枚「按这个速度再走一遍」够 40 高，说明本身排成一行能折行 (v0.190.0)",
  (() => {
    const note = anyDecls(".whole-best-note");
    const again = anyDecls(".whole-best-again");
    return (
      (note.get("display") || "") === "flex" &&
      (note.get("flex-wrap") || "") === "wrap" &&
      Number.parseInt(again.get("min-height") || "0", 10) >= 40 &&
      (again.get("color") || "").includes("accent")
    );
  })(),
);

// 占位句里的「去走一首」够 40 高，整句能折行（v0.191.0）
expect(
  "占位句里的「去走一首」够 40 高，整句能折行 (v0.191.0)",
  (() => {
    const note = anyDecls(".song-legend-note");
    const go = anyDecls(".song-legend-go");
    return (
      (note.get("display") || "") === "flex" &&
      (note.get("flex-wrap") || "") === "wrap" &&
      Number.parseInt(go.get("min-height") || "0", 10) >= 40 &&
      (go.get("color") || "").includes("accent")
    );
  })(),
);

// 统计页「最常练的小段」整行能点、够 40 高（v0.193.0）
expect(
  "统计页「最常练的小段」整行能点、够 40 高 (v0.193.0)",
  (() => {
    const row = anyDecls(".song-seg-row");
    return (
      Number.parseInt(row.get("min-height") || "0", 10) >= 40 &&
      // v0.201.0 起行尾多了「最近一次」按钮，行改成 flex 撑开，不再是写死的 100%
      (row.get("flex") || "").startsWith("1 1") &&
      (row.get("cursor") || "") === "pointer"
    );
  })(),
);

// 统计页「最常练的小段」按曲目分组：曲目名小一号，「划掉」那枚是 40×40 的按钮（v0.194.0）
expect(
  "统计页「最常练的小段」按曲目分组，右边的「划掉」够大、不压住文字 (v0.194.0)",
  (() => {
    const groups = anyDecls(".song-seg-groups");
    const song = anyDecls(".song-seg-song");
    const drop = anyDecls(".song-seg-drop");
    const item = anyDecls(".song-seg-item");
    const row = anyDecls(".song-seg-row");
    return (
      (groups.get("display") || "") === "grid" &&
      Number.parseInt(song.get("font-size") || "0", 10) <= 12 &&
      (drop.get("position") || "") === "absolute" &&
      Number.parseInt(drop.get("width") || "0", 10) >= 40 &&
      Number.parseInt(drop.get("height") || "0", 10) >= 40 &&
      (item.get("position") || "") === "relative" &&
      // v0.203.0 起让位交给整行：折线在行末，靠 item 的 padding-right 给「×」留一列
      (item.get("padding-right") || "").includes("42px")
    );
  })(),
);

expect(
  "「这段的逐次速度」是一条细折线：贴在行尾、强调色、不撑高行 (v0.195.0)",
  (() => {
    const curve = anyDecls(".song-seg-curve");
    const path = anyDecls(".song-seg-curve path");
    const dot = anyDecls(".song-seg-curve circle");
    return (
      Number.parseInt(curve.get("width") || "0", 10) >= 48 &&
      Number.parseInt(curve.get("height") || "0", 10) <= 24 &&
      (curve.get("margin-left") || "") === "auto" &&
      (path.get("fill") || "") === "none" &&
      (path.get("stroke") || "") === "var(--accent)" &&
      (dot.get("fill") || "") === "var(--accent)"
    );
  })(),
);

expect(
  "「这周多少分钟」是行内小链接、划掉的段整行能点、恢复两个字靠右 (v0.196.0)",
  (() => {
    const week = anyDecls(".song-seg-week");
    const mute = anyDecls(".song-seg-mute-row");
    const restore = anyDecls(".song-seg-restore");
    const note = anyDecls(".song-seg-note");
    return (
      (week.get("border") || "").includes("0") &&
      (week.get("background") || "") === "none" &&
      (week.get("cursor") || "") === "pointer" &&
      Number.parseInt(mute.get("min-height") || "0", 10) >= 40 &&
      (mute.get("border") || "").includes("dashed") &&
      (restore.get("margin-left") || "") === "auto" &&
      (restore.get("color") || "") === "var(--accent)" &&
      Number.parseInt(note.get("font-size") || "0", 10) <= 12
    );
  })(),
);

expect(
  "「这周」的每一天点得动、恢复标记是小药丸、最稳那枚是空心圈 (v0.197.0)",
  (() => {
    const day = anyDecls(".song-seg-day");
    const just = anyDecls(".song-seg-just");
    const best = anyDecls(".song-seg-curve circle.song-seg-best");
    const restored = anyDecls(".song-seg-row.just-restored");
    return (
      (day.get("cursor") || "") === "pointer" &&
      (day.get("border") || "") === "0" &&
      Number.parseInt(day.get("min-height") || "0", 10) >= 20 &&
      (just.get("border-radius") || "") === "999px" &&
      Number.parseInt(just.get("font-size") || "0", 10) <= 11 &&
      (best.get("fill") || "") === "none" &&
      Number.parseFloat(best.get("stroke-width") || "0") >= 1.4 &&
      (restored.get("border-color") || "") === "var(--green)"
    );
  })(),
);

expect(
  "折线上「最快」是蓝色小方块、「圈回」也是够高的行内按钮 (v0.198.0)",
  (() => {
    const fast = anyDecls(".song-seg-fast");
    const go = anyDecls(".song-seg-day-go");
    const row = anyDecls(".song-seg-week-list li");
    return (
      (fast.get("fill") || "") === "var(--blue)" &&
      Number.parseFloat(fast.get("opacity") || "0") >= 0.5 &&
      Number.parseInt(go.get("min-height") || "0", 10) >= 40 &&
      (go.get("cursor") || "") === "pointer" &&
      (go.get("color") || "") === "var(--accent)" &&
      (row.get("display") || "") === "flex"
    );
  })(),
);

expect(
  "曲线的图例排在列表下面、一行小字，两种标记都画得出来 (v0.200.0)",
  (() => {
    const legend = anyDecls(".song-seg-legend");
    const svg = anyDecls(".song-seg-legend svg");
    const best = anyDecls(".song-seg-legend circle.song-seg-key-best");
    const fast = anyDecls(".song-seg-legend rect.song-seg-key-fast");
    return (
      (legend.get("display") || "") === "flex" &&
      Number.parseInt(legend.get("font-size") || "0", 10) <= 12 &&
      (svg.get("overflow") || "") === "visible" &&
      (best.get("fill") || "") === "none" &&
      (fast.get("fill") || "") === "var(--blue)"
    );
  })(),
);

expect(
  "「最近一次」点得动、图例两枚能切换、没练的日子是灰的 (v0.201.0)",
  (() => {
    const last = anyDecls(".song-seg-last");
    const key = anyDecls(".song-seg-key");
    const on = anyDecls(".song-seg-key.on");
    const rest = anyDecls(".song-seg-week-rest");
    return (
      Number.parseInt(last.get("min-height") || "0", 10) >= 40 &&
      (last.get("cursor") || "") === "pointer" &&
      (last.get("text-decoration") || "").includes("underline") &&
      Number.parseInt(key.get("min-height") || "0", 10) >= 40 &&
      (on.get("color") || "") === "var(--accent)" &&
      Number.parseFloat(rest.get("opacity") || "1") <= 0.6
    );
  })(),
);

expect(
  "没练的日子能点「补一首」、「最近一次」那点是实心的 (v0.202.0)",
  (() => {
    const go = anyDecls(".song-seg-rest-go");
    const icon = anyDecls(".song-seg-rest-icon");
    const dot = anyDecls(".song-seg-curve circle.song-seg-lastdot");
    return (
      Number.parseInt(go.get("min-height") || "0", 10) >= 40 &&
      (go.get("cursor") || "") === "pointer" &&
      (icon.get("color") || "") === "var(--accent)" &&
      (dot.get("fill") || "") === "var(--accent)"
    );
  })(),
);

expect(
  "「N 次」能展开逐次记录、每行够高、最稳那枚圈有手型 (v0.203.0)",
  (() => {
    const count = anyDecls(".song-seg-count");
    const entry = anyDecls(".song-seg-entry");
    const runs = anyDecls(".song-seg-runs");
    const row = anyDecls(".song-seg-run-row");
    const best = anyDecls(".song-seg-best");
    const tag = anyDecls(".song-seg-makeup");
    return (
      Number.parseInt(count.get("min-height") || "0", 10) >= 40 &&
      (count.get("cursor") || "") === "pointer" &&
      (entry.get("display") || "") === "block" &&
      (runs.get("display") || "") === "grid" &&
      Number.parseInt(row.get("min-height") || "0", 10) >= 40 &&
      (best.get("cursor") || "") === "pointer" &&
      Number.parseFloat(tag.get("font-size") || "99") <= 11
    );
  })(),
);

expect(
  "「这周补了 N 首」点得开、补的几首每行够高、「那天」是行内小链接 (v0.204.0)",
  (() => {
    const tag = anyDecls(".song-seg-makeup");
    const makeups = anyDecls(".song-seg-makeups");
    const row = anyDecls(".song-seg-makeup-row");
    const go = anyDecls(".song-seg-makeup-go");
    const day = anyDecls(".song-seg-run-day");
    const runRow = anyDecls(".song-seg-run-row");
    return (
      (tag.get("cursor") || "") === "pointer" &&
      (tag.get("font") || "").includes("inherit") &&
      (makeups.get("display") || "") === "grid" &&
      Number.parseInt(row.get("min-height") || "0", 10) >= 40 &&
      Number.parseInt(go.get("min-height") || "0", 10) >= 40 &&
      Number.parseInt(day.get("min-height") || "0", 10) >= 40 &&
      (day.get("cursor") || "") === "pointer" &&
      // 逐次记录整行让出右边那一格给「那天」，不然两个按钮叠一起
      (runRow.get("flex") || "").startsWith("1")
    );
  })(),
);

expect(
  "逐次记录写「快 / 慢」是小字、快了用强调色；从别处跳过来的热力图格子有一圈框 (v0.205.0)",
  (() => {
    const delta = anyDecls(".song-seg-run-delta");
    const up = anyDecls(".song-seg-run-delta.up");
    const cell = anyDecls('.heat-cell[aria-current="date"]');
    return (
      Number.parseFloat(delta.get("font-size") || "99") <= 11 &&
      (up.get("color") || "").includes("var(--accent)") &&
      (cell.get("outline") || "").includes("solid") &&
      Number.parseInt(cell.get("outline-offset") || "0", 10) >= 1
    );
  })(),
);

expect(
  "慢得最多的那一遍点红点、补账里的曲名点得动、热力图小结带补账 (v0.206.0)",
  (() => {
    const dot = anyDecls(".song-seg-run-slow");
    const name = anyDecls(".song-seg-makeup-name");
    const summary = anyDecls(".heat-makeup");
    return (
      Number.parseInt(dot.get("width") || "0", 10) >= 4 &&
      Number.parseInt(dot.get("height") || "0", 10) >= 4 &&
      (dot.get("background") || "").includes("var(--red)") &&
      (name.get("cursor") || "") === "pointer" &&
      Number.parseInt(name.get("min-height") || "0", 10) >= 40 &&
      (summary.get("color") || "").includes("var(--green)")
    );
  })(),
);

expect(
  "「最慢一遍」写出来、补账小结点得动、快慢数字像能点 (v0.207.0)",
  (() => {
    const tag = anyDecls(".song-seg-run-slow-tag");
    const summary = anyDecls(".heat-makeup");
    const delta = anyDecls(".song-seg-run-delta");
    return (
      (tag.get("color") || "").includes("var(--red)") &&
      Number.parseInt(tag.get("font-size") || "99", 10) <= 11 &&
      (summary.get("cursor") || "") === "pointer" &&
      Number.parseInt(summary.get("min-height") || "0", 10) >= 40 &&
      (delta.get("border-bottom") || "").includes("dotted")
    );
  })(),
);

expect(
  "练习页「本周最该补的一天」是一行灰盒子，右边「补一首」够高；逐拍药丸能点 (v0.210.0)",
  (() => {
    const gap = anyDecls(".practice-gap");
    const go = anyDecls(".practice-gap-go");
    const beat = anyDecls(".song-seg-beat");
    return (
      (gap.get("display") || "") === "flex" &&
      (gap.get("flex-wrap") || "") === "wrap" &&
      Number.parseInt(gap.get("min-height") || "0", 10) >= 40 &&
      Number.parseInt(go.get("min-height") || "0", 10) >= 40 &&
      (beat.get("cursor") || "") === "pointer" &&
      (beat.get("font") || "").includes("inherit")
    );
  })(),
);

expect(
  "逐拍一串小药丸、「抢」用强调色、补账勾是 20px 小方块、明细里的补一首够高 (v0.209.0)",
  (() => {
    const beat = anyDecls(".song-seg-beat");
    const early = anyDecls(".song-seg-beat.early");
    const check = anyDecls(".song-seg-makeup-check");
    const go = anyDecls(".heat-detail-go");
    return (
      (beat.get("border-radius") || "") !== "" &&
      Number.parseFloat(beat.get("font-size") || "0") <= 11 &&
      (early.get("color") || "").includes("var(--accent)") &&
      Number.parseFloat(check.get("width") || "0") === 20 &&
      Number.parseInt(go.get("min-height") || "0", 10) >= 40
    );
  })(),
  "「最慢一遍」是能聚焦的按钮、本周最该补的那天一行两个入口 (v0.208.0)",
  (() => {
    const slow = anyDecls(".song-seg-run-slow-btn");
    const day = anyDecls(".heat-gap-day");
    const go = anyDecls(".heat-gap-go");
    return (
      (slow.get("cursor") || "") === "pointer" &&
      Number.parseInt(slow.get("min-height") || "0", 10) >= 40 &&
      Number.parseInt(day.get("min-height") || "0", 10) >= 40 &&
      (go.get("color") || "").includes("var(--accent)")
    );
  })(),
);

expect("「上次停在第几节」能点、循环时放大的波形是强调色轮廓、竖线够清楚 (v0.212.0)", (() => {
  const stopped = anyDecls(".song-seg-makeup-stopped");
  const wave = anyDecls(".song-seg-beat-wave");
  const wavePath = anyDecls(".song-seg-beat-wave path");
  const head = anyDecls(".song-seg-beat-playhead");
  return (
    parseFloat(stopped.get("min-height") || "0") >= 40 &&
    stopped.get("cursor") === "pointer" &&
    wave.get("display") === "block" &&
    wavePath.get("fill") === "var(--accent)" &&
    head.get("stroke") === "var(--text)"
  );
})());
expect("波形上「该落的位置」是灰虚线、「实际落的位置」用强调色；卡上「上次停在第 N 节」是小字链接 (v0.213.0)", (() => {
  const grid = anyDecls(".song-seg-beat-grid");
  const hit = anyDecls(".song-seg-beat-hit.early");
  const bar = anyDecls(".song-lastbar");
  return (
    grid.get("stroke") === "var(--muted)" &&
    (grid.get("stroke-dasharray") || "") !== "" &&
    hit.get("stroke") === "var(--accent)" &&
    bar.get("cursor") === "pointer" &&
    bar.get("font-size") === "11px"
  );
})());
expect("波形上的两根线能拖：光标是左右箭头，容差带是淡黄、不挡波形，练习页的「上次停在第几节」够高 (v0.214.0)", (() => {
  const tune = anyDecls(".song-seg-beat-tune");
  const band = anyDecls(".song-seg-beat-band");
  const lastbar = anyDecls(".practice-gap-lastbar");
  return (
    tune.get("cursor") === "ew-resize" &&
    tune.get("fill") === "transparent" &&
    (band.get("fill") || "").startsWith("rgba(232, 176, 75") &&
    (parseFloat(lastbar.get("min-height") || "0") >= TAP_MIN)
  );
})());

expect("「整套都挪」点得动、「调过 N 拍」是小字、跟练回执里的小波形能拖 (v0.215.0)", (() => {
  const apply = anyDecls(".song-seg-beat-apply");
  const tuned = anyDecls(".song-seg-day-tuned");
  const svg = anyDecls(".beat-tune-svg");
  const grab = anyDecls(".beat-tune-grab");
  return (
    apply.get("cursor") === "pointer" &&
    parseFloat(apply.get("min-height") || "0") >= TAP_MIN &&
    tuned.get("font-size") === "11px" &&
    (svg.get("max-width") || "").includes("420") &&
    grab.get("cursor") === "ew-resize"
  );
})());

expect("跟练的容差比例条、整套挪的精确输入、谱上的容差带都够用 (v0.216.0)", (() => {
  const track = anyDecls(".follow-tol-track");
  const band = anyDecls(".follow-tol-band");
  const exact = anyDecls(".beat-tune-exact");
  const set = anyDecls(".beat-tune-set");
  const tol = anyDecls(".tab-score-tol");
  const list = anyDecls(".song-seg-tuned-list");
  return (
    (track.get("max-width") || "").includes("320") &&
    (band.get("background") || "").includes("232, 176, 75") &&
    parseFloat(exact.get("min-height") || "0") >= TAP_MIN &&
    parseFloat(set.get("min-height") || "0") >= TAP_MIN &&
    tol.get("pointer-events") === "none" &&
    list.get("list-style") === "none"
  );
})());

console.log(`\n${checked - failures.length}/${checked} 项通过`);if (failures.length) {  
console.log(`失败：${failures.join("、")}`);
  process.exit(1);
}
