# LovestGateWay

<img src="lovestgateway.svg" width="320" height="96" alt="LovestGateWay">

[![正式版](https://img.shields.io/github/v/release/Lovest20018/LovestGateWay)](https://github.com/Lovest20018/LovestGateWay/releases/latest)
[![Debian CI](https://github.com/Lovest20018/LovestGateWay/actions/workflows/debian.yml/badge.svg)](https://github.com/Lovest20018/LovestGateWay/actions/workflows/debian.yml)
[![GPL-3.0](https://img.shields.io/badge/license-GPL--3.0-blue)](LICENSE)

**LovestGateWay 是运行在 Linux amd64 上的 Rust FakeIP 网关。** 可在已有的 Linux 主机上管理订阅、选择节点和查看设备流量。网关通过 systemd 运行，用 nftables 接收透明流量，安装时保留主机 IP 和默认路由。

[一键安装](#一键安装) · [接入指南](docs/gateway-access.md) · [面板说明](docs/debian-web-settings.md) · [v1.0.0 变化](docs/releases/1.0.0.md) · [完整文档](docs/README.md) · [反馈问题](https://github.com/Lovest20018/LovestGateWay/issues)

![LovestGateWay 实时概览](docs/images/overview.png)

## 如何接入

| 使用场景 | DNS 和流量路径 | 首次验证 |
| --- | --- | --- |
| 独立网关（默认） | 使用订阅或本地 YAML 时，Mihomo 提供 FakeIP DNS 并按规则直连、代理或拒绝 | 确认 DNS 已监听，再将一台终端的 IPv4 默认网关和 DNS 都设为网关 LAN 地址 |
| [LovestDNS 协作](docs/lovestdns-first-run.md) | LovestDNS 筛选域名，网关接管 IPv4 FakeIP 池及 Telegram 数据中心网段，其他真实 IP 走原网络 | 保留原默认网关，配置分域转发和 FakeIP 静态路由。透明访问 Telegram 还要添加数据中心路由 |
| 只接入一个应用 | 开启带认证的 HTTP / SOCKS5 混合代理 | 在应用里填写网关 LAN 地址、端口 1080 和代理账号 |

透明接入支持 TCP 和按需开启的 UDP。出站可以选择直连、SOCKS5、OpenVPN、本地 YAML 或订阅。两种网关接入方式都能用 Mihomo 策略组。

<details>
<summary>查看接入向导、代理页和手机暗色界面</summary>

![网关初始化与接入](docs/images/setup.png)

![节点与策略组](docs/images/proxies.png)

<img src="docs/images/mobile-dark.png" width="320" alt="手机暗色代理页面">

[以上截图使用模拟数据](docs/images/README.md)。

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

新安装默认直连，可选功能按需启用。安装器不修改宿主 IP、默认路由或主路由。离线安装、端口占用与恢复方法见[安装指南](docs/debian-deployment.md)。

## 常用设置

| 想做什么 | 入口与说明 |
| --- | --- |
| 查看设备用量 | 「观测与检测」中的流量记录和分布共用时间范围，支持按设备、域名查询及 [CSV / JSON 导出](docs/debian-web-settings.md#流量范围与导出) |
| 为服务选择代理 | 在 LovestSub 的[服务库](docs/routing-library.md)中查找服务、生成策略组，预览并应用分流规则 |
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

## 架构与来源说明

网关基于 [PaoPaoGateWay](https://github.com/kkkgo/PaoPaoGateWay) 的 Rust 转发核心，保留原作者版权与 [GPL-3.0 许可](LICENSE)。LovestGateWay 独立维护 Linux 服务、配置管理和前端，按需移植上游改动。[与上游的区别](docs/project-differences-and-web-settings.md) · [移植记录](docs/upstream-maintenance.md)

网关和官方 [Mihomo](https://github.com/MetaCubeX/mihomo) 核心独立维护。LovestSub 可按提供商安排更新和配置节点专属 DoH/DoT。配置变更支持预览、备份、加载验收和失败回退。

## 文档与开发

| 需求 | 入口 |
| --- | --- |
| 安装、离线包与常见问题 | [安装指南](docs/debian-deployment.md) |
| 面板、订阅、策略与实时指标 | [Web 使用说明](docs/debian-web-settings.md) |
| 终端备份、恢复和管理 | [命令行参考](docs/debian-management.md) |
| 所有文档 | [文档导航](docs/README.md) |
| 开发环境、目录与反馈规范 | [参与开发](CONTRIBUTING.md) |
| 实现状态与验收边界 | [项目状态](docs/optimization-roadmap.md) |

终端管理可运行 `sudo lovestgw-admin`。源码主线持续开发，部署应使用正式 Release；正式包仅提供 Linux amd64，沿用 `lovestgateway-<版本>-debian-amd64.tar.gz` 文件名以兼容在线更新。
