# AGENTS.md — easy-pi

本文件是根 `AGENTS.md` 的补充，**只在改动这个项目的界面 / 皮肤时参考**。目录结构、技术选型、测试与发布规矩仍按根 `AGENTS.md`。

## 皮肤清单与状态

扩展新皮肤前先来这张表对一下现状。`id` 就是 `public/js/app.js` 里 `SKINS` 的 id，也是 `public/styles.css` 里 `data-skin` 的取值；预览文件放在 `skin_preview/`，双击即可打开，不连会话、不改项目代码。

**一套 = 明 + 暗两份，缺一不可。** 预览页面共用 `skin_preview/_preview.css`（布局与变量消费）和 `skin_preview/_preview.js`（静态示例骨架与顶部「切到明色 / 切到暗色」切换，直接用 `<script src>` 保持 `file://` 双击离线可用）。每个皮肤 HTML 只放自己暗色 `:root` 与明色 `html[data-mode="light"]` 两段配色变量，**默认打开是明色**，点按钮切暗色。

| 皮肤 | id | 预览文件 | 状态 | 一句话样子 |
| --- | --- | --- | --- | --- |
| 简约灰阶 | `codex` | `skin_preview/简约灰阶.html` | 已实现（默认） | 参考 codex-webui，白色 / 炭灰底、灰色侧栏、圆形发送键 |
| 单色反差 | `classic` | `skin_preview/单色反差.html` | 已实现 | 纯黑白 + 柠黄，直角 + 白线 + 硬投影 |
| 赭红纸本 | `paper` | `skin_preview/赭红纸本.html` | 已实现 | 暖纸底 + 赭红，细线排版感 |
| 赛博终端 | `cyber` | `skin_preview/赛博终端.html` | 已实现 | 冷黑底 + 电光青，直角 + CRT 扫描线 |
| 蓝调海盐 | `sea-salt` | `skin_preview/蓝调海盐.html` | 已实现 | 冷蓝灰 + 深青，扁平瓷面 + 大圆角 |
| 极光玻璃 | `aurora` | `skin_preview/极光玻璃.html` | 已实现 | 渐变极光底 + 玻璃模糊层 |
| 薄荷陶瓷 | `mint` | `skin_preview/薄荷陶瓷.html` | 已实现 | 薄荷 / 奶油 / 桃粉，浮雕感 |
| 旧备份薄荷（无正式名） | `mint-clay` | 无 | 已废弃 | 只留在 `SKIN_ALIASES` 里做迁移，选到它会自动落到 `mint`；别再给它写 CSS 或预览 |

**待实现：目前为空。** 想到新皮肤时，先在上表加一行标「待实现」，照下面两节做完浅 / 深两套并补上预览文件，再改成「已实现」。

预览文件是静态视觉稿，配色抄自 `public/styles.css`，不会跟着代码自动变。以后改了某套皮肤的实际配色，记得同步改对应预览文件 `<style>` 里那两段：`/* ===== 皮肤名 · id · 暗色（点按钮切换） ===== */` 和紧随其后的 `/* ===== 皮肤名 · id · 明色（默认） ===== */`。**两段都要改**，只需更新对应的 CSS 变量。

## 皮肤是怎么工作的

- 皮肤 = 一套 CSS 变量。`html[data-skin="<id>"]` 定义形状（`--radius`、`--radius-lg`、`--border-width`、`--brand-radius`），`html[data-skin="<id>"][data-theme="light|dark"]` 定义颜色。
- 每个 `data-skin` 块**必须浅色、深色两套都给**；只给一套会掉回基础配色，看起来像「皮肤只改了一半」。
- 皮肤 id 与菜单名登记在 `public/js/app.js` 的 `SKINS`；改 id 要在 `SKIN_ALIASES` 里加迁移，否则已选过的人会被重置。
- 几个容易误解的变量：`--ink` 是描边色（基础规则里 `border: var(--border-width) solid var(--ink)` 有 30 多处），`--paper` 是输入框 / 排队区的底色，`--bg-hover` 是「悬停底色」，`--accent-fg` 是「压在 `--accent` 和 `--bg-hover` 上的前景色」。
- `--bg-hover` 与 `--accent-fg` 必须过 AAA（对比度 ≥ 7）。`tests/skill-invoke.test.mjs`、`tests/attachment-compact.test.mjs` 会逐个块检查。

## 加一套新皮肤的检查清单

