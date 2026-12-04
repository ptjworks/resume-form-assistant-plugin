# 控件识别实验语料（#301）

决策实验：插件手写的控件代码认不出某个下拉、日期、级联、联想框时，只把控件附近的页面结构（不带用户资料）交给模型，
模型能不能可靠地指出该点哪里打开、选项在哪一块、选中的值显示在哪。脚本是 `scripts/eval-control-recognition.mjs`，
测试是 `tests/eval-control-recognition.test.js`。语料里的文字都是编的。

## 用例

`cases/<用例>/` 每个一份：

- `before.html`、`after.html`：点开前、点开后的页面（联想框是打了几个字之后）。在 Playwright 的 Chromium 里渲染后保存的 body，
  去掉了脚本、样式和 svg 里的图形；每个元素带 `data-k` 编号（点开后新出现的以 `n` 开头，再往后的 `p`、`q`、`r`），
  `data-vis="0"` 是人看不见的（不占位置、隐藏、透明、零尺寸裁掉），`data-rv="0"` 是照 content.js 的 isVisible 看不见的，
  `data-rect` 是 Chromium 量到的位置和大小，输入框里的字记在 `data-sim-value`，跨域框架带 `data-xo="1"`。
- `sim-*.html`：之后每一步（选年份、点选项、点确定……）的样子，只给现有代码的核对用，不给模型看。
- `expected.json`：人工标注。`anchor` 是控件的输入框或触发元素；`kind`、`trigger`、`input`、`display`、`dateMethod` 列出算对的答案
  （CSS 选择器，`~` 开头表示这个元素和它里面的元素都算，`null` 表示可以不答）；`options` 是全部选项行，
  弹层答的是装着全部选项、不装着控件本身的那一层就算对，选项答的是其中一行（或行里的元素）就算对。
  `giveUp` 的用例是插件应该放弃的：`giveUpBy: "before"` 要在第一问就放弃，`"after"` 点开后再放弃也算对。
  `variant` 是「代码认不出」的变体怎么做（`hash` 类名打乱成散列、`rename` 换类名前缀、`strip-aria` 去掉 role 和 aria-*）；
  `sim` 是模拟页面怎么随事件换到下一份快照，以及要填的值。

来源有三种：仓库里真实组件库的测试页（`tests/fixtures/control-adapters/` 的 antd 4、Element Plus、Arco、ARIA），
按仓库单元测试里各网站的结构写的页面（北森、Moka、BOSS、大易、iView、layui、YUI、简道云、antd 3、Vant），
以及五个应该放弃的合成页面（网站自己的选择对话框、跨域框架、只有提交按钮、只有跳走的链接、确认框）。
每个 `expected.json` 的 `source` 写了具体出处。

## 现有代码的核对

`code-check.json` 是现有代码（field-scan 扫描、custom-controls 的 describe、control-adapters 的 operate）在原样和变体上的结果。
模拟页面是 jsdom：按事件把 DOM 换成下一份快照（已有的元素原地保留），位置大小用快照里量到的。重新生成：

```bash
node scripts/eval-control-recognition.mjs --check-code --write
```

变体算进「认不出」组的条件见脚本里的 `unrecognizedBy`：原样在模拟页面上能填上、变体填不上，或者变体从下拉 / 日期退成了文本框
（联想框、能打字的日期除外）；或者原样扫描就找不到这个控件。模拟页面不知道网页收不收直接写进去的字，所以退成文本框时不看填没填上。

## 评测

每个条目问两次，和运行时一样：第一问只给点开前的局部大纲（种类、该点哪里、要不要打字、要不要放弃），
第二问给点开后的局部大纲（弹层、一个选项、显示已选值的地方、日期打字还是点格子）。模型只能按封闭的 JSON 格式回答，格式不对算错。

```bash
node scripts/eval-control-recognition.mjs --mock expected        # 模拟模型，不联网
node scripts/eval-control-recognition.mjs --show moka-select~v --step 2   # 看发给模型的大纲
```

真实模型会产生费用，只手动运行。Key 只从环境变量 `RESUME_PRO_EVAL_API_KEY` 读，用 1Password 注入；`--raw-dir` 必须在仓库外：

```bash
op-dev run --env-file <只写 RESUME_PRO_EVAL_API_KEY=op://… 的文件> -- node scripts/eval-control-recognition.mjs \
  --base-url https://host/v1 --model name --confirm-paid --runs 3 --concurrency 2 --raw-dir <仓库外的目录> --out <仓库外的文件>
```
