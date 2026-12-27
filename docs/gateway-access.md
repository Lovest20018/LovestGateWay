# 网关初始化与接入方式

从概览点击「继续初始化」或「查看参数」进入独立的「网关初始化与接入」页面（面板路径 `#/setup`），可查看四步进度、复制当前参数并返回概览。进度只反映网关本机状态，终端与主路由需要另行验证。

全新安装默认选择独立网关。可在向导中改选 LovestDNS 协作，也可在「系统设置 → 网络与出站 → 网关接入方式」选择并预览。选择接入方式决定哪些透明流量由网关接管。出站模式决定网关如何处理这些流量。两项设置相互独立，切换接入方式不会改写订阅、节点组、策略或主路由。

| 项目 | 独立网关 | LovestDNS 协作 |
|---|---|---|
| 客户端 DNS | LovestGW 的 Mihomo DNS（订阅或本地 YAML） | LovestDNS |
| DNS 归属 | Mihomo，直连、SOCKS5、OpenVPN 出站时关闭 | sniffbox，仅为转发来的域名生成 FakeIP |
| 透明入口 | 经指定网卡送达的非本地 TCP 及按配置启用的 UDP | 当前 IPv4 FakeIP 地址池和 Telegram 官方 DC 网段，保留本地地址豁免 |
| 谁决定是否代理 | Mihomo 规则可选 DIRECT、代理组或 REJECT | LovestDNS 先筛出代理域名，除 Telegram DC 外的真实 IP 流量走原网络 |
| 谁选代理组 | Mihomo 规则 | Mihomo 规则 |
| 终端路径 | 终端或主路由将待处理流量交给网关 | 主路由将 FakeIP 网段交给网关，透明访问 Telegram 时另加 DC 路由 |

## Linux 主机的 DNS 监听

先用 `sudo ss -lntup 'sport = :53'` 检查占用。Ubuntu 的 systemd-resolved 若仅占用回环地址，可将 `PPGW_DNS_LISTEN` 设为网关具体的 LAN IP 和端口 53。若已有 DNS 服务监听所有地址，可让网关监听 1053，再把查询转发到该端口。协作模式仅转发应返回 FakeIP 的域名。检查 ufw 或 firewalld 是否允许可信客户端访问所选 TCP 和 UDP 端口，详见[发行版注意事项](debian-deployment.md#发行版注意事项)。

## 独立使用

1. 在「系统设置 → 维护与更新」安装 Mihomo。全新安装的初始出站为直连，此时没有 FakeIP DNS 监听。
2. 配置订阅或本地 YAML，确认 Mihomo 使用规则模式。在[规则库](routing-library.md)中选择国内直连规则，如 `GEOSITE,cn,DIRECT`、`GEOIP,CN,DIRECT`，将需要代理的服务交给各自的策略组，最后添加 MATCH 兜底。信任 DNS 应返回真实 IP，不能指回本机的 FakeIP 入口。LovestSub 的节点域名仍可使用订阅专属 DoH/DoT。
3. 概览显示 DNS 由 Mihomo 接管后，确认代理访问范围允许测试终端。将一台测试终端的 **IPv4 默认网关和 DNS 都指向 LovestGW 的 LAN 地址**。若 DNS 端口不是 53，请使用支持指定端口的客户端或另配转发。只想接入单个应用时，可在「访问与统计」开启带认证的 HTTP / SOCKS5 显式代理，应用连接网关的 1080 端口。

普通域名的 A 记录应落在配置的 FakeIP 网段内。局域网、本机、时间同步和连通性检测等过滤域名走真实解析。分别访问直连目标和代理目标，在「观测与检测 → 活动连接」（概览与初始化页快捷入口显示为「实时连接」）核对出口。UDP、IPv6 和 QUIC 需单独检查。

默认推荐 `7.0.0.0/8`，以避开 Chrome 本地网络访问（LNA）限制和 nftables 的 `@localnetwork` 放行范围。该网段若有真实目的地址需求，应规划其他地址池。禁止使用与本地放行范围重叠的网段，包括 RFC1918 私网。可选 `198.18.0.0/15`，但部分浏览器可能显示 LNA 弹窗。

## 新建 LovestSub

安装 Mihomo 后，在「订阅与策略 → 配置来源」选择「手动添加订阅地址」，为每个订阅填写唯一名称和 HTTP(S) 链接。独立网关默认附带局域网直连和两份在线 MRS 规则集，首次运行需能下载规则文件。新建的两份规则集使用网关配置目录 `/etc/config/clash/` 下的 `lovestsub-*.mrs` 缓存，迁移至其他系统时请核对路径。Mihomo 的 `-t` 只校验配置，无法确认下载成功。若规则未加载，国内流量可能匹配兜底代理，请在「规则」页核对规则集。LovestDNS 协作已在 DNS 侧分流，默认只保留兜底代理。预览并确认后，到「策略编辑」调整默认代理、节点选择和自动选择。迁移时可导入 JSON，已有本机配置时留空复用。

## LovestDNS 协作

按[单终端协作步骤](lovestdns-first-run.md)配置分域转发和静态路由。直连域名返回真实地址。代理域名返回 FakeIP，Mihomo 可以分别交给流媒体、AI 或其他策略组。保持规则模式，MATCH 应指向代理组。核对 DIRECT 规则、组内 DIRECT 成员和失败直连设置，显式直连仍会被执行。切勿将网关设为所有终端的默认下一跳。

Telegram 登录可能直接连接数据中心（DC）的真实 IP，绕过 DNS。需要透明访问时，主路由除 FakeIP 路由外，还需将 [Telegram 官方 DC 网段](lovestdns-first-run.md#telegram-静态路由)指向网关。仅在启用网关 IPv6 时接管 IPv6 DC，其他真实 IP 流量仍走原路由。

## 切换与回退

切换经服务设置预览、备份、重启和验收，连接可能短暂中断。先记录原 DNS、路由和接入方式。切回独立模式时，先确认 Mihomo DNS 正常，再同步更新终端默认网关和 DNS。两种模式的地址映射互不共享，切换后请清理缓存并检查分流规则。切到协作模式前先让其他真实地址走原路由。未选择的旧部署保持原接管范围，不自动修改正在运行的转发。

新装非交互参数为 `--access-mode standalone` 或 `--access-mode fakeip`。升级保留原设置。后端持久化为 service.env 的 `PPGW_ACCESS_MODE`，仅旧配置缺失此字段时按 `legacy` 处理，保持全量接管和 sniffbox DNS。
