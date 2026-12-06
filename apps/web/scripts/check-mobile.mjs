// 手机端布局检查（Playwright + WebKit）：三个尺寸各跑一遍 8 个页面，
// 抓「横向溢出」「触控目标太小」「文字被截断」这三类只有真机才会暴露的问题。
// 用法：node apps/web/scripts/check-mobile.mjs [url]
// 需要先 `npx playwright install webkit`（约 90MB，只装一次）。
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { webkit, devices } from "playwright";

const BASE = process.argv[2] ?? "http://127.0.0.1:5186";
// 相对脚本定位，别依赖 cwd（`pnpm --filter @guitar/web` 跑时 cwd 是 apps/web）
const OUT = fileURLToPath(new URL("../.tmp", import.meta.url));

// Playwright 启动浏览器要在临时目录里建 artifacts 目录；受限环境（pnpm 子进程）里
// 用户 Temp 不可写会报 `EPERM: operation not permitted, mkdtemp ...`，
// 所以把临时目录指到项目里的 .tmp（和截图放在一起）。
mkdirSync(join(OUT, "playwright"), { recursive: true });
process.env.TMPDIR = join(OUT, "playwright");
process.env.TMP = process.env.TMPDIR;
process.env.TEMP = process.env.TMPDIR;
const TABS = ["练习", "节奏", "曲目", "和弦", "音阶", "乐理", "音阶游戏", "调音", "扒谱", "统计", "设置"];
const VIEWPORTS = [
  { name: "iPhone 15", ...devices["iPhone 15"] },
  { name: "Pixel 9", ...devices["Pixel 9"] },
  { name: "iPad", viewport: { width: 768, height: 1024 }, deviceScaleFactor: 2, isMobile: false, hasTouch: true },
];

mkdirSync(OUT, { recursive: true });

const failures = [];
const check = (ok, label, detail) => {
  if (ok) {
    console.log(`  ✔ ${label}`);
  } else {
    failures.push(`${label}：${detail}`);
    console.log(`  ✖ ${label} — ${detail}`);
  }
};

const browser = await webkit.launch();

