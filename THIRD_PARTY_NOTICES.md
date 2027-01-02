# 第三方来源、版权与致谢

LovestGateWay 以 GPL-3.0-only 发布，完整许可文本见 [LICENSE](LICENSE)。本文件说明仓库中直接复用、改编、运行时依赖或提供数据的主要项目。它不替代各项目随附的许可证文本。商标和品牌名称仍归各自权利人所有。

## PaoPaoGateWay

- 项目：[kkkgo/PaoPaoGateWay](https://github.com/kkkgo/PaoPaoGateWay)
- 许可证：GPL-3.0
- 用途：LovestGateWay 的 Rust `sniffbox` 转发核心、FakeIP、TPROXY、协议嗅探、基础 Web API 和配置格式源自该项目。
- 版权：`sniffbox/` 中保留的 `Copyright (c) 2026, https://blog.03k.org` 头部属于原项目作者，应继续保留。
- 改动：LovestGateWay 在此基础上独立维护 Linux amd64 部署、双接入模式、LovestSub、设备归属、Web 面板、事务升级和流量统计适配。分时流量移植点在 [`sb-stats/src/history.rs`](sniffbox/crates/sb-stats/src/history.rs)，上游提交为 [`94c7413`](https://github.com/kkkgo/PaoPaoGateWay/commit/94c741389797dca6e0edf1f7ca19b5510f6a9905)。完整移植范围见[上游台账](.github/upstream.json)。

## Bettbox 与 Bett-rules

- 项目：[Bettbox](https://github.com/appshubcc/Bettbox)、[bett-rules](https://github.com/appshubcc/bett-rules)
- 许可证：GPL-3.0
- 用途：服务库的服务和集合元数据改编自 Bettbox 的 `routing.json`。规则库索引引用 Bett-rules 和 MetaCubeX 的 Geo 数据。Smart 选点的统计评分、门控与节点健康分级设计思路也参考 Bettbox（含 [v1.20.7 `core/smart_pick.go`](https://github.com/appshubcc/Bettbox/blob/v1.20.7/core/smart_pick.go)）。
- 说明：LovestGateWay 的 Smart 调度器是 Rust 独立实现，并保留与扩展了自身灵敏度容差、故障秒切、节点锁定及多订阅分范围/兜底能力。服务库生成器排除了 Bettbox 的脚本、图标和运行配置。对应版本、提交和文件树记录在 [`frontend/src/routing-data.js`](frontend/src/routing-data.js)。
- 致谢：[Bettbox contributors](https://github.com/appshubcc/Bettbox/graphs/contributors)。

## Mihomo 与 MetaCubeX 规则数据

- 项目：[MetaCubeX/mihomo](https://github.com/MetaCubeX/mihomo)
- 许可证：GPL-3.0
- 用途：LovestGateWay 不修改 Mihomo 官方核心。安装器从官方 Release 获取 Linux amd64 核心，按官方摘要校验后运行。项目通过 Mihomo 控制接口管理规则、代理组、DNS 和运行模式。
- 项目：[MetaCubeX/meta-rules-dat](https://github.com/MetaCubeX/meta-rules-dat)
- 许可证：GPL-3.0
- 用途：GeoSite、GeoIP 和 MRS 规则文件的在线索引与下载来源之一。规则文件按用户配置在运行时获取，未把完整 Geo 数据库复制进仓库。

## LovestDNS

- 项目：[LovestDNS](https://github.com/Lovest20018/LovestDNS)
- 许可证：GPL-3.0
- 用途：可选的协作接入模式。LovestDNS 负责分域解析和选择需要交给网关的域名，LovestGateWay 负责 FakeIP、Telegram DC 路由范围内的透明接入和 Mihomo 出站。
- 致谢：LovestGateWay 的初始化向导和面板导航在交互上参考了 LovestDNS 的管理体验。两项目独立维护，LovestGateWay 不包含 LovestDNS 的运行代码。

## Simple Icons 与 flag-icons

- [Simple Icons](https://github.com/simple-icons/simple-icons) 16.41.0 和 11.15.0
  - 许可证：图标数据以 CC0-1.0 发布，但各品牌图标可能涉及独立的商标或品牌规范。
  - 用途：服务库中的品牌图标，生成后的数据位于 [`frontend/src/routing-icons-data.js`](frontend/src/routing-icons-data.js)。
- [flag-icons](https://github.com/lipis/flag-icons) 7.9.0
  - 许可证：MIT
  - 用途：地区旗帜数据，许可证声明随 [`frontend/src/routing-icons-data.js`](frontend/src/routing-icons-data.js) 发布。

## Twemoji Country Flags

- 项目：[country-flag-emoji-polyfill](https://github.com/talkjs/country-flag-emoji-polyfill)
- 字体：`FILES/etc/config/clash/clash-dashboard/ui/TwemojiCountryFlags.woff2`
- 字体代码许可证：MIT，Copyright (c) 2022 TalkJS
- 旗帜图形：来自 Twemoji，Copyright 2019 Twitter, Inc. and other contributors，按 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 许可。
- 用途：在缺少系统国旗 Emoji 的浏览器中显示地区旗帜。字体文件以原文件形式随前端发布，未在本项目中重新制作。

## 其他运行时组件

Rust crates、Python 包和前端工具链的许可证由各自包元数据及锁文件确定。它们没有被逐项复制到本文件。发布包中的对应源代码、`Cargo.lock`、Python 依赖元数据和官方 Mihomo 离线包仍按各自许可证与来源提供。若新增直接打包的字体、图标、规则数据库或运行时二进制，应同时更新本文件和发布清单。

## 维护原则

1. 保留复用源码中的原版权头和许可证文件。
2. 区分直接复用、改编、设计借鉴和运行时下载，避免把独立实现写成上游代码。
3. 记录能够定位到提交、版本或文件树的来源。
4. 品牌图标只用于识别服务，不表示 LovestGateWay 与对应品牌存在合作或背书关系。
