# LovestGateWay 与 PaoPaoGateWay 的区别

**想用虚拟机挂载 ISO 启动、从网络统一下发配置，选上游 PaoPaoGateWay。已有 Linux amd64 主机，想在 Web 里管理网关、订阅和升级，选 LovestGateWay。** 两者都能配合外部 DNS 分流。LovestGateWay 还提供独立网关向导，可让 Mihomo 同时负责客户端 DNS 和分流。

本文对照 2026-12-26 的 LovestGateWay 主线和上游 [`94c7413`（2026-12-12）](https://github.com/kkkgo/PaoPaoGateWay/tree/94c741389797dca6e0edf1f7ca19b5510f6a9905)。双接入模式、初始化向导、服务与目录更名、更多 Linux 发行版支持和分时流量统计均在 `v0.2.20` 之后加入。使用正式包时请对照[发布说明](releases/0.2.20.md)。本文未对两边的发布镜像做实机性能测试。

## 共同能力

两者沿用 Rust `sniffbox` 核心，都支持 FakeIP、透明 TCP/UDP 转发、协议嗅探、HTTP/SOCKS5 混合代理、Mihomo 策略组、节点测速以及连接、流量和日志查看。五种出站模式也相同，分别为直连（`free`）、SOCKS5、OpenVPN、本地 YAML 和订阅（`suburl`）。

## 部署和日常维护

| 项目 | [PaoPaoGateWay 上游说明](https://github.com/kkkgo/PaoPaoGateWay/blob/94c741389797dca6e0edf1f7ca19b5510f6a9905/ReadMe.md) | LovestGateWay |
| --- | --- | --- |
| 安装形式 | 面向虚拟机的 ISO，可用 Docker 定制镜像，另有实验性 ARM64 镜像 | [原生安装](debian-deployment.md)到采用 systemd 和 nftables 的 Linux amd64 主机，优先支持 Debian 和 Ubuntu。当前不发布 ISO 或 ARM64 包 |
| 网络设置 | 镜像启动时通过 DHCP 初始化网卡，也可内嵌静态 IP | 沿用宿主 IP 和默认路由，指定服务网卡及 Web、DNS 监听地址。管理自己的 nftables 表和策略路由 |
| 配置来源 | 可内嵌 `ppgw.ini`，或定期从网络拉取配置，发生变化时重载 | 配置保存在 `/etc/lovestgw/`。[Web](debian-web-settings.md) 和 [`lovestgw-admin`](debian-management.md) 共用管理后端，支持预览、备份、加载验收与失败回退 |
| 面板 | 随镜像提供 Web 面板和 PPsub 编辑器，另有离线编辑器 | 独立维护[前端源码](../frontend/README.md)，提供初始化向导、设备备注、配置任务进度和可撤销的浏览器会话 |
| Mihomo | 镜像内置核心，定制 ISO 时可替换 | 网关和官方 Mihomo 稳定版分别安装、更新和回退，可按 CPU 选择核心版本 |
| Cloudflare Tunnel | 内置 Cloudflared，可选择直连、代理或双副本 | 原生服务和面板不提供 Cloudflared，依赖该功能的部署需另行安排 |

## 客户端 DNS 和路由怎么配

| 接入方式 | 谁回答 DNS | 哪些流量送到网关 |
| --- | --- | --- |
| 上游文档推荐的分域转发 | PaoPaoDNS 等外部 DNS 将选中的域名转给网关，由 sniffbox 返回 FakeIP | 主路由把 FakeIP 网段指向网关。直接访问真实 IP 的应用可另配静态路由 |
| LovestGateWay 独立网关（新装默认） | 订阅或本地 YAML 出站时由 Mihomo 提供 FakeIP DNS，按规则直连、代理或拒绝 | 可将测试终端的 IPv4 默认网关和 DNS 都指向网关。网关接管指定网卡收到的非本地 TCP 和按配置开启的 UDP |
| LovestGateWay 与 LovestDNS 协作 | 终端使用 LovestDNS，选中的域名才转到 sniffbox | 网关仅接管 IPv4 FakeIP 池及 Telegram 数据中心网段。透明访问 Telegram 还需在主路由添加相应路由，其他真实 IP 流量留在原网络 |

**接入方式和出站模式分开设置。** 新装默认出站为直连，此时独立模式没有 FakeIP DNS。先安装 Mihomo、配置订阅或 YAML，并确认 DNS 已监听，再改终端设置。协作模式保留原默认网关。旧部署缺少 `PPGW_ACCESS_MODE` 时保持原接管范围和 sniffbox DNS。详见[网关初始化与接入方式](gateway-access.md)。

## 从 PPsub 到 LovestSub

| 功能 | PaoPaoGateWay | LovestGateWay |
| --- | --- | --- |
| 订阅管理 | PPsub 支持多订阅、节点组、策略组和规则集，网关可设置订阅更新周期 | LovestSub 可手动添加订阅地址，每个提供商可跟随全局计划、仅手动更新或单独定时更新 |
| 规则编辑 | 支持手写规则、从 URL 导入规则及引用 RULE-SET | 增加[服务库和规则集查询](routing-library.md)，可检索 GeoSite、GeoIP，并提示重复服务和规则顺序问题 |
| 节点域名解析 | PPsub 可在 `dns_burn` 预解析时使用订阅专属 DNS 生成固定 IP 节点 | 还会把订阅专属 DoH/DoT 写入 Mihomo 的 [`proxy-server-nameserver-policy`](../sniffbox/crates/sb-ppgw/src/ppsub/dns.rs)。关闭预解析后，域名节点仍可按策略实时解析 |
| 智能测速 | [Smart 调度器](https://github.com/kkkgo/PaoPaoGateWay/blob/94c741389797dca6e0edf1f7ca19b5510f6a9905/sniffbox/crates/sniffbox/src/smart_speed.rs) 使用最近最多 8 次测速样本，考虑延迟、抖动和失败率 | [Smart 选点](../README.md#智能测速smart说明与操作)结合 7 天持久化历史，可调灵敏度和多订阅选点范围。手动组也可单独开启故障转移 |

迁移时可导入旧 `ppsub.json`，默认导出文件名为 `lovestsub.json`。底层仍保留 `/etc/lovestgw/files/ppsub.json` 和 `ppsub@` 格式。已有完整 Clash/Mihomo 配置可继续使用。迁移订阅后仍需单独核对网卡、DNS、路由和访问范围。

## 流量统计的共同点和差异

本项目已移植上游 [`94c7413`](https://github.com/kkkgo/PaoPaoGateWay/commit/94c741389797dca6e0edf1f7ca19b5510f6a9905) 的[分时统计引擎](../sniffbox/crates/sb-stats/src/history.rs)。两边都按分钟或小时汇总流量增量。例如同一条连接在 10 分钟前下载 100 MB，最近一分钟又下载 1 MB，选择「近 5 分钟」时只计入 1 MB。

- 本地在客户端 IP、传输协议和域名之外保留建连时的设备编号。即使同一 IP 先后分配给两台已识别的设备，两者的流量也会分开记录。
- 上游明细最多保留 5,000 条。本地默认 5,000 条，继续支持按 `max_rec` 调整。冻结的历史明细容量从上游的 20 万个单元调整到 41.5 万个，可容纳 5,000 条固定记录对应的 59 个已结束分钟和 24 个小时分桶，按实际用量分配。明细被淘汰后，未能归到具体记录的流量仍计入区间总量。
- 本地保留旧版数组接口 `/sniffbox/traffic/sse` 和设备活动统计。新面板使用 `/sniffbox/traffic/view/sse?range=5m` 等区间接口，另可通过 `/sniffbox/traffic/view?range=5m` 读取单次快照。详见[流量范围与导出](debian-web-settings.md#流量范围与导出)。

## 上游基线与已移植内容

两边的共同祖先为 `4a5757e`。本项目独立发版，按需移植上游改动。[上游台账](../.github/upstream.json)记录的历史评审截至 `8a165c2`（`20261120-8a165c2`）。之后的 `94c7413` 单独记录为部分移植，未整体合并上游分支。维护方式见[历史基线与按需参考](upstream-maintenance.md)。

### 规则自动识别复用

上游 [f45e3d9：fix ruleset auto](https://github.com/kkkgo/PaoPaoGateWay/commit/f45e3d9f523c3a09c2093cc95e31b5f42c8458dc) 补充 PPsub 自动格式识别：未知后缀先按 YAML 推测，`.list`/`.conf` 按文本处理；首次未识别的自动规则集在 Mihomo 启动后再检查，更新重试状态及输出摘要。

规则复用范围包括 `ruleset.rs`、`ppsub/rules.rs`、`ppsub/state.rs`、`ppsub/retry.rs` 和对应命令入口。

### Web 性能与日志补读

从[上游 Web 优化提交](https://github.com/kkkgo/PaoPaoGateWay/commit/8a165c2b1dcbb3f21426791e155ec88e4c5e9a84)选择性适配以下行为。

- `/connections` 在阻塞任务中序列化，聚合统计在采集锁外序列化快照，清空后不会重新发布清空前的快照。
- 前端静态资源按 `Accept-Encoding` 协商构建期 gzip，压缩文件和原文件各自使用内容 ETag。匹配 `If-None-Match` 时返回 `304`。
- 管理登录保持 HttpOnly 会话。失败配额按单个 IPv4 或 IPv6 `/64` 统计，IPv4 映射地址归入对应 IPv4。成功请求不会增加失败次数。
- 核心日志在网关进程中保留最近最多 2000 行或 4 MiB，`debug`、`trace` 只实时推送。日志页短暂断线后按进程纪元和序号补读，缓存淘汰时提示缺口。Mihomo 日志仍由既有空闲订阅控制，补读范围是网关已经收到并保留的记录。

评审 `8a165c2` 时，项目在 `Cargo.lock` 中采用了当时上游的注册表依赖版本，保留本项目的 workspace 依赖声明，并针对 [RUSTSEC-2026-0592](https://rustsec.org/advisories/RUSTSEC-2026-0592.html) 升级了 `url` 及其依赖 `form_urlencoded`。

Cloudflared、上游认证、DoH/DoT 与 TLS 改动、上游 Web 制品和 ISO 脚本的处理决定见[上游台账](../.github/upstream.json)。

## LovestGateWay 设置如何生效

管理器先预览，再在事务锁内检查版本、备份、写入、应用和验收。核心未运行时只保存，不标为已加载；无法读取旧运行状态时，热更新降级为重启。

| 设置 | 应用方式 |
| --- | --- |
| 管理/代理 CIDR、管理密码、显式代理认证、splice_threshold | 仅热重载核心，检查 boot_id 不变和运行 revision 改变 |
| max_rec、net_cleanday | net_rec 已开启时热重载，否则重启 |
| Mihomo 节点选择、rule/global/direct | 继续走原面板运行时 API；不等同于持久网关模式修改 |
| 自动更新 | 启停维护 timer |
| 五种出站模式、订阅源、文件、分流策略 | 校验后重启网关，来源冲突需明确清除旧本地覆盖 |
| DNS/FakeIP、UDP、统计开关、监听、网卡、IPv6、时区 | 重启网关；时区还同步相关辅助服务 |
| box 阻断选项 | 重启；QUIC 同时涉及 nft 规则，不能只更新核心 |

原有 `/sniffbox/reload` 会重载网关/Mihomo，不能据其 boot_id 不变推断所有连接不中断。`/sniffbox/reload/core` 只刷新私有 INI 并发 SIGHUP。管理器写持久文件前发布等待标记，主循环等核心已接受的快照与目标摘要一致后推进配置摘要，避免把同一次热更新再次当成完整重载。已有连接和辅助进程的实际保留情况需在目标模式中独立验证。

## Web、安装与 LovestSub 的分工

1. 安装向导可选择接入方式、网卡和监听地址，管理密码留空时随机生成。订阅和分流规则可在 Web 中继续配置。
2. 网关设置按访问与统计、维护与更新、网络与出站、高级选项分组，预览显示核心及辅助服务影响，监听切换给出新地址。
3. 订阅与策略在线维护 LovestSub 配置，支持每提供商更新计划、手动组故障转移、JSON 扩展字段和导入/导出（默认 `lovestsub.json`，兼容旧 `ppsub.json`）。
4. 旧完整 Clash/Mihomo 来源仍可运行并在“配置来源”展示状态与迁移入口，复用既有持久事务、备份和校验流程。
5. 独立 settings 服务执行任务，核心重启或浏览器重连后按任务号查询；失败回退不重启任务服务自身。任务元数据不落盘明文输入凭据。

## 验证与限制

自动检查及隔离环境的验证方法见[测试说明](testing.md)。模拟测试不能替代目标环境中的服务与网络验证。

主要实现依据：[配置事务](../integration/manage_config.py)、[运行操作](../integration/manage_runtime.py)、[字段模型](../integration/manage_model.py)、[Web worker](../integration/manage_web.py)、[原生策略合并](../integration/manage_policy.py)、[核心重载脚本](../deploy/debian/runtime.sh)、[原控制器](../FILES/usr/bin/ppg.sh)。
