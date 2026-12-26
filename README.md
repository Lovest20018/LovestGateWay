# LovestGateWay

<img src="https://cdn.jsdelivr.net/gh/Lovest20018/LovestGateWay@v0.2.14/lovestgateway.svg" width="320" height="96" alt="LovestGateWay">

[![正式版](https://img.shields.io/github/v/release/Lovest20018/LovestGateWay)](https://github.com/Lovest20018/LovestGateWay/releases/latest)
[![Debian CI](https://github.com/Lovest20018/LovestGateWay/actions/workflows/debian.yml/badge.svg)](https://github.com/Lovest20018/LovestGateWay/actions/workflows/debian.yml)
[![GPL-3.0](https://img.shields.io/badge/license-GPL--3.0-blue)](LICENSE)

> **安装前请确认版本。** 本页介绍 `main` 开发版。在线安装脚本下载[最新正式版](https://github.com/Lovest20018/LovestGateWay/releases/latest)。使用 [v0.2.20](https://github.com/Lovest20018/LovestGateWay/tree/v0.2.20) 时请查阅[对应版本文档](https://github.com/Lovest20018/LovestGateWay/blob/v0.2.20/docs/README.md)，该版本尚未包含双接入向导和分时流量统计。

运行在 **Linux amd64 · systemd + nftables** 上的独立维护 Rust FakeIP 网关，通过 Web 管理订阅、节点、分流策略和运行状态。项目源自 [PaoPaoGateWay](https://github.com/kkkgo/PaoPaoGateWay)，保留上游版权与 GPL-3.0 许可，现已面向原生 Linux 场景独立演进与发版。

> **两种接入方式，都支持 Mihomo 策略组。** 独立网关使用订阅或本地 YAML 时，由 Mihomo 提供完整的 FakeIP DNS，按 Mihomo 规则决定直连、代理或拒绝。也可以配合 [LovestDNS](https://github.com/Lovest20018/LovestDNS)，让直连流量留在原网络，将 FakeIP 流量交给网关按服务选代理组。需要透明访问 Telegram 时，还需将官方 DC 网段路由至网关。详见[接入方式与初始化](docs/gateway-access.md)。

[安装](#一键安装) · [升级](#升级) · [智能测速](#智能测速smart说明与操作) · [架构与来源](#架构与来源说明) · [使用文档](docs/README.md) · [更新记录](CHANGELOG.md) · [问题反馈](https://github.com/Lovest20018/LovestGateWay/issues)

## 能做什么

| 功能 | 使用方式 |
| --- | --- |
| 网关转发 | FakeIP DNS、透明 TCP/UDP；保留直连、SOCKS5、OpenVPN、YAML 和订阅五种出站模式；推荐搭配 [LovestDNS](https://github.com/Lovest20018/LovestDNS) 提供上游 DNS |
| 订阅与分流 | 在 LovestSub 编辑器中管理订阅提供商、节点组、策略组、规则和各订阅独立更新计划 |
| 节点管理 | 手动切换、测速、7 天历史智能测速（支持灵敏度与多订阅范围）和提供商更新。开启故障转移的手动组显示为「手动 · 故障转移」 |
| 运行观测 | 实时连接、流量速率、CPU、内存、流量分布、日志与设备备注 |
| 局域网代理 | HTTP / SOCKS5 共用 `1080` 端口，独立填写代理用户名、密码和允许访问范围 |
| 维护与恢复 | 配置预览、后台任务、网关升级、Mihomo 独立更新、备份及失败自动回退 |

桌面与手机使用同一套面板，支持侧栏收起、亮暗主题和大列表分批展示。

## 架构与来源说明

**LovestGateWay 现已作为 Linux 原生网关独立维护和发版**，不再定时同步或绑定上游 ISO 体系（仓库内历史 ISO / ARM64 / Docker 构建脚本已清理，仅在需要时按需参考上游底层转发修复，见 [历史基线与按需参考](docs/upstream-maintenance.md)）。

- **原生 Linux amd64**：由 systemd 管理主服务与配置事务，沿用宿主 IP 和默认路由；网关程序与官方 `MetaCubeX/mihomo` 稳定版核心分别独立更新。
- **节点 DNS 策略**：LovestSub 将订阅专属 DoH/DoT 按节点域名写入 Mihomo 的 `proxy-server-nameserver-policy`，支持按需关闭 `dns_burn` 预解析（关闭后不再生成 `@subdns` 固定 IP 副本，原始域名节点仍按订阅策略实时解析）。`hosts` 域名别名会展开到目标域名并保留原 TLS SNI。
- **独立管理面板**支持配置预览、加载验收、备份、失败回退与可撤销 HttpOnly 会话。
- **开源来源与致谢**：
  - 底层转发核心与初始框架源自 [PaoPaoGateWay](https://github.com/kkkgo/PaoPaoGateWay)（GPL-3.0），保留上游版权声明与许可协议。详见[与上游 PaoPaoGateWay 的区别](docs/project-differences-and-web-settings.md)。
  - 智能测速的 7 天位压缩小时历史、12 小时半衰期稳定度评分、贝叶斯小样本收缩、10 秒全败断网聚簇过滤与 P25 非对称滞回门控思路借鉴自 [Bettbox](https://github.com/appshubcc/Bettbox)（GPL-3.0），在 LovestGateWay 中以 Rust 独立实现并扩展了多订阅分范围判定与单订阅主力兜底。

## v0.2.20

- 活动连接和流量汇总表格适应窄屏，横向滚动时仍可关闭连接或展开详情。
- 代理页的手风琴设置覆盖策略组和原始顺序视图。延迟曲线可按百分比调节，UDP 标记独立显示。
- 页面设置同步一键隐藏状态，实时校验测速地址，支持将各组排序恢复为跟随页面。

升级后请刷新管理页面。已有的延迟曲线偏好会自动沿用，无需重新设置。 [v0.2.20 发布说明](docs/releases/0.2.20.md)

## 界面预览

以下为 v0.2.20 的界面截图，使用虚构演示数据。 [仓库中的截图文件](docs/images)

![LovestGateWay 实时概览](docs/images/overview.png)

<details>
<summary>查看代理页面与暗色手机界面</summary>

![代理页面](https://cdn.jsdelivr.net/gh/Lovest20018/LovestGateWay@18ba711b519aed05c3ba88ac6e336dc3ea6b9669/docs/images/proxies.png)

<img src="https://cdn.jsdelivr.net/gh/Lovest20018/LovestGateWay@18ba711b519aed05c3ba88ac6e336dc3ea6b9669/docs/images/mobile-dark.png" width="290" alt="暗色手机界面">

</details>

## 一键安装

安装时可以选择接入方式，也可稍后在「系统设置 → 网络与出站」初始化。先在一台终端验证，再调整全网设置。

优先支持 Debian 12/13、Ubuntu 22.04/24.04，也支持具备相同能力的 Rocky Linux 9、AlmaLinux 9、Fedora 和 Arch Linux 等。需要 Python 3.9 及以上、systemd 和 nftables。安装前请查看[各发行版注意事项](docs/debian-deployment.md#发行版注意事项)，尤其是 DNS 监听和防火墙设置。

在目标 Linux 主机执行：

```sh
curl -fsSL https://raw.githubusercontent.com/Lovest20018/LovestGateWay/main/install.sh | sudo sh
```

脚本下载最新正式版，校验安装包后进入中文向导，安装完成会显示 Web 地址。没有 curl 时，先用系统包管理器安装 `curl` 和 `ca-certificates`。

1. 打开安装器显示的 Web 地址，使用设置的管理密码登录。
2. 在 **系统设置 → 维护与更新** 安装 Mihomo；CPU 型号通常保持“自动”。
3. 在 **订阅与策略 → 配置来源** 手动添加订阅地址或导入 LovestSub JSON。预览并确认应用后，在「策略编辑」调整节点组和规则。
4. 独立使用时配置测试终端的网关或应用代理。选择 LovestDNS 协作时参照 [LovestDNS 接入指南](docs/lovestdns-first-run.md) 配置 DNS 转发、FakeIP 静态路由和 Telegram 官方 DC 路由。

新安装默认直连，可选功能按需启用。安装器不修改宿主 IP、默认路由或主路由。离线安装、端口占用与恢复方法见[安装与升级](docs/debian-deployment.md)。

## 常用设置

| 想做什么 | 入口与说明 |
| --- | --- |
| 选择 DNS 接入方式 | 独立网关启用订阅或本地 YAML 后，由 Mihomo 提供完整的 FakeIP DNS。协作模式由 [LovestDNS](https://github.com/Lovest20018/LovestDNS) 分流，仅将代理域名转给网关的 sniffbox |
| 使用 HTTP / SOCKS5 代理 | **系统设置 → 访问与统计 → 局域网代理**：开启后设置用户名、密码和来源范围，客户端连接网关 LAN IP 的 `1080` 端口 |
| 节点失败后自动切换 | 在 **订阅与策略 → 策略编辑 → 节点组** 选择「手动选择」，再勾选「故障转移」。日常可手动切换，全部候选失败时保留当前节点 |
| 配置智能测速与订阅范围 | 在 **订阅与策略 → 策略编辑 → 节点组** 选择「智能测速」，可设置「切换灵敏度」和「智能判定范围」（全组统一 / 按订阅分别判定 / 限制单订阅与主力全挂兜底）；代理页可看 7 日稳定度、`门控` 标记并手动锁定 |
| 切换 Mihomo 运行模式 | **代理**和**规则**页顶部提供「规则」和「全局」。核心被外部设为 `direct` 时，页面会提示直连状态，点击「规则」即可恢复分流 |
| 更换管理密码或监听地址 | **系统设置**：预览影响后确认应用；常规重启保留会话，密码变更后使用新密码重新登录继续查询原任务 |

[完整 Web 使用说明](docs/debian-web-settings.md)

### 智能测速（Smart）说明与操作

LovestGateWay 在不魔改官方 `MetaCubeX/mihomo` 稳定版核心的前提下，在 Rust 调度器中内置 7 天统计型智能测速（历史持久化至 `/var/lib/lovestgw/smart-history.json`）：

- **怎么配置**：在 **订阅与策略 → 策略编辑** 展开节点组 → 模式选 **智能测速** → 按需设置后点击 **保存并应用**：
  - **切换灵敏度**（节点组/策略组均支持）：**保守**（`1.25×` 容差，更少切换）、**均衡**（`1.15×`，默认）、**积极**（`1.05×`，更快响应延迟变化）。
  - **智能判定范围**（节点组支持）：
    - **全组统一判定（默认）**：全组共用一条 P25 延迟门控线并按综合成本择优。
    - **按订阅分别判定**：多机场混放时按 `{订阅名}_` 前缀隔离各机场的 P25 门控基线，避免低延迟专线机场误杀普通中转机场。
    - **限制单个订阅**：日常仅在指定的 **限定订阅** 内测速与选点；默认勾选 **主力订阅全挂时允许其他订阅兜底**，主力全挂时临时切往组内其他订阅，主力恢复后自动切回。
- **怎么查看与干预**：在 **代理** 页展开智能测速组，节点卡片显示 `打分`（越低越优）及触发 P25 门控时的 **`门控`** 徽标；点击 **详情** 可查看 `7日稳定度`、`可用率`、`中位`、`波动`、`毛刺` 与样本次数；支持对单个节点手动 **锁定 / 解锁**，锁定节点故障或执行 **组测速** 会恢复自动选点。详见 [Web 使用说明 · 智能测速与订阅范围](docs/debian-web-settings.md#智能测速与订阅范围)。
- **算法来源与致谢**：7 天位压缩小时历史、12 小时半衰期稳定度评分、贝叶斯小样本收缩、10 秒全败断网聚簇防污染以及 P25 动态非对称滞回门控的统计设计思路借鉴自开源项目 [Bettbox](https://github.com/appshubcc/Bettbox)（GPL-3.0），在 LovestGateWay 中以 Rust 独立实现并扩展了多订阅分范围判定与单订阅兜底机制。

## 升级

**仍在使用 `paopaogw` 服务的用户**请用新版一键命令或新版安装包完成[首次迁移](docs/debian-deployment.md#旧服务名的一次性迁移)。旧版 Web 更新器无法识别更名后的包。请先确认所选版本已包含 `lovestgw` 服务。

迁移后可在 **系统设置 → 维护与更新 → LovestGateWay 更新** 检查并确认升级，或重新运行上面的一键命令。升级保留配置、密码、订阅和服务启动设置。重启期间会短暂断连，重新登录后继续查看原任务，完成后刷新页面。

网关程序与 Mihomo 核心分别更新。旧版没有 Web 更新入口时，先用一键命令升级一次。正式附件包含 Linux amd64 安装包、对应源码、SHA256 文件、安装入口和发布清单，见 [Releases](https://github.com/Lovest20018/LovestGateWay/releases/latest)。发布新版本不会自动升级已有服务器。

## 文档与开发

| 需求 | 入口 |
| --- | --- |
| 安装、升级与常见问题 | [安装指南](docs/debian-deployment.md) |
| 面板、订阅、策略与实时指标 | [Web 使用说明](docs/debian-web-settings.md) |
| 终端备份、恢复和管理 | [命令行参考](docs/debian-management.md) |
| 所有文档 | [文档导航](docs/README.md) |
| 开发环境、目录与反馈规范 | [参与开发](CONTRIBUTING.md) |
| 实现状态与验收边界 | [项目状态](docs/optimization-roadmap.md) |

终端管理可运行 `sudo lovestgw-admin`。源码主线持续开发，部署应使用正式 Release；正式包仅提供 Linux amd64，沿用 `lovestgateway-<版本>-debian-amd64.tar.gz` 文件名以兼容在线更新。
