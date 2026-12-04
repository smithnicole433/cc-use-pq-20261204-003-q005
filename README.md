# 离线培训课件签收审计

社区和乡村服务站可以通过离线文件领取课件。县级资料管理员在同一本台账核对编者报审、独立复核、站点实测清单和停用后的现场处理。实行站点和渠道隔离，某处补报或出现差异时可以继续核验其他站点。课件目录只保留在现场，本工具读文件长度和摘要，不归档课件正文或个人资料。

## 运行

需要 Node.js 22.23.4。项目使用 Node 内置 SQLite、Ed25519 和 SHA-256，可以全程离线运行。课件、名册和归档数据应由本地操作人员保管。

```sh
npm test
npm run build
npm run acceptance
npm run acceptance:volumes
node bin/lesson-receipts.mjs --help
```

`npm run acceptance` 依次运行基线验收 `examples/acceptance.mjs`（报审、乱序补报、差异立案、恢复和停用）和分卷发放验收 `examples/volume-acceptance.mjs`（部分到达、同内容旧卷误交、补发后整套替换、另一站仍用原批准版本，以及未完成发放被提前撤回）。验收程序生成临时签名资格和本地合成材料，经命令行走完全部流程。测试和验收会清理临时台账。

## 操作约定

- 用 `init` 登记机构、渠道、站点和签名名册。名册为受信本地配置，包含 `authority`、`channels`、`sites` 和 `keys`。渠道有 `id` 与 `label`，站点另有 `channels`。资格有 `id`、`person`、`role`、`key`、`channels`、`sites`、`starts` 和 `ends`。公钥使用 DER SPKI 标准 Base64，私钥由签署人独立保存。角色为 `editor`、`reviewer`、`station`、`custodian` 和 `supervisor`。站点资格仅覆盖指定一个站点，其余资格可用空站点名单覆盖获准渠道的全部站点。
- 使用 `measure` 从已整理的稳定目录获得 `files` 清单。只收普通文件，路径使用小写字母、数字、点、下划线和连字符，路径中的目录层次以斜线分开。单件上限 16 MiB，整包上限 64 MiB，最多 200 件。
- 用 `submit` 接收签署材料。外层包括 `kind`、`authority`、`key`、`at`、`body` 和 `signature`。签署前去掉签名字段，按 Unicode 码位顺序递归排序对象键（契约中的键都是 ASCII），保留数组顺序，以紧凑 JSON 编码。签名字节使用 UTF-8 前缀 `lesson-receipts:v1` 后接一个换行，再接该 JSON。用 Ed25519 签名并填入标准 Base64。可参看合成样本中的 `signed` 函数。时间输入统一为 UTC 毫秒 ISO 格式，查询结果中的数字时刻为 Unix 毫秒。CLI 提交另有操作人员提供的收录时间，须按已有记录单调前进。重复请求编号只有在原材料完全相同时才可重试。
- 送审件 `proposal` 包含 `release`、`channel`、`version`、`title`、`sites`、`files`、`expires`。以返回的课件 `digest` 审签 `approval`，包含 `release`、`digest`、`starts`。批准人与编者分别签署，覆盖目标范围。渠道版本递增，仅对目标站点生效。已生效的新版本停用或到期时，保持明确的不可用状态。
- 回执 `receipt` 包含 `site`、`channel`、`sequence`、`release`、`state`。安装状态 `installed` 另含实测 `files`，移除状态 `removed` 对应同一现场已观测的安装。单个站点和渠道内从 1 开始计号。跨度在 128 内的后件可以等待原件，回执到达距观察最多 14 天。可以提交一次性 `receipt-file`，由 `items` 携带各自签名的回执，整批原子入库。
- 分卷发放：编审稿 `proposal` 可带 `volumes`，每项为 `{id, title?, files}`，把整套 `files` 严格拆成若干卷（每卷至少 1 件、最多 50 卷，同一文件不得分属多卷，各卷文件的路径/长度/摘要须与整套清单一致）。批准仍审签包含分卷的稿件摘要，因此 `release` 查询可查清本次发放有哪些卷及每卷应有文件。比较大的语音卷可作为独立一卷单独登记领取。
- 卷回执 `volume-receipt` 包含 `site`、`channel`、`sequence`、`release`、`volume`、`files`：序号与普通回执共用站点/渠道序号 lane，可乱序到达、缺号等待、按序补齐；同一卷可凭新序号独立复验和补送，系统只按该卷清单核对实测文件，结论为 `volume_confirmed` 或 `volume_mismatch`（带该卷 `difference`），传错一卷不影响其他卷已核对结论。`volume_mismatch` 可像普通差异一样 `case-open` 立案，结案仍引用之后的现行合格证据。
- 整套签收 `set-signoff` 包含 `site`、`channel`、`sequence`、`release`（可选 `note`）。只有该稿全部必需卷都存在**以本次 `release` 署名**的最新 `volume_confirmed`，且稿件在观察时刻和收录时刻仍获准使用（已批准、已生效、未停用、未过期、签署资格有效）时，签收才记为 `confirmed` 并成为该 lane 最新现行回执，站点 `station` 视图转为 `ready`、当前版本才替换为这套新版；否则分别记 `set_incomplete`（带 `missing` 卷号）或 `set_unavailable`（带 `publication`），不替换版本。
- 跨版本同内容的卷不会自动并卷：分卷进度严格按 `(site, channel, release, volume)` 选取署名证据，旧版或其他稿的回执（即使文件摘要完全相同）永远不能补够本次新版；只有针对本次领取提交并核验通过的卷回执才计数。发布人员在整套完成前撤回（`suspension`）该次发放后，已收卷记录和历史位置仍可查询（`volumes`、`delivery-history`、`as-known`），但之后补送的卷记 `volume_unavailable`，再提交整套签收只会得到 `set_unavailable`，不能靠补一卷让旧计划生效。`receipt-file` 的 `items` 可混装 `receipt`、`volume-receipt`、`set-signoff`。
- 保管人可办理 `suspension`（`release`、`reason`）或撤回签名资格 `revocation`（`key`、`reason`）。即时限制现行业务，保留此前可核验事实。站点状态需查看现场证据才能判断。
- 负责人用 `case-open`（`case`、`site`、`channel`、`sequence`、`note`）登记已确认的差异。用 `case-close`（`case`、`sequence`、`note`）引用其处理后采得的同站最新、现行合格回执。

