# scripts/ — Release Hub 可复跑验证脚本

## 两个脚本的分工与编号空间（务必先读）

| 脚本 | 验证对象 | 编号空间 | 断言数 | 用途 |
|---|---|---|---|---|
| `verify-search.mjs` | **自建**检索实现与表结构 | `V-01 ~ V-13` | 24 | 算法正确性；可自建边界语料，性能与体积基准 |
| `verify-search-prod.mjs` | **直接 import 生产模块**（`db.js` + `searchRepo.js`） | `V-P1 ~ V-P8` | 30 + 1 WARN | 生产一致性；**无法漂移**，防生产回归 |

> ⚠️ **两套编号空间相互独立**（`V-xx` = 自建脚本，`V-Pxx` = 生产脚本）。引用时请写全前缀，例如「V-04（自建）」「V-P7（生产）」。

### 为什么两个都要跑

自建脚本用**自建**的检索实现与表结构做断言（`search_index` 含 `summary` 列、`search_terms` 含 `field`/`tf` 列，路由为自研 L1/L2/L3）。而生产实现 `app/server/src/repo/searchRepo.js` 的表结构与路由**并不相同**——生产 `search_terms` 只有三列、路由是「trigram + 辅助倒排 + 列级 LIKE 三通道」。

**后果**：自建脚本全绿，**不能保证生产代码正确**。这正是 §7.5 一直在防的「文档写一套、代码跑另一套」——只不过发生在**脚本与生产**之间。

**本轮实证**：生产脚本首轮运行即抓到 `removeFromSearchIndex()` 的类型亲和缺陷（FTS5 `UNINDEXED` 列无类型亲和 → 传数字 id 删不掉 → **已下架资源仍可被搜到**），详见 PRD §7.5 R-S7 与下方 V-P7。

### CI 门禁要求（两个都要跑，退出码均须为 0）

```bash
node scripts/verify-search.mjs --quick    # 设计正确性
node scripts/verify-search-prod.mjs        # 生产一致性
```

生产脚本中的 `⚠️ WARN` 为**已知缺陷**（不阻塞 CI，修复后自动转为 ✅ 通过）；`❌ 失败` 才影响退出码。

## verify-search.mjs — 检索层验证门禁（自建实现，V-01~V-13）

对 SQLite FTS5 中文检索实现做端到端验证，覆盖技术方案 §4.4 与 §10.1 的检索类基线。

```bash
node scripts/verify-search.mjs            # 完整：10000 文档 / 198 万字（约 20s）
node scripts/verify-search.mjs --quick    # 快速：2000 文档（约 8s）
node scripts/verify-search.mjs --docs=5000 # 自定义文档数
```

**退出码**：0 = 全部通过（可接入 CI）；1 = 有断言失败。当前 **24 项断言全绿**（V-01~V-13）。

| 验证项 | 内容 | 对应 PRD |
|---|---|---|
| V-01 | 分词器对照：unicode61 / porter / trigram 对句中中文的实际召回 | F-02 |
| V-02 | ≥3 字走 L1 trigram 主索引可召回 | F-02 |
| V-03 | **单字召回**：辅助倒排表命中数 >0 且与 LIKE 基准一致 | F-02-R3 / R-S3-1 |
| V-04 | **2 字召回一致率 100%**（bigram 倒排 vs LIKE 基准） | F-02-R1 |
| V-05 | **高亮不切碎**：命中词逐字完整，片段均为原文连续子串 | F-02-R2 |
| V-06 | **注入防护**：19 组特殊字符输入全部不抛错（不 500） | F-02-R4 / R-S3-2 |
| V-07 | **性能**：count 耗时 vs LIKE 基准（分页 total 的关键路径） | F-02 |
| V-08 | **索引体积**：换算到 PRD 50 万字容量后的库大小 | §7.2 |
| V-09 | **拉丁词元召回**：整词与 2 字滑窗均可召回（`in` 能命中 `installation`） | §7.5 R-S2 |
| V-10 | **跨词组查询**：「安装包下载」词间无连续字串，**FTS5 与 LIKE 整串均失效** → 权威通道是倒排表 bigram OR 合并 | F-02-R6 |
| V-11 | **FTS5 表形态**：standalone 下 2 字列级 LIKE 可召回；contentless 下失效（故禁用该形态） | F-02-R7 / R-S6 |
| V-12 | **表级 LIKE vs 列级 LIKE**：表级写法在任何形态下均召回 0 条，误用会导致误判"LIKE 不可用"而删掉兜底通道；MATCH 对 2 字中文恒为 0 | R-S6 / F-02-R7 |
| V-13 | **通道召回一致性**：倒排表与列级 LIKE 召回集合 100% 一致；MATCH 对 ≤2 字恒为 0 → ≤2 字主召回必须由倒排表承担 | R-S2 / R-S8-3 |