for (const device of VIEWPORTS) {
  const context = await browser.newContext({ ...device, locale: "zh-CN" });
  const page = await context.newPage();
  page.on("console", (message) => {
    if (message.type() === "error") console.log(`  [console] ${message.text().slice(0, 120)}`);
  });

  // 固定深色：这套检查量的是布局与不溢出，颜色别跟着系统飘
  await page.addInitScript(() => {
    localStorage.setItem("guitar.settings.v1", JSON.stringify({ theme: "dark" }));
  });

  await page.goto(BASE, { waitUntil: "networkidle" });
  await page.waitForTimeout(800);
  const know = page.getByRole("button", { name: "知道了" });
  if (await know.count()) await know.first().click();
  await page.waitForTimeout(300);

  console.log(`\n${device.name}（${device.viewport.width}×${device.viewport.height}）`);

  // 手机上换成底部导航：四个常用入口 + 「更多」，顶部那排 Tab 收起来
  const PRIMARY = ["练习", "节奏", "乐理", "统计"];

  async function goTab(label) {
    if (PRIMARY.includes(label)) {
      await page.locator(".bottom-nav button", { hasText: label }).first().click();
      return;
    }
    await page.locator(".bottom-nav button", { hasText: "更多" }).first().click();
    await page.waitForTimeout(200);
    await page.locator(".more-sheet .more-item", { hasText: label }).first().click();
  }

  const nav = await page.evaluate(() => {
    const bar = document.querySelector(".bottom-nav");
    if (!bar) return null;
    const rect = bar.getBoundingClientRect();
    const items = [...bar.querySelectorAll("button")].map((node) => {
      const box = node.getBoundingClientRect();
      return { text: node.textContent.trim(), h: Math.round(box.height), w: Math.round(box.width) };
    });
    const main = document.querySelector(".app-main");
    return {
      top: Math.round(rect.top),
      vh: window.innerHeight,
      items,
      pad: main ? getComputedStyle(main).paddingBottom : "0px",
      tabsHidden: getComputedStyle(document.querySelector(".tabs")).display === "none",
    };
  });

  check(Boolean(nav), "底部导航存在", "没找到 .bottom-nav");
  if (nav) {
    check(nav.tabsHidden, "顶部 Tab 在手机上收起", "nav.tabs 还显示着");
    check(nav.items.length === 5, "底部导航 5 个入口", `实际 ${nav.items.length} 个`);
    check(nav.items.every((item) => item.h >= 44), "底部导航每项 ≥44 高", JSON.stringify(nav.items));
    check(nav.top > nav.vh - 140, "底部导航贴在屏幕底部", `top ${nav.top} / 视口 ${nav.vh}`);
    check(parseFloat(nav.pad) >= 60, "正文给底部导航留了位置", `padding-bottom ${nav.pad}`);
  }

  await page.locator(".bottom-nav button", { hasText: "更多" }).first().click();
  await page.waitForTimeout(250);
  const sheetItems = await page.locator(".more-sheet .more-item").count();
  check(sheetItems === 7, "「更多」里 7 个入口", `实际 ${sheetItems} 个`);
  // v0.135.0：六项分三组，每项带一句「点进去是干什么的」
  const sheetGroups = await page.evaluate(() => ({
    titles: [...document.querySelectorAll(".more-sheet .more-group-title")].map((node) =>
      node.textContent.replace(/\s+/g, " ").trim(),
    ),
    hints: [...document.querySelectorAll(".more-sheet .more-item-hint")].map((node) =>
      node.textContent.trim(),
    ),
    panel: (() => {
      const box = document.querySelector(".more-sheet .more-panel")?.getBoundingClientRect();
      return box ? Math.round(box.height) : 0;
    })(),
    vh: window.innerHeight,
  }));
  check(
    sheetGroups.titles.length === 3 &&
      sheetGroups.titles[0].startsWith("练琴") &&
      sheetGroups.titles[1].startsWith("工具") &&
      sheetGroups.titles[2].startsWith("其它"),
    "「更多」分成练琴 / 工具 / 其它三组",
    JSON.stringify(sheetGroups.titles),
  );
  check(
    sheetGroups.hints.length === 7 && sheetGroups.hints.every((hint) => hint.length >= 4),
    "「更多」每一项都带一句说明",
    JSON.stringify(sheetGroups.hints),
  );
  check(
    sheetGroups.panel > 0 && sheetGroups.panel <= sheetGroups.vh,
    "「更多」面板没顶出屏幕",
    `面板 ${sheetGroups.panel} / 视口 ${sheetGroups.vh}`,
  );
  await page.locator(".more-sheet .more-item", { hasText: "设置" }).first().click();
  await page.waitForTimeout(600);
  check((await page.locator(".more-sheet").count()) === 0, "从「更多」选完会关掉浮层", "浮层还在");
  check((await page.locator(".settings-row").count()) > 0, "「更多」里能进设置", "设置页没出现");

  for (const tab of TABS) {
    await goTab(tab);
    await page.waitForTimeout(tab === "节奏" || tab === "乐理" ? 1800 : 900);

    const metrics = await page.evaluate(() => {
      const doc = document.documentElement;
      const vw = window.innerWidth;
      const offenders = [...document.querySelectorAll("main *")]
        .map((node) => {
          const rect = node.getBoundingClientRect();
          return { cls: String(node.className ?? node.tagName).slice(0, 40), right: Math.round(rect.right), w: Math.round(rect.width) };
        })
        .filter((item) => item.right > vw + 1 && item.w > 24)
        .slice(0, 4);
      // 热力图的格子是日历格（52 周 × 40px 放不下），不按 40×40 的点按目标要求；
      // 它另有 aria-label、方向键和「点开看明细」这条路。
      // 「今天练过」是标题里的一枚小标签（v0.116.0），旁边还有整块的「已勾」按钮可点。
      // 「最稳 11-20」也是文字里的一枚药丸（v0.150.0），同一条曲线上点那个点一样能看能听。
      // 「严格 / 按默认」这类判稳档位标签（v0.180.0）夹在一行文字里，点一下换一档，
      // 和它同一行还有文字说明，不按 40×40 的点按目标要求。
      // 「走过整首」是卡片右上角的角标（v0.183.0，v0.184.0 起可点），同一张卡里还有
      // 「整首连弹」那个大按钮，走的是同一条路。
      // 「上次只练 第 2–3 小节」（v0.192.0）是那行角标里的一个小按钮，同一张卡里
      // 照样有「整首连弹」这个大按钮，点它也能到同一处。
      const smallButtons = [...document.querySelectorAll("main button, main .btn")]
        .filter(
          (node) =>
            !node.classList.contains("heat-cell") &&
            !node.classList.contains("pb-done-tag") &&
            !node.classList.contains("steady-best-tag") &&
            !node.classList.contains("judge-tag") &&
            !node.classList.contains("song-ran-corner") &&
            !node.classList.contains("song-seg") &&
            // 行内的小链接（v0.196.0）：这一行本身还有「段」和「×」两处够大的落点
            !node.classList.contains("song-seg-week") &&
      !node.classList.contains("song-seg-day-tuned") &&
            // 曲目卡标题旁的小链接（v0.213.0）：卡里另有「整首连弹」「上次只练」两处主按钮
            !node.classList.contains("song-lastbar") &&
        // 逐拍药丸和补账的小方框（v0.210.0）：它们本来就是密集小件——逐拍要能在
        // 一排里并排看清「第几拍抢/拖」，补账勾要跟日期挤一行；整行的「那天」「接着补」才是主落点
        !node.classList.contains("song-seg-beat") &&
        !node.classList.contains("song-seg-makeup-check") &&
            !node.classList.contains("song-row-seg"),
        )
        .filter((node) => {
          const rect = node.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0 && (rect.width < 40 || rect.height < 40);
        })
        .map((node) => `${String(node.className).slice(0, 24)}:${Math.round(node.getBoundingClientRect().width)}×${Math.round(node.getBoundingClientRect().height)}`)
        .slice(0, 4);
      return { vw, scrollW: doc.scrollWidth, scrollH: doc.scrollHeight, offenders, smallButtons };
    });

    const overflow = metrics.scrollW - metrics.vw;
    check(overflow <= 1, `${tab}：不横向溢出`, `scrollWidth ${metrics.scrollW} > 视口 ${metrics.vw}（多 ${overflow}px）${JSON.stringify(metrics.offenders)}`);
    check(
      metrics.smallButtons.length === 0,
      `${tab}：按钮不小于 40×40`,
      metrics.smallButtons.join("、"),
    );

    if (["练习", "节奏", "乐理"].includes(tab)) {
      await page.screenshot({ path: `${OUT}/mobile-${device.name.replace(/\s+/g, "")}-${tab}.png` });
    }

    // 乐理在手机上先是目录，点一节只看那一节
    if (tab === "乐理") {
      const tocCount = await page.locator(".lesson-toc-item").count();
      check(tocCount === 12, "乐理：目录里有 12 节", `实际 ${tocCount} 节`);
      await page.locator(".lesson-toc-item").first().click();
      await page.waitForTimeout(600);
      const opened = await page.evaluate(() => ({
        visible: [...document.querySelectorAll(".theory .lesson")].filter((node) => !node.hidden).length,
        head: document.querySelector(".lesson-toc-head")?.textContent?.trim() ?? "",
      }));
      check(opened.visible === 1, "乐理：点一节只显示这一节", `可见 ${opened.visible} 节`);
      check(opened.head.includes("第 1 节"), "乐理：单节模式显示节号与标题", opened.head);
    }

    // 节奏页在手机上要折叠：首屏不该是两万像素的长卷
    if (tab === "节奏") {
      const collapsedHeight = metrics.scrollH;
      const cardsBefore = await page.locator(".drill-card:visible").count();
      await page.locator(".block-toggle").first().click();
      await page.waitForTimeout(500);
      const cardsAfter = await page.locator(".drill-card:visible").count();
      const limit = device.viewport.width <= 430 ? 6000 : 12000;
      check(
        collapsedHeight < limit && cardsAfter > cardsBefore,
        "节奏：窄屏默认折叠，点开一块才出卡片",
        `高 ${collapsedHeight}px（上限 ${limit}），卡片 ${cardsBefore} → ${cardsAfter}`,
      );

      // 跟练在手机上要铺满整屏，而不是缩在卡片里
      await page.locator(".drill-card button", { hasText: "跟练" }).first().click();
      await page.waitForTimeout(600);
      const followBox = await page.evaluate(() => {
        const panel = document.querySelector(".follow");
        if (!panel) return null;
        const rect = panel.getBoundingClientRect();
        return {
          top: Math.round(rect.top),
          h: Math.round(rect.height),
          pos: getComputedStyle(panel).position,
          vh: window.innerHeight,
        };
      });
      check(Boolean(followBox), "跟练面板能打开", "没找到 .follow");
      if (followBox) {
        check(
          followBox.pos === "fixed" && followBox.top <= 1 && followBox.h >= followBox.vh - 2,
          "手机上跟练铺满整屏",
          JSON.stringify(followBox),
        );
        await page.locator(".follow button", { hasText: "收起" }).first().click();
        await page.waitForTimeout(300);
      }
    }
  }

  // 计划里有一条「带谱的加餐」（v0.118.0）：运行时现画的谱曾经用内联 600px 宽把整页撑宽，
  // 而上面 10 个页面里没有这种状态，所以单独造一次。
  await page.evaluate(() => {
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    const tab = {
      beatsPerBar: 4,
      bars: 1,
      notes: [
        { s: 3, f: 0, beat: 0, dur: 1 },
        { s: 3, f: 1, beat: 1, dur: 1 },
        { s: 3, f: 2, beat: 2, dur: 1 },
        { s: 3, f: 3, beat: 3, dur: 1 },
      ],
    };
    localStorage.setItem(
      "guitar.plan.v1",
      JSON.stringify([
        { id: "extra-mobile1", date: today, title: "窄屏谱图", tab, meter: "4/4", bpm: 70, addedAt: Date.now() },
      ]),
    );
  });
  await page.goto(`${BASE}#practice`, { waitUntil: "networkidle" });
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForTimeout(2200);
  const planMetrics = await page.evaluate(() => {
    const doc = document.documentElement;
    const img = document.querySelector(".practice-extra img.tab-score");
    const holder = document.querySelector(".practice-extra");
    return {
      vw: window.innerWidth,
      scrollW: doc.scrollWidth,
      imgW: img ? Math.round(img.getBoundingClientRect().width) : 0,
      holderW: holder ? Math.round(holder.getBoundingClientRect().width) : 0,
    };
  });
  check(
    planMetrics.scrollW - planMetrics.vw <= 1,
    "加餐里有谱：整页不横向溢出",
    `scrollWidth ${planMetrics.scrollW} > 视口 ${planMetrics.vw}`,
  );
  check(
    planMetrics.imgW > 0 && planMetrics.imgW <= planMetrics.holderW,
    "加餐里有谱：谱图缩到容器宽，不按位图 600px 撑开",
    `图 ${planMetrics.imgW} / 容器 ${planMetrics.holderW}`,
  );
  await page.evaluate(() => localStorage.removeItem("guitar.plan.v1"));

  await context.close();
}

await browser.close();

if (failures.length) {
  console.log(`\n手机端检查未通过：${failures.length} 项`);
  for (const failure of failures) console.log(`  - ${failure}`);
  process.exit(1);
}
console.log(`\n手机端检查全部通过（WebKit，三个尺寸 × ${TABS.length} 个页面 + 「加餐里有谱」那一次）`);