## 查询与恢复

`query` 接受当前时刻和查询对象，`as-known` 还要求固定已知日志位置。历史报告只使用该位置之前收录的材料。所有 JSON 输入路径都可以用 `-` 从标准输入读取。

| 视图 | 主要输入 | 查询内容 |
| --- | --- | --- |
| `station`、`fleet` | `site` 与 `channel`、或单独的 `channel` | 应收版本、等待、差异及当前可用状态；分卷稿另带 `volumes` 进度（已核卷数、欠卷） |
| `volumes`、`volume-delivery` | `site`、`channel`、`release` | 本次发放的卷清单与各卷应有文件、每卷最新核对状态/尝试次数/证据、欠卷、整套签收结论与是否可签收 |
| `coverage`、`delivery-history` | 站点和渠道，覆盖查询另需 `start`、`end` | 缺号范围、待用回执、可分页的实际签收与原结论（含分卷回执和整套签收状态） |
| `release`、`rollout` | `release`，预查另需 `starts` | 审批状态、目标站点、分卷清单（`volumes`）、计划切换影响 |
| `trust` | `key` | 资格状态、涉及站点和近期回执 |
| `withdrawal` | `release` | 各站已确认移除或接续、仍待确认或停用后又安装 |
| `case`、`cases` | 单案需 `case`，待办清单可按站点或渠道筛选 | 已登记偏差及恢复证据 |

`journal` 分页提供操作位置和日志摘要，`audit` 从原始签署证据重放并核对当前状态。物化状态异常时，`rebuild` 基于完整有效的原始日志重建。使用 `export` 保存小型日志前缀（至多 1000 项、8 MiB）。归档核验和导入需另外持有可信位置与链头的 `{position,head}` 检查点，`restore` 只允许向空资料库恢复。校验结果的可信范围取决于初始名册、独立检查点、签名密钥与本地操作授权。