> 脚本自建临时库于 `scripts/.verify-search/`，运行后可安全删除。

> **V-12 的由来**：PRD §7.5 R-S6 二次修订时补充 —— 实现方若误用表级 LIKE（`WHERE ft LIKE ?`）而非列级 LIKE（`WHERE title LIKE ? OR body LIKE ?`），会得到"LIKE 在 standalone 下也不可用"的错误结论，进而误删第三兜底通道。故此项须单独断言。

---

## verify-search-prod.mjs — 检索层「生产代码耦合」验证

```bash
node scripts/verify-search-prod.mjs            # 完整
node scripts/verify-search-prod.mjs --keep     # 保留临时库以便排查
```

**退出码**：0 = 全部通过（可接入 CI）；1 = 有断言失败。

### 为什么需要这个脚本

`verify-search.mjs` 用**自建**的检索实现与表结构做断言（`search_index` 含 `summary` 列、
`search_terms` 含 `field`/`tf` 列，路由为自研 L1/L2/L3）。而生产实现
`app/server/src/repo/searchRepo.js` 的表结构与路由**并不相同**——生产
`search_terms` 只有三列、路由是「trigram + 辅助倒排 + 列级 LIKE 三通道」。

**后果**：`verify-search.mjs` 22/22 全绿，**不能保证生产代码正确**。
这正是 §7.5 一直在防的「文档写一套、代码写另一套」——只不过发生在**脚本与生产**之间。

本脚本**直接 import 生产模块**（`app/server/src/db.js` + `repo/searchRepo.js`），
用 `RH_DB_PATH` 指向临时库（不污染 `app/server/data/release-hub.db`），
表结构与路由 100% 来自生产代码，**无法漂移**。

> **编号空间独立**：本脚本用 **V-P1~V-P8**（P = prod），与 `verify-search.mjs` 的 **V-01~V-13** 完全隔离，
> 两个脚本的验证项**不共用编号**。qa 引用时请注明脚本名 + 编号。

| 验证项 | 内容 | 对应 PRD |
|---|---|---|
| V-P1 | 生产表结构断言（`search_index` 五列 / `search_terms` 三列） | §7.5 |
| V-P2 | 生产 `tokenize()`：单字入索引 / 拉丁整词+前缀 / 大小写归一 / CJK bigram 不污染 | R-S3-1 / R-S2 |
| V-P3 | 生产 `upsertSearchIndex` → `searchResources` 全链路：2 字召回、单字召回、≥3 字高亮、高亮不切碎、大小写、类型过滤 | F-02-R1~R3 |
| V-P4 | 生产路径 20 组注入输入全部不抛错（不 500） | R-S3-2 |
| V-P5 | 生产实际形态下 MATCH / 列级 LIKE / 表级 LIKE 三者行为 + DDL 未用 contentless | R-S6 / F-02-R7 |
| V-P6 | **索引同步原子性**：写入后两表均可见、删除后两表均清空 | F-02-R8 |
| V-P7 | **FTS5 UNINDEXED 列类型亲和**：写入用 `String(id)`、删除必须同类型 | **R-S7**（见下方缺陷记录） |
| V-P8 | 倒排表词元完整性（单字 + 拉丁滑窗） | R-S3-1 / R-S8-3 |

### ⚠️ V-P6 曾发现一个真实生产缺陷（已修复）

首轮运行 V-P6 失败：**删除后 `search_index` 残留 1 行**。

根因：`removeFromSearchIndex()` 传给 FTS5 的 `resource_id` 是**数字**，而
`upsertSearchIndex()` 写入的是 **字符串**（`String(id)`）。FTS5 的 `UNINDEXED`
列**没有类型亲和性**，`TEXT '1' != INTEGER 1`，故 DELETE 匹配不到行。

**影响面**：文档 / 视频 / 安装包 / 产品四类资源的删除接口全部受影响
（`documents.js` / `videos.js` / `packages.js` / `products.js` 的 `id = Number(req.params.id)`），
表现为**已删除资源仍可被搜索到**。

修复：`app/server/src/repo/searchRepo.js` 的 `removeFromSearchIndex()` 两处 DELETE
统一传 `rid`（字符串），与写入侧一致。

> **教训**：这类缺陷靠读代码很难发现（`run(type, id)` 与 `run(type, rid)` 肉眼几乎无差别），
> 但一次「写入 → 删除 → 查索引」的端到端断言就能稳定复现。
> **建议把本脚本接入 CI**，与 `verify-search.mjs` 并行运行。

> **临时库说明**：脚本用完会尝试清理 `scripts/.verify-prod/`。Windows 上生产
> `db` 句柄未完全释放时可能清理失败，脚本会打印提示并保留目录，可手动删除。

