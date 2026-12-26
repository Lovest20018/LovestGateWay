# 项目状态与验收边界

## v1.0.0

[版本说明](releases/1.0.0.md) · [正式安装包](https://github.com/Lovest20018/LovestGateWay/releases/latest) · [安装指南](debian-deployment.md) · [测试方法](testing.md)

| 范围 | 已实现 | 验证边界 |
| --- | --- | --- |
| Linux amd64 部署 | systemd 管理服务，nftables 接收透明流量，安装器支持多种发行版 | [主线 CI](https://github.com/Lovest20018/LovestGateWay/actions/runs/51892440226) 覆盖 Rust、管理端、浏览器和打包。暂存目录可验证文件与配置，真实服务启动和重启还需目标系统实测 |
| 接入与分流 | 独立网关和 LovestDNS 协作共用初始化向导，LovestSub 管理订阅、策略组和规则 | 在测试终端验证 DNS、透明 TCP/UDP、代理出口和 Telegram 路由。公网 IPv6 和 QUIC 需在相应网络下单独验证 |
| 流量与设备 | 八个时间范围按增量统计，按建连时设备归属排行和导出 | 分钟、小时分桶存在边界误差，超限明细归入“其他”。重启网关核心后内存统计清空，节点用量单独累计 |

[发布工作流](https://github.com/Lovest20018/LovestGateWay/actions/runs/51892488632) 对选定提交重新构建，并核对源码包、安装包、安装脚本和校验清单。真实部署的地址、订阅及运行日志不在公开仓库保存。

## 历史优化记录

<details>
<summary>展开以 v0.2.12 为基线的四阶段优化、测量结果和当时的设计约束</summary>

以下记录保留当时的实现与测试条件。当前版本的功能和操作请参阅 [Web 使用说明](debian-web-settings.md)。

## 截至 v0.2.12 已完成

| 范围 | 当前实现 |
| --- | --- |
| 局域网代理 | 独立用户名/密码输入、固定 1080 端口说明、用户名回显、保留旧密码与明确清除 |
| 控制与订阅 | Debian 正常日志按 10 分钟汇总。定时和手动刷新按运行设置叠加策略和预解析 DNS，校验后比较生效配置，等价时保留进程，结果与原因写入日志 |
| 连接统计清零 | Web 手动清零和月度清零保留活跃 TCP、UDP 连接。清零后重新聚合流量，实时图表识别计数断点 |
| 代理接口与页面 | 共享不可变 JSON、预计算 ETag、合并并发抓取、失败保留最近有效快照；页面复用节点卡片、标签和曲线，折叠组延迟处理 |
| Mihomo 选型 | 按环境支持选择 amd64-v3/v2/v1；保守回退，允许手动选择较低等级；同版本换型与版本升级分别提示 |
| 侧栏与内容区 | 紧凑分组、收起记忆、单按钮外观切换；11 个分栏统一标题、工具栏、反馈和表格操作，手机布局及复杂编辑回归通过 |

此前的服务端会话、Web 网关更新、受限静态策略热加载、节点选择保留和 FakeIP TCP DNS 也已实施。具体边界见[Web 使用说明](debian-web-settings.md)、[热加载说明](mihomo-reload-assessment.md)和[节点选择保留](node-selection-persistence.md)。

- 改善规则和规则集校验定位，检测 Mihomo 子规则循环引用。静态策略热加载支持组改名后的选择和锁定继承，实时日志支持断线补读并提示缺口。 [v0.2.8](releases/0.2.8.md)
- 订阅与策略编辑收口为原生 LovestSub，兼容旧文件导入。多订阅私有 DoH/DoT 按节点域名隔离，合并 `base.yaml` 的 DNS 与 `hosts`，并在展开别名时保留原有 TLS 身份。 [v0.2.9](releases/0.2.9.md)
- 常规服务重启保留管理会话。显式停服、主机重启、退出和改密会撤销会话。仅改 LovestSub 更新计划可跳过核心重启，白名单内策略改动可热重载。代理页新增策略组与节点池分层视图。 [v0.2.10](releases/0.2.10.md)
- 设备备注支持同一设备的多个 IPv4/IPv6 地址及管理员确认的同 LAN 接口 MAC 关联建议，连接、日志和客户端流量可按设备查询或归并。代理页和 LovestSub 分别展示策略组和节点组。 [v0.2.11](releases/0.2.11.md)
- 来源地址快捷编辑直接聚焦备注，设备管理先展示列表，移除地址或删除备注前显示影响范围。 [v0.2.12](releases/0.2.12.md)
- `sniffbox/Cargo.lock` 已随上游 `8a165c2` 评审同步注册表依赖版本，并将 `url` 和 `form_urlencoded` 更新至 2.5.9 和 1.2.3，修复 `RUSTSEC-2026-0592`。 [上游台账](../.github/upstream.json)

## Phase 1 P0 源码优化

- 设置和订阅共用 loopback 转发，服务不可用时分别返回 `Settings service is unavailable` 和 `Subscription service is unavailable`。

## Phase 2 首屏与 CI

- 首屏入口直接引用 `core.css` 和壳模块。路由在样式就绪后挂载。设置和订阅共享按需加载的管理脚本和模板，加载失败可重试。59 项地区检测定义仍为 ESM，只在进入 `#/region` 时加载。
- Debian CI 并行运行浏览器、管理测试、Rust 三项验证。Playwright Chromium 按版本缓存，Cargo 下载和开发构建目录各自缓存。正式发布从干净的 Cargo 构建目录编译。打包任务在三项验证完成后使用已验证的 Rust 二进制，交付 `lovestgateway-debian-amd64`。

## Phase 3 前端架构

- `frontend/src/theme.css` 维护 Phase 2 的亮暗主题和公共样式，与壳样式及页面布局合成 `core.css`。上游目录仅用作三个共享字体和图标资源的来源。首屏入口保持一个 `core.css` 和一个壳模块。
- 设置与订阅共用 `frontend/src/` 下的管理工作区。原生 ESM 与两个样式表、内容哈希模板并行加载，资源就绪后挂载。两个路由共享草稿和任务状态，模板失败可单独重试。旧 `/ui/gateway.html` 继续跳转。
- `gateway.js` 管理设置、来源与任务，`gateway-copy.js` 提供字段说明和错误文案，`gateway-view.js` 渲染预览。`editor.js` 与 `ppsub-panel.js` 通过回调协调表单、设置草稿、锁和重新登录后的只读续查。

## Phase 4 运行时与聚合

- `AggTable` 超限时用 `select_nth_unstable_by_key` 按最近观测时间做线性分区，只复制和移除尾部待淘汰的键。等于上限时跳过分区，上限为零时清空，时间戳相同的行在截断处可按任意顺序取舍。重建快照按最近观测时间排序。热路径在加锁前把包头编码到一个字符串中，替换下来的字符串在解锁后释放。 [聚合回归](../sniffbox/crates/sb-stats/src/agg.rs) · [包头编码](../sniffbox/crates/sb-stats/src/types.rs)
- Criterion 从同一张预填充表测量单线程和四线程的 4,096 条批量 `fold`，计时区间排除工作线程的创建和回收。另测量将 8,192 行裁至 4,096 行的 `prune` 和 `rebuild`，每轮在计时前独立填充表。 [基准入口](../sniffbox/crates/sb-stats/benches/agg_table.rs)

## 已有验证

- Phase 3 提交记录包含 18 个合成 Playwright 脚本和首屏资源验证。Phase 4 的本地定向回归共 69 项，68 项通过，1 项因 Windows 缺少 POSIX 文件描述符继承而跳过。
- v0.2.7 在隔离 Debian 环境验证了 `free` 和 `suburl` 的 TCP、UDP 长连接，覆盖手动清零、月度清零和清零后字节累计。浏览器回归覆盖设置回滚。正式包全量测试结果见对应的 Actions。
- v0.2.6 发布前本地 Python 375 项、前端 36 项通过（Windows 的 4 项平台相关用例跳过），设置、概览与管理登录浏览器回归通过；Linux 全量 Python、Rust、浏览器和真实 PPsub CLI 合成故障切换由正式发布 CI 重新执行，实际结果以对应 Actions 为准。
- 此前性能与兼容基线完成 Rust 1060 项通过、5 项原有用例忽略；这属于此前证据，不代替当前提交的 CI。
- 布局交付从完整安装包运行 13 组浏览器验证，覆盖桌面、320/375px 手机、亮暗主题、两种订阅编辑模式，以及 60 组、1000 个节点候选。
- 同提交完整包完成隔离新装、升级保留与原生部署核对；安装文件和实际 HTTP 页面资源与包内摘要一致。私有运行记录不进入公开仓库。
- 隔离网络覆盖 FakeIP DNS、IPv4/IPv6 透明 HTTP、普通 UDP 和 UDP/443 回显。本机 DNS 回读与服务状态核对已完成，这些结果不代替真实客户端的完整业务验收。

## 性能测量的适用范围

使用 Node.js 24.15.0 对三个提交分别运行 `node frontend/build.mjs --output <目录>`。统计概览冷启动涉及的入口 CSS、入口和概览模块及其静态依赖，每个文件计一次。gzip 字节数取自构建产物中的 `.gz` 文件，范围为 JS/CSS 文件体。 [首屏资源契约](../tests/test_dashboard.py) · [合成浏览器用例](../scripts/verify-shell-loading-fixture.cjs)

| 构建版本 | 入口直接引用的 JS/CSS | 概览首屏 JS/CSS 文件 | 原始字节 | gzip 字节 |
| --- | ---: | ---: | ---: | ---: |
| Phase 1 `6d7d213` | 13 | 23 | 368,520 | 109,954 |
| Phase 2 `4e118ac` | 2 | 14 | 164,722 | 51,663 |
| Phase 3 `0ec9f4a` | 2 | 13 | 161,723 | 50,313 |

此前的合成对比采用当时的基线和测试条件。

| 场景 | 基线 → 优化后 |
| --- | --- |
| 代理页面：60 组、1000 候选、主组 120 张可见卡片 | 刷新中位约 104.7 → 46.3 ms；主组每轮子节点变更 726 → 0 |

代理页测量可用 `node scripts/verify-proxies-fixture.cjs <前端构建目录> --performance --evidence=<输出目录>`。

## 守护进程合并的迁移边界

服务拓扑遵循现有单元生命周期。`manage_deploy.py` 在升级前保存各单元的启用与运行状态，停止服务后取备份并在回滚时恢复。备份清单按固定路径保存单元文件，`manage_runtime.py` 按单元核对状态、维护定时器和核心就绪情况。 [部署事务](../integration/manage_deploy.py) · [备份清单](../integration/manage_backup.py) · [运行态检查](../integration/manage_runtime.py)

- **subscription / settings。** 合并前须证明 8789 和 8790 两个 loopback 接口、认证和 HTTP 响应兼容。验证订阅定时器线程、共享管理锁、设置任务与订阅任务的持久状态、重启中断标记和恢复，确保订阅刷新与设置事务可独立判定结果。
- **跨版本迁移。** 在隔离 Debian 环境验证一套可逆迁移后再切换拓扑。迁移覆盖安装包和允许清单、旧单元名与启用链接、`active` / `enabled` 状态映射、历史备份、回滚日志和卸载。验收包括从仍使用独立单元的版本升级、故障回滚到该版本、恢复旧备份并核对实际 systemd 状态与 HTTP 就绪。

自动测试方法与此前 UI 实施结果分别见 [测试与验收](testing.md) 和 [UI 优化结果](ui-optimization-plan.md)。

</details>
