# LovestGateWay

<img src="lovestgateway.svg" width="320" height="76" alt="LovestGateWay">

[![正式版](https://img.shields.io/github/v/release/Lovest20018/LovestGateWay)](https://github.com/Lovest20018/LovestGateWay/releases/latest)
[![Linux CI](https://github.com/Lovest20018/LovestGateWay/actions/workflows/debian.yml/badge.svg)](https://github.com/Lovest20018/LovestGateWay/actions/workflows/debian.yml)
[![GPL-3.0](https://img.shields.io/badge/license-GPL--3.0-blue)](LICENSE)

**LovestGateWay 是运行在 Linux amd64 上的 Rust FakeIP 网关。** 可在已有的 Linux 主机上管理订阅、选择节点和查看设备流量。网关通过 systemd 运行，用 nftables 接收透明流量，安装时保留主机 IP 和默认路由。

[一键安装](#一键安装) · [接入指南](docs/gateway-access.md) · [面板说明](docs/debian-web-settings.md) · [更新记录](CHANGELOG.md) · [完整文档](docs/README.md) · [反馈问题](https://github.com/Lovest20018/LovestGateWay/issues)

![LovestGateWay 实时概览](docs/images/overview.png)

[v1.0.2](docs/releases/1.0.2.md) 改进了[智能测速](docs/debian-web-settings.md#智能测速与订阅范围)，优先避开持续变慢或近期频繁失败的节点。[客户端订阅管理](docs/debian-web-settings.md#客户端订阅管理) 会为缺少测速地址的 `url-test` 组补齐默认地址。

## 如何接入

| 使用场景 | DNS 和流量路径 | 首次验证 |
| --- | --- | --- |
| 独立网关（默认） | 使用订阅或本地 YAML 时，Mihomo 提供 FakeIP DNS 并按规则直连、代理或拒绝 | 确认 DNS 已监听，再将一台终端的 IPv4 默认网关和 DNS 都设为网关 LAN 地址 |
| [LovestDNS 协作](docs/lovestdns-first-run.md) | LovestDNS 筛选域名，网关接管 IPv4 FakeIP 池及 Telegram 数据中心网段，其他真实 IP 走原网络 | 保留原默认网关，配置分域转发和 FakeIP 静态路由；透明访问 Telegram 还要添加数据中心路由 |
| 只接入一个应用 | 开启带认证的 HTTP / SOCKS5 混合代理 | 在应用里填写网关 LAN 地址、端口 `1080` 和代理账号 |

透明接入支持 TCP 和按需开启的 UDP。出站可以选择直连、SOCKS5、OpenVPN、本地 YAML 或订阅。两种网关接入方式都能使用 Mihomo 策略组。

<details>
<summary>查看接入向导、代理页和手机暗色界面</summary>

![网关初始化与接入](docs/images/setup.png)

![节点与策略组](docs/images/proxies.png)

<img src="docs/images/mobile-dark.png" width="320" alt="手机暗色代理页面">

[以上截图使用模拟数据](docs/images/README.md)。

</details>

## 一键安装

优先支持 Debian 12/13、Ubuntu 22.04/24.04，也支持具备相同能力的 Rocky Linux 9、AlmaLinux 9、Fedora 和 Arch Linux 等（要求 Linux amd64、Python 3.9+、systemd 和 nftables）。安装前请查看[各发行版注意事项](docs/debian-deployment.md#发行版注意事项)，尤其是 DNS 监听和防火墙设置。

在目标 Linux 主机执行：

```sh
curl -fsSL https://raw.githubusercontent.com/Lovest20018/LovestGateWay/main/install.sh | sudo sh
```

脚本会下载最新正式版并校验安装包，随后进入中文向导，安装完成后显示 Web 地址。没有 `curl` 时，先用系统包管理器安装 `curl` 和 `ca-certificates`。

1. 打开安装器显示的 Web 地址，使用设置的管理密码登录。
2. 在 **系统设置 → 维护与更新** 安装 Mihomo；CPU 型号通常保持“自动”。
3. 在 **订阅与策略 → 配置来源** 手动添加订阅地址或导入 LovestSub JSON。预览并确认应用后，在「策略编辑」调整节点组和规则。
4. 独立使用时配置测试终端的网关和 DNS，或使用显式代理；选择 LovestDNS 协作时参照 [LovestDNS 接入指南](docs/lovestdns-first-run.md) 配置 DNS 转发、FakeIP 静态路由和 Telegram 官方 DC 路由。

新安装默认直连，可选功能按需启用；安装器不修改宿主 IP、默认路由或主路由。安装时可选择接入方式，也可稍后在 **系统设置 → 网络与出站** 切换。离线安装、端口占用与恢复方法见[安装指南](docs/debian-deployment.md)。

## 常用设置

| 想做什么 | 入口与说明 |
| --- | --- |
| 查看设备用量 | 「观测与检测」中的流量记录和分布共用 8 个时间范围，支持按设备、域名查询及 [CSV / JSON 导出](docs/debian-web-settings.md#流量范围与导出) |
| 管理设备备注 | 「观测与检测」与「日志」共用[设备备注](docs/debian-web-settings.md#设备备注)，支持多 IP 绑定与确认 MAC 后自动跟随 |
| 为服务选择代理 | 在 LovestSub 的[服务库](docs/routing-library.md)中查找服务、生成策略组，预览并应用分流规则 |
| 选择 DNS 接入方式 | 独立网关启用订阅或本地 YAML 后由 Mihomo 提供 FakeIP DNS；协作模式由 [LovestDNS](https://github.com/Lovest20018/LovestDNS) 分流，仅将代理域名转给网关 |
| 使用 HTTP / SOCKS5 代理 | **系统设置 → 访问与统计 → 局域网代理**：开启后设置用户名、密码和来源范围，客户端连接网关 LAN IP 的 `1080` 端口 |
| 节点失败后自动切换 | 在 **订阅与策略 → 策略编辑 → 节点组** 选择「手动选择」并勾选「故障转移」；日常可手动切换，全部候选失败时保留当前节点 |
| 配置智能测速与订阅范围 | 在 **订阅与策略 → 策略编辑 → 节点组** 选择「智能测速」，内置 7 天持久化统计评分，支持切换灵敏度与多订阅判定范围（全组统一 / 按订阅分别判定 / 限制单订阅与兜底）；详见[智能测速与订阅范围](docs/debian-web-settings.md#智能测速与订阅范围) |
| 切换 Mihomo 运行模式 | **代理**和**规则**页顶部提供「规则」和「全局」切换；核心被外部设为 `direct` 时会提示直连状态，点击「规则」即可恢复分流 |
| 更换管理密码或监听地址 | **系统设置**：预览影响后确认应用；常规重启保留会话，密码变更后使用新密码重新登录继续查询原任务 |

完整界面与操作边界见 [Web 使用说明](docs/debian-web-settings.md)。

## 运行方式与规则链路

LovestGateWay 由三个部分协同工作：`sniffbox` 是 Rust 网关核心，负责透明 TCP/UDP 接入、协议嗅探、FakeIP 映射、连接管理和 nftables 规则；Mihomo 负责 DNS、代理出站和规则匹配；Web 面板与 `lovestgw-admin` 负责生成配置、备份、应用和验收，不直接替代核心的规则判断。

- **独立网关模式**：测试终端将 IPv4 默认网关和 DNS 都指向 LovestGateWay。启用订阅或本地 YAML 并安装 Mihomo 后，Mihomo DNS 先将域名解析为 FakeIP，随后按规则顺序交由指定策略组、`DIRECT`、`REJECT` 或 `MATCH` 兜底；透明流量经 nftables 进入 `sniffbox` 转发，显式 HTTP / SOCKS5 代理直接进入认证代理端口。接入方式与规则配置彼此独立，详见[接入指南](docs/gateway-access.md)。
- **LovestDNS 协作模式**：终端继续使用 LovestDNS 和原默认网关。LovestDNS 仅把需要代理的域名解析为 FakeIP，主路由将 FakeIP 网段（及可选 Telegram 官方 DC 网段）送到网关，其他真实 IP 流量仍走原网络。
- **私有 DNS 与节点解析**：LovestSub 支持为每个订阅单独配置 DoH / DoT，生成 Mihomo 配置时写入 `proxy-server-nameserver-policy`，仅用于对应订阅的节点域名解析，避免与公共 DNS 或普通客户端域名解析混用。开启节点预解析时会按订阅私有 DNS 预解析并缓存副本，关闭后仍按实时策略解析。

## 与 PaoPaoGateWay 的主要差异

LovestGateWay 保留了上游 `sniffbox` 的转发基础，但已作为独立项目维护和发布，不再自动同步上游仓库。

| 范围 | LovestGateWay 的实现 | 与上游的区别 |
| --- | --- | --- |
| 部署 | 原生安装到 Linux amd64，使用 systemd、nftables 和宿主机网络 | 不提供上游 ISO、Docker 定制镜像或 ARM64 安装包 |
| 接入方式 | 独立网关和 LovestDNS 协作两种模式，可在初始化向导切换 | 增加独立网关模式，协作模式保留 FakeIP 和 Telegram DC 的接管边界 |
| DNS | Mihomo FakeIP DNS、LovestDNS 协作，以及每个订阅独立的 DoH / DoT 节点解析策略 | 私有节点 DNS 由 LovestSub 生成 `proxy-server-nameserver-policy`，与客户端 DNS 分开 |
| 订阅和规则 | LovestSub、服务库、GeoSite / GeoIP 查询、规则顺序检查、预览和失败回退 | 替换原 PPsub 的主要 Web 操作，同时兼容旧 `ppsub.json` 和完整 Mihomo 配置导入 |
| 节点选择 | 7 天持久化 Smart 统计，可调灵敏度、按订阅判定、限定订阅和故障转移 | 上游主要使用最近少量测速样本，本项目增加持久化和多订阅范围控制 |
| 流量统计 | 8 个时间范围按增量统计，保留设备编号、设备历史归属和 CSV / JSON 导出 | 在上游分时统计基础上保留本地设备维度，并扩大历史明细容量 |
| 配置运维 | Web 与 CLI 共用预览、备份、事务锁、应用验收和失败恢复 | 增加原生 Linux 的配置迁移、服务状态保留和可回滚升级流程 |
| Web 面板 | 独立维护初始化、订阅、设备、流量、日志和任务进度页面 | 不依赖上游 Web 制品，也不内置 Cloudflared |

完整的逐项对照、保留的兼容接口和选择性移植记录见[与上游的区别](docs/project-differences-and-web-settings.md)和[历史基线与按需参考](docs/upstream-maintenance.md)。

## 架构与来源说明

网关基于 [PaoPaoGateWay](https://github.com/kkkgo/PaoPaoGateWay) 的 Rust 转发核心，保留原作者版权与 [GPL-3.0 许可](LICENSE)。LovestGateWay 独立维护 Linux 服务、配置管理和前端，按需移植上游改动。服务库元数据与智能测速统计思路参考自 [Bettbox](https://github.com/appshubcc/Bettbox)（GPL-3.0），详见[与上游的区别](docs/project-differences-and-web-settings.md)、[移植记录](docs/upstream-maintenance.md)与[第三方来源与致谢](THIRD_PARTY_NOTICES.md)。

网关与官方 [Mihomo](https://github.com/MetaCubeX/mihomo) 核心独立维护。配置变更支持预览、备份、加载验收和失败回退。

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
