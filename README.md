# 山地公共艺术提示牌

离线处理虚构的户外展场路线、节目和字幕审核。所有底稿和编排均为合成资料。

```sh
npm ci
npm test
npm run acceptance
node dist/src/main.js --help
```

输入文件由记录分隔符、十进制 UTF-8 字节长度、竖线、JSON 片段和行结束符组成。读入块可以从任意字节切开。损坏记录留有精确位置，后续完整记录仍可入档。

路线、活动和字幕采用各自的版本与证据。牌面只显示独立审核通过且当前路线允许的内容，缺失翻译时可使用相同活动的合规中文稿。需要返修、过期或相互冲突的材料保留明确候选。交付保留原始记录范围，并检查输出字节额度与独立复验。

## 牌位核对与冲突诊断

活动登记的 `display` 是场次简称，`stop` 是登记站点；物理牌位用可选的 `board`（或别名 `plaque`）字段声明，也可由 `kind:"board"` 登记记录（`board`/`stop`，可选 `display` 指派）给出实际位置。未声明牌位时按 `stop` 归组，保持旧行为。

`overlappingDisplays`（以及 `reconcileBoards` / CLI `reconcile`、`overlaps`）按**实际牌位**归组，使用半开区间：

- 分钟区间正相交记为 `collisions` 冲突对，`collisions` 是整次运行的精确总数；`results` 只保留至多 `limit`（1–200）条诊断，`omitted` 给出余量。
- 恰好首尾相接（`end === next.start`）记为 `handoffs` 合法接力，不计入冲突，并给出边界分钟与原因。
- 互相矛盾的活动/牌位登记、无法印证的牌位、字节截断的半条记录进入 `unconfirmed`；登记站点与牌位实际位置不一致进入 `mismatches`，均附证据。
- `segments` 是按牌位合并的逐段时间线（安静/占用/冲突），每段带 `reason`；`segmentCount` 保留精确段数。
- 多份流文件经 `streamFiles` 读入后，报告 `sources[].path` 把流标识可信地绑定到原件路径，`verifySourceLocations` 可复验路径与已读字节数。

六千条事件、200 条诊断上限、任意分片（含逐字节）、跨流/流内重复记录和尾部半条截断都不会改变冲突总数，重复登记合并为同一占用，截断记录不会生成活动。