按顺序过一遍，每条都对应一次真实踩过的坑：

1. **左下角「工作区」按钮**：基础规则里 `.workspace:hover` 只把底色换回 `--paper`、边框换回 `--ink`，等于零变化。每套皮肤都要自己写一条 `.workspace:hover`，并一起覆盖 `.ws-name` / `.ws-icon` / `.ws-caret` 的颜色。
2. **「N 个文件已更改」卡片**的基础样式已设 `.turn-list { padding: 0 }` 和 `.turn-file { padding: 10px 16px }`。新皮肤要保留这个效果，避免悬停底色上下留边。
3. **两处图标圆角只设 `--brand-radius`，而且给比例不给像素**：`.brand-mark`（左上角品牌，26px）、`.empty-mark`（空对话大图标，56px）共用这一个变量。两处尺寸差一倍，写同一个像素值必然「小的看着圆、大的看着方」（8px 在 26px 上快成圆，在 56px 上只是个小角）。默认 `0`；要圆就写 `14.3%` / `38.5%` / `50%` 这种比例。`0` 和 `50%` 两个端点不受尺寸影响，其余都要按比例给。**别在皮肤里另写 `.brand-mark` 的 `border-radius`**，那会让两处再次脱钩。
4. **π 图标被压黑**：`.brand-mark img`、`.empty-mark img` 上都有 `filter: brightness(0)`。`--brand-tile` 一旦用深色（浅色皮肤的深青、深色皮肤的深蓝），黑 π 就看不见，要补 `filter: none`（参考 `aurora` 深色那两条）。
5. **悬浮侧栏要补拖动热区**：给 `.app` 加外边距让侧栏「浮起来」之后，`.sidebar-resizer` 还是按原来的轨道位置算，热区会和侧栏边缘差一个边距。
6. **扁平皮肤不要外投影**：靠细线、留白、底色区分层级；别留 `box-shadow` 的柔影。
7. **发送键跟随主题色**，并且 `[disabled]` 与 `.is-stop`（停止中）两个状态要单独覆盖，否则会被皮肤规则盖掉。
8. **浅色 / 深色都要看一眼**：浅色下容易「按钮和侧栏同底色，只剩一根 1px 线」，深色下容易「深色字压深色底」。

## ⚠️ 会话行悬停：最容易反复踩的一个坑

侧栏每一行的结构是：

```html
<div class="session-wrap">
  <button class="session-item">…标题、时间戳…</button>
  <button class="session-action pin|archive|more">…</button>   <!-- 兄弟节点，绝对定位盖在行右侧 -->
</div>
```

置顶、归档、更多按钮和 `.session-item` 同级。选中时，`sessionItemHtml` 和 `searchHitHtml` 会同时给 `.session-wrap` 和 `.session-item` 加上 `.active`。

- 未选中行的前景色和背景色都用 `.session-wrap:not(.active):hover` 判断。鼠标移到右侧按钮时，标题仍要清晰可见。
- 选中行静止时，操作按钮使用 `--text-selected`。悬停或键盘聚焦时，图标改用 `--accent-fg`。
- 未选中行的按钮还要用 `color-mix(in srgb, var(--bg-hover) 78%, var(--accent-fg))` 区分按钮和行底色，保留无描边的样式。

改这一段之前先读 `tests/session-sidebar.test.mjs`。它会检查选中标记和各状态下生效的颜色，改结构时要同步核对。

## 改完怎么验

```bash
npm run check                          # node --check 过一遍所有 JS
node --test tests/session-sidebar.test.mjs   # 会话行悬停与图标颜色的回归
```

再确认 `public/styles.css` 的大括号成对（`{` 和 `}` 数量相等）。视觉最终得人眼看，不要用无头浏览器。

## 曾经的两组红灯（已处理）

- 极光玻璃浅色的悬停对比度：`--bg-hover` 从 `#0d7a86` 调深到 `#085a64`，和 `--accent-fg: #f5fdff` 的对比度到 7.67，满足 AAA。改悬停底色会影响所有 hover 场景，换皮肤配色后要人眼再看一眼。
- `tests/brand-mark.test.mjs` 两条：极光玻璃深色那句 `filter: none` 是刻意例外（深色底上黑 π 看不见）。测试改成只检查**不带皮肤前缀的全局规则**，并显式核「只允许这一条例外」。

改测试判定口径前仍要先跟作者确认；不要为了让测试变绿就删断言。
