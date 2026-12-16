# 原生光路设计与复验 / Native optical design

已有完整仓库可跳过下载。轻量模式使用 Python 3.11+ 标准库、Node.js 20+ 和 Git，支持 macOS 与 Linux。它只读取公开元件记录、装配摘要和方案所需脚本。未下载的 CAD、加工图与渲染资源不参与验收。

Use this sparse checkout for nominal tracing, planar collision checks, M6 hole checks and design export. Existing checkouts can start at the catalog build. A complete checkout remains necessary for the web editor and asset-backed work.

```bash
git clone --filter=blob:none --sparse https://github.com/ustcredapple-dotcom/HKSOP.git
cd HKSOP
git sparse-checkout set engine/compiler engine/design engine/layout/javascript \
  engine/optics/javascript engine/rendering/javascript/editor engine/apps/frontend \
  library/boards library/components library/custom library/history library/modules \
  library/snapshots library/standard
python3 -B hksop.py catalog build --design-only
python3 -B hksop.py design compose engine/design/folded-fiber.json -o demo/project.zzoptics.json
python3 -B hksop.py design verify demo/project.zzoptics.json -o demo/verification.json
python3 -B hksop.py design preview demo/project.zzoptics.json -o demo/layout.svg
python3 -B hksop.py design export demo/project.zzoptics.json -o demo/export
python3 -B engine/design/test_design.py -v
```

可用 `--node` 或环境变量 `HKSOP_NODE` 指定 Node 路径。接入 [HKSOP Harness](https://github.com/ustcredapple-dotcom/HKSOP-Harness) 时将 `HKSOP_ROOT` 设为本仓库绝对路径。执行上述构建无需启动服务，也不会下载器件文件。

## 复核示例

[folded-fiber.json](folded-fiber.json) 采用 532 nm、1 mW 入纤头出光，光轴高 62.5 mm，沿 +X 到达固定反射镜，再沿 +Y 进入第二只光纤头。标称光心与底座孔位原点相差 9.55 mm。示例的 15 mm 反射镜通光口为规划假设。预期 `observedConnections` 为 `in → turn` 和 `turn → out`，`pendingCAD` 为空。注意 `warnings` 中的理想镜面与理想光纤接收假设，输出功率没有计入实物耦合损耗。

| 命令 | 输入及结果 |
| --- | --- |
| `resolve` | 单个节点，按光口方向和标称光心选件；显式缺件返回带证据的 WishSpec |
| `compose` | 板型、节点和有向连接，输出可重放工程；须继续执行验证 |
| `verify` | 工程 JSON，逐件检查孔位、投影、端口方向、用户声明的连接和光学追迹 |
| `preview` | 工程 JSON，输出 SVG，支持检查失败方案 |
| `export` | 复验通过才输出规划包，包含工程、BOM、待核件、SVG 和验证报告 |

`verify` 与 `export` 在名义验证失败时返回 1，解析、输入或环境错误返回 2。传入 `-` 表示从标准输入读取 JSON。未声明 `connections` 的工程仅检查实际追到的路径和机械约束，无法判定是否满足预期拓扑。使用 `requiredConnections` 和 `observedConnections` 审查目标和实算值。存在占位件时必须逐项处理 `pendingCAD`。结果中的 `manufacturing_released` 固定为 `false`。实际装配、镀膜、偏振标定、三维净空及加工放行需另行审核。

## 目录维护

- `library/registry.json` 和独立元件包是原始记录。`selection.json` 限定候选类型、顺序与规格。构建时仅选用当前可新建的记录，未分类及历史件不参与自动选型。
- `nominal-ports.json` 记录公开装配的镜面法线和分光端口约定，按相同装配的 `sourceStepSha256` 绑定。换版后旧标定不会自动继承，查阅构建输出 `pendingPortReviews` 并重新核对。理想 PBS 只用于名义追迹，标称尺寸不提供实际通光口和镀膜证据。
- 更新编辑器脚本时同步 `engine/runtime-map.json` 的 SHA-256，随后重建并执行测试。轻量构建会生成 `library/catalog.json`、`library/catalog-ai-slim.json`、`library/curation.json` 和 `library/_build/design/static/`，仅替换内容变化的文件。全量 `catalog build` 还会验证原有资产。
- 测试覆盖实物套件的两段折转、重复节点、孔位错开、板边越界、重占孔、投影碰撞、背面入光、孔径截光、反向连接、缺件交接、无效导出拦截与有效 ZIP 回读。

## 光纤次选 / Secondary fiber option

[UVFC46-UMA1-R1](../../library/standard/uvfc46-uma1-r1/README.md) 已列为光纤准直 Tier 2。保留原来的手动耦合头和固定准直器首选。可指定套件 ID 做单波长工程评审，分别检查 369 nm 和 399 nm，未附原厂 CAD 的实例保留在 pendingCAD。

Request the Tier 2 FC/APC assembly by ID for a single reviewed wavelength. The manual fiber head and fixed collimator retain their priority. The optical center is offset from the four-hole base center.
