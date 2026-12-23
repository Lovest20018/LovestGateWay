# LovestGateWay

<img src="https://cdn.jsdelivr.net/gh/Lovest20018/LovestGateWay@v0.2.14/lovestgateway.svg" width="320" height="96" alt="LovestGateWay">

[![正式版](https://img.shields.io/github/v/release/Lovest20018/LovestGateWay)](https://github.com/Lovest20018/LovestGateWay/releases/latest)
[![Debian CI](https://github.com/Lovest20018/LovestGateWay/actions/workflows/debian.yml/badge.svg)](https://github.com/Lovest20018/LovestGateWay/actions/workflows/debian.yml)
[![GPL-3.0](https://img.shields.io/badge/license-GPL--3.0-blue)](LICENSE)

运行在 **Debian 12/13 · amd64 · systemd** 上的独立维护 Rust FakeIP 网关，通过 Web 管理订阅、节点、分流策略和运行状态。项目源自 [PaoPaoGateWay](https://github.com/kkkgo/PaoPaoGateWay)，保留上游版权与 GPL-3.0 许可，现已面向原生 Debian 场景独立演进与发版。

> **重要提示：强烈建议配合 [LovestDNS](https://github.com/Lovest20018/LovestDNS) 一起使用。**
> LovestGateWay 专注透明代理转发、FakeIP 拦截与 Mihomo 分流调度，**不包含完整的国内外分流/防污染 DNS 解析服务**，单独部署较难完整运行。推荐由 [LovestDNS](https://github.com/Lovest20018/LovestDNS) 负责上游 DNS 解析与缓存，将需要走代理的域名转发至 LovestGateWay 的 FakeIP DNS，以获得最稳健的解析与分流体验。

[安装](#一键安装) · [升级](#升级) · [智能测速](#智能测速smart说明与操作) · [架构与来源](#架构与来源说明) · [使用文档](docs/README.md) · [更新记录](CHANGELOG.md) · [问题反馈](https://github.com/Lovest20018/LovestGateWay/issues)

## 能做什么

| 功能 | 使用方式 |
| --- | --- |
| 网关转发 | FakeIP DNS、透明 TCP/UDP；保留直连、SOCKS5、OpenVPN、YAML 和订阅五种出站模式；推荐搭配 [LovestDNS](https://github.com/Lovest20018/LovestDNS) 提供上游 DNS |
| 订阅与分流 | 在 LovestSub 编辑器中管理订阅提供商、节点组、策略组、规则和各订阅独立更新计划 |
| 节点管理 | 手动切换、测速、7 天历史智能测速（支持灵敏度与多订阅范围）和提供商更新。开启故障转移的手动组显示为「手动 · 故障转移」 |
| 运行观测 | 实时连接、流量、分布、日志与设备备注；可选保存历史流量、资源使用、建连结果和出口检测延迟 |
| 局域网代理 | HTTP / SOCKS5 共用 `1080` 端口，独立填写代理用户名、密码和允许访问范围 |
| 维护与恢复 | 配置预览、后台任务、网关升级、Mihomo 独立更新、备份及失败自动回退 |

桌面与手机使用同一套面板，支持侧栏收起、亮暗主题和大列表分批展示。日常使用无需开启对外观测 API。

## 架构与来源说明

**LovestGateWay 现已作为 Debian 原生网关独立维护和发版**，不再定时同步或绑定上游 ISO 体系（仓库内历史 ISO / ARM64 / Docker 构建脚本已清理，仅在需要时按需参考上游底层转发修复，见 [历史基线与按需参考](docs/upstream-maintenance.md)）。

- **原生 Debian 12/13 amd64**：由 systemd 管理主服务与配置事务，沿用宿主 IP 和默认路由；网关程序与官方 `MetaCubeX/mihomo` 稳定版核心分别独立更新。
- **节点 DNS 策略**：LovestSub 将订阅专属 DoH/DoT 按节点域名写入 Mihomo 的 `proxy-server-nameserver-policy`，支持按需关闭 `dns_burn` 预解析（关闭后不再生成 `@subdns` 固定 IP 副本，原始域名节点仍按订阅策略实时解析）。`hosts` 域名别名会展开到目标域名并保留原 TLS SNI。
- **独立管理与观测**：自维护原生 ESM Web 面板（支持配置预览、加载验收、备份、失败回退与可撤销 HttpOnly 会话），内置可选观测 API v1 与持久运行历史。
- **开源来源与致谢**：
  - 底层转发核心与初始框架源自 [PaoPaoGateWay](https://github.com/kkkgo/PaoPaoGateWay)（GPL-3.0），保留上游版权声明与许可协议。[历史差异记录](docs/project-differences-and-web-settings.md)
  - 智能测速的 7 天位压缩小时历史、12 小时半衰期稳定度评分、贝叶斯小样本收缩、10 秒全败断网聚簇过滤与 P25 非对称滞回门控思路借鉴自 [Bettbox](https://github.com/appshubcc/Bettbox)（GPL-3.0），在 LovestGateWay 中以 Rust 独立实现并扩展了多订阅分范围判定与单订阅主力兜底。

## v0.2.19

- 侧栏与 LovestDNS 采用相同的分组方式。连接、流量和区域检测集中在「观测与检测」，实时日志和操作记录移至「诊断与维护」。
- 概览显示网关健康状态和告警，点击提示即可前往核对配置或处理待恢复任务。
- 系统设置支持跨分栏搜索。订阅编辑器的工具栏随滚动保持可见，侧栏提示哪些草稿待保存。

升级后请刷新管理页面。 [v0.2.19 发布说明](docs/releases/0.2.19.md)

## 界面预览

以下为 v0.2.19 的界面截图，使用虚构演示数据。 [仓库中的截图文件](docs/images)

![LovestGateWay 概览与运行历史](https://cdn.jsdelivr.net/gh/Lovest20018/LovestGateWay@59e856fd7bc1c55f31dad42386a7df265292a259/docs/images/overview.png)

<details>
<summary>查看代理页面与暗色手机界面</summary>

![代理页面](https://cdn.jsdelivr.net/gh/Lovest20018/LovestGateWay@59e856fd7bc1c55f31dad42386a7df265292a259/docs/images/proxies.png)

<img src="https://cdn.jsdelivr.net/gh/Lovest20018/LovestGateWay@59e856fd7bc1c55f31dad42386a7df265292a259/docs/images/mobile-dark.png" width="290" alt="暗色手机界面">

</details>

## 一键安装

在目标 Debian 机器执行：

```sh
curl -fsSL https://raw.githubusercontent.com/Lovest20018/LovestGateWay/main/install.sh | sudo sh
```

脚本下载最新正式版，校验安装包后进入中文向导，安装完成会显示 Web 地址。没有 curl 时，先运行 `sudo apt-get update && sudo apt-get install -y curl ca-certificates`。

1. 打开安装器显示的 Web 地址，使用设置的管理密码登录。
2. 在 **系统设置 → 维护与 API** 安装 Mihomo；CPU 型号通常保持“自动”。
3. 在 **订阅与策略 → 配置来源** 导入 LovestSub JSON，再按需设置节点组和规则。
4. 推荐搭配 [LovestDNS](https://github.com/Lovest20018/LovestDNS) 承担局域网主 DNS 与国内外分流解析，并在主路由配置对应的 DNS 转发与 FakeIP 路由，最后从实际终端验证网络。

新安装默认直连，可选功能按需启用。安装器不修改宿主 IP、默认路由或主路由。离线安装、端口占用与恢复方法见[安装与升级](docs/debian-deployment.md)。

## 常用设置

| 想做什么 | 入口与说明 |
| --- | --- |
| 搭配上游 DNS 解析 | 推荐部署 [LovestDNS](https://github.com/Lovest20018/LovestDNS) 作为上游与分流 DNS，将代理域名转发到 LovestGateWay 的 FakeIP DNS；LovestGateWay 自身不带完整 DNS 解析栈 |
| 使用 HTTP / SOCKS5 代理 | **系统设置 → 访问与统计 → 局域网代理**：开启后设置用户名、密码和来源范围，客户端连接网关 LAN IP 的 `1080` 端口 |
| 节点失败后自动切换 | 在 **订阅与策略 → 策略编辑 → 节点组** 选择「手动选择」，再勾选「故障转移」。日常可手动切换，全部候选失败时保留当前节点 |
| 配置智能测速与订阅范围 | 在 **订阅与策略 → 策略编辑 → 节点组** 选择「智能测速」，可设置「切换灵敏度」和「智能判定范围」（全组统一 / 按订阅分别判定 / 限制单订阅与主力全挂兜底）；代理页可看 7 日稳定度、`门控` 标记并手动锁定 |
| 切换 Mihomo 运行模式 | **代理**和**规则**页顶部提供「规则」和「全局」。核心被外部设为 `direct` 时，页面会提示直连状态，点击「规则」即可恢复分流 |
| 查看过去 1 小时 / 24 小时指标 | **系统设置 → 维护与 API**：开启观测 API 和 API 历史采集，然后在**概览 → 运行历史**查看；只供本机使用时 API 保留 `127.0.0.1` 监听 |
| 更换管理密码或监听地址 | **系统设置**：预览影响后确认应用；常规重启保留会话，密码变更后使用新密码重新登录继续查询原任务 |

历史从开启后积累，不补造过去数据。连接失败率仅代表已观测 TCP 建连结果，不等同于网站成功率；延迟来自默认出口已有的近期检测，采集不会主动测速。[完整 Web 使用说明](docs/debian-web-settings.md)

### 智能测速（Smart）说明与操作

LovestGateWay 在不魔改官方 `MetaCubeX/mihomo` 稳定版核心的前提下，在 Rust 调度器中内置 7 天统计型智能测速（历史持久化至 `/var/lib/paopaogw/smart-history.json`）：

- **怎么配置**：在 **订阅与策略 → 策略编辑** 展开节点组 → 模式选 **智能测速** → 按需设置后点击 **保存并应用**：
  - **切换灵敏度**（节点组/策略组均支持）：**保守**（`1.25×` 容差，更少切换）、**均衡**（`1.15×`，默认）、**积极**（`1.05×`，更快响应延迟变化）。
  - **智能判定范围**（节点组支持）：
    - **全组统一判定（默认）**：全组共用一条 P25 延迟门控线并按综合成本择优。
    - **按订阅分别判定**：多机场混放时按 `{订阅名}_` 前缀隔离各机场的 P25 门控基线，避免低延迟专线机场误杀普通中转机场。
    - **限制单个订阅**：日常仅在指定的 **限定订阅** 内测速与选点；默认勾选 **主力订阅全挂时允许其他订阅兜底**，主力全挂时临时切往组内其他订阅，主力恢复后自动切回。
- **怎么查看与干预**：在 **代理** 页展开智能测速组，节点卡片显示 `打分`（越低越优）及触发 P25 门控时的 **`门控`** 徽标；点击 **详情** 可查看 `7日稳定度`、`可用率`、`中位`、`波动`、`毛刺` 与样本次数；支持对单个节点手动 **锁定 / 解锁**，锁定节点故障或执行 **组测速** 会恢复自动选点。详见 [Web 使用说明 · 智能测速与订阅范围](docs/debian-web-settings.md#智能测速与订阅范围)。
- **算法来源与致谢**：7 天位压缩小时历史、12 小时半衰期稳定度评分、贝叶斯小样本收缩、10 秒全败断网聚簇防污染以及 P25 动态非对称滞回门控的统计设计思路借鉴自开源项目 [Bettbox](https://github.com/appshubcc/Bettbox)（GPL-3.0），在 LovestGateWay 中以 Rust 独立实现并扩展了多订阅分范围判定与单订阅兜底机制。

## 升级

在 **系统设置 → 维护与 API → LovestGateWay 更新** 检查并确认升级，或重新运行上面的一键命令。升级保留配置、密码、订阅和服务启动设置；重启期间会短暂断连，重新登录后继续查看原任务，完成后刷新页面。

网关程序与 Mihomo 核心分别更新。旧版没有 Web 更新入口时，先用一键命令升级一次。正式附件包含 Debian amd64 安装包、对应源码、SHA256 文件、安装入口和发布清单，见 [Releases](https://github.com/Lovest20018/LovestGateWay/releases/latest)。发布新版本不会自动升级已有服务器。

## 文档与开发

| 需求 | 入口 |
| --- | --- |
| 安装、升级与常见问题 | [安装指南](docs/debian-deployment.md) |
| 面板、订阅、策略与历史指标 | [Web 使用说明](docs/debian-web-settings.md) |
| 终端备份、恢复和管理 | [命令行参考](docs/debian-management.md) |
| 所有文档与 API | [文档导航](docs/README.md) |
| 开发环境、目录与反馈规范 | [参与开发](CONTRIBUTING.md) |
| 实现状态与验收边界 | [项目状态](docs/optimization-roadmap.md) |

终端管理可运行 `sudo ppgw-admin`。源码主线持续开发，部署应使用正式 Release；正式包仅提供 Debian amd64。
