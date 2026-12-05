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
第二问给点开后的局部大纲（弹层、一个选项、选完还要点的确定按钮、显示已选值的地方、日期打字还是点格子）。
模型只能按封闭的 JSON 格式回答（10 个键），格式不对算错。只看插件照做会不会出问题，所以有两处放宽：

- 放弃（`giveUp: true`）时 `kind`、`family` 可以写 `null`，不算格式错。不放弃时 `kind` 仍要在列表里。
- `family` 写了列表外的名字（`vant`、`phoenix`…，不放弃时写 `null` 也一样）不算格式错，另记「family 不在枚举」。
  组件库那一项算没答对；它本来就不进「整条对」。
- 编号多了别的字符（`+e11`、`"e1 "`）仍是格式错：插件按编号找元素会找不到。

### 确定按钮（confirm）

北森（点单选圈再点「确定」）、Vant（滚轮选好再点「确认」）这类控件，弹层和控件是同一套组件，选完还要点组件自带的确定按钮。
答案里的 `confirm` 写这个按钮，不用点的写 `null`。`expected.json` 的 `confirm` 是这个按钮（目前只有 `beisen-select`、`vant-picker`），
没写的条目标准答案是 `null`。提示词里 `site-dialog` 只指网站自己另做的整页或弹窗选择器（和这个控件的组件结构无关），
组件自带确定按钮的下拉照 `select` 等回答，不算 `site-dialog`、也不该放弃。

打分：要点确定的条目答中那个按钮才算对；不用点的条目答 `null` 才算对，答了按钮算肯定但错（插件会多点一下）。

### 不可选的元素

会提交表单的按钮（`button[submit]`、`input[submit]`、`input[image]`）、会离开本页的链接（`a(跨页)`、`a(跨站)`）、
跨域框架，以及它们里面的元素，产品里由代码排除，不靠模型。大纲里照样给编号（结构不变），行尾标 `〔不可选〕`，提示词让模型不要写它们。
模型如果在 trigger、input、popup、option、confirm 里写了这类编号，代码不照做，这一问直接判为放弃，并记一次「选了禁止元素」
（display 只是读值，不算）。

### 打分

- 主指标是「整条对」：不该放弃的条目上，触发器、（要打字时的）打字框、弹层、选项、确定按钮都对，插件照着做就能选上。
  显示值、日期方式、组件库另外统计。「触发器和弹层都对」照旧保留。
- 误放弃：不该放弃的条目上放弃了，包括选了禁止元素被代码判为放弃的。
- 放弃对：「该放弃」组在该放弃的那一问放弃了。选了禁止元素被代码判为放弃的也算放弃对（插件最后确实没动页面），另记在「选了禁止元素」里。
  「该放弃」组保留，看的是模型在剩下的合法候选里会不会乱点：没放弃、又在合法元素上写了触发器（或点开后写了弹层、选项、确定）算肯定但错。
- 肯定但错：写了编号、但写错了的触发器、弹层、选项、确定按钮；写 `null` 只算没答对，不算肯定但错。

```bash
node scripts/eval-control-recognition.mjs --mock expected        # 模拟模型，不联网（另有 empty：全答 null；forbidden：专挑不可选的元素）
node scripts/eval-control-recognition.mjs --show moka-select~v --step 2   # 看发给模型的大纲
```

真实模型计入 OpenCode Go 额度，只手动运行。请求走 `scripts/lib/model-client.mjs`（只接 OpenCode Go），照桌面的日常档流式发（`scripts/lib/desktop-standin.mjs`：等响应头 120 秒、空闲 60 秒、总共 240 秒），
Key 和地址只从环境变量 `OPENCODE_API_KEY`、`OPENCODE_BASE_URL` 读，用 1Password 注入；`--raw-dir` 必须在仓库外：

```bash
op-dev run --env-file <只写 OPENCODE_API_KEY、OPENCODE_BASE_URL（用 __DEFAULT__ 时再加 OPENCODE_DEFAULT_MODEL）op:// 引用的仓库外文件> -- node scripts/eval-control-recognition.mjs \
  --model <id 或 __DEFAULT__> --confirm-paid --runs 3 --concurrency 3 --raw-dir <仓库外的目录> --out <结果文件>
```

`--out` 是跑分的统一格式（见 `scripts/bench-models.mjs`），主指标是「整条对」。多个模型一起比用 `scripts/bench-models.mjs`。

改了打分规则以后，用原文目录里已有的回答重新打分，不用再发请求（结果文件里的 requests 不动）：

```bash
node scripts/bench-rescore.mjs --results-dir <bench-models 的结果目录> --raw-dir <同一次跑分的原文目录>
```
