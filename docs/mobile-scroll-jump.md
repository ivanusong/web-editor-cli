# 移动端滚动跳变排查：代码块懒加载高度差

2026-12-20 定位并修复。现象：移动端上下滚动文档（如中文 README 中继段落附近）时，页面偶尔整体向上/向下跳一下。

## 根因链条

1. **代码块懒加载**（`@milkdown/components` code-block node-view，上游机制）：
   - 离屏时代码块是占位 `<pre class="milkdown-code-block-placeholder">`；
   - 共享 `IntersectionObserver`（`rootMargin: 200px`）检测到进入视口 ±200px 才异步创建 CodeMirror 实例；
   - 离屏超过 `TEARDOWN_DELAY = 5000ms` 后销毁 CM，回到占位符，并用 `min-height` 保持销毁前高度。
2. **两种状态高度不一致**：上游占位符是 `white-space: pre-wrap; word-break: break-all`（长行换行），CM 内容是 `pre`（不换行）。字体/行高/内边距已被 theme.css 统一，差异只来自换行。实测中文 README：配置示例块占位 676px vs CM 441px（差 235px），`wedit notes.md --share` 块差 43px。
3. **`min-height` 保不住更高的占位符**：销毁时若占位符比保持值更高，盒子照样长高。
4. **切换发生在视口上方时，下方内容整体位移**。`html { overflow-anchor: none }` 禁用了滚动锚定；实测即使改为 `auto` 也无效——整篇文档在 contenteditable 内，Chrome 不会从中选锚点，scrollY 不做补偿。

「有时候跳」的原因：只有异步切换瞬间块恰好位于视口上方才可见（取决于滚动速度、IO 回调时机、5 秒销毁窗口）。中继段落密集分布 3 个代码块、上方紧邻全文最大的配置示例块，因此最易触发。向上跳 = 重初始化收缩；向下跳 = 滚过 5 秒后销毁膨胀。

## 复现与验证方法

桌面 Chrome + 430px 视口即可复现（机制与指针类型无关；触屏路径差异已另行核对代码）：

1. `wedit README.zh-CN.md -d --no-open --json` 打开会话。
2. 注入监测：对每个 `.milkdown-code-block` 挂 `ResizeObserver` 记录高度/位置/是否含 `.cm-editor`；rAF 循环记录参考标题（「中继」）的 `rect.top`，当 `scrollY` 不变而 `rect.top` 突变 >1.5px 时记为 SHIFT。
3. 阶梯滚动：0 → 3300 → 4400，停 7 秒（触发销毁），再上行 4000 → 3600 → 3000。
4. 修复前每轮出现 ±235.5px 的 SHIFT；注入修复 CSS 后重跑完整循环 + 快速上下滚动，SHIFT 为 0，且销毁/重初始化前后块高度逐一相等（441/77/98）。

## 修复

theme.css 中让占位符与 CM 渲染一致（不换行 + 自身横向滚动），高度差归零，任何切换都不再位移：

```css
.wedit-editor-host .milkdown .milkdown-code-block .milkdown-code-block-placeholder {
  white-space: pre;
  word-break: normal;
  overflow-x: auto;
}
```

选择器特异性 (0,4,0) 高于上游编译后的 (0,2,0)，无需 `!important`。占位符与 CM 状态视觉一致（都不换行、长行横向滚动）。

## 升级注意

- 修复依赖「占位符与 CM 字体度量一致」这一前提（theme.css 的统一字体规则）。升级 Milkdown/Crepe 后若跳变复发，先复查两种状态的 computed `font-size/line-height/padding/white-space` 是否仍一致。
- 上游常量：`rootMargin 200px`、`TEARDOWN_DELAY 5000ms`，均无配置项；不要尝试用 `overflow-anchor` 解决此类跳变（contenteditable 内无有效锚点，已实测）。