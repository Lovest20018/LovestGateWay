# 安装与升级

适用于采用 systemd 和 nftables 的 Linux amd64（x86_64）。优先支持 Debian 12/13 和 Ubuntu 22.04/24.04，也支持 Rocky Linux 9、AlmaLinux 9、Fedora、Arch Linux 等。正式安装需要管理员权限，在线安装需要访问 GitHub。安装不会替你修改宿主 IP、默认路由或主路由设置。

> 本页说明 `main` 的安装流程。在线安装脚本下载最新正式版，使用 v0.2.20 时请查阅[该版安装说明](https://github.com/Lovest20018/LovestGateWay/blob/v0.2.20/docs/debian-deployment.md)。
>
> 先选择[接入方式](gateway-access.md)。独立网关无需 LovestDNS。协作模式让 LovestDNS 选择代理域名，网关接管 IPv4 FakeIP 池和 Telegram 数据中心网段，Mihomo 仍按策略组分流。透明访问 Telegram 还需在主路由添加相应路由。

## 在线安装

```sh
curl -fsSL https://raw.githubusercontent.com/Lovest20018/LovestGateWay/main/install.sh | sudo sh
```

脚本下载最新正式版，核对发布清单、SHA256、包内文件和架构，再打开中文安装向导。没有 curl 时先按发行版选择一条命令。

```sh
sudo apt-get update && sudo apt-get install -y curl ca-certificates  # Debian / Ubuntu / Mint
sudo dnf install -y curl ca-certificates                           # RHEL 系 / Fedora，也可用 yum
sudo pacman -S --needed curl ca-certificates                       # Arch / Manjaro
```

安装向导中按回车选择「1 独立网关（默认）」，或输入 2 选择「LovestDNS 协作」。随后选择服务网卡、Web/DNS 监听和启动方式。管理密码可自行设置，留空则生成随机密码；安装结束会显示 Web 地址和密码存放位置。现有机器的 80/53 端口被占用时，在向导中改用空闲端口或专用 LAN 地址。

无人值守首次安装示例（将 `ens18` 换成实际网卡）：

```sh
curl -fsSL https://raw.githubusercontent.com/Lovest20018/LovestGateWay/main/install.sh | sudo sh -s -- --interface ens18 --install-deps --yes
```

无人值守安装和 `lovestgw-admin deploy` 全新安装均默认写入 `PPGW_ACCESS_MODE=standalone`。可传入 `--access-mode fakeip` 改选协作模式。管理菜单 7 也支持选择。升级时省略此参数，保留原值，旧配置未选择时继续使用 `legacy`。

## 发行版注意事项

安装器检查运行能力。需要 Python ≥ 3.9、PyYAML、运行中的 systemd（`/run/systemd/system` 和 `systemctl`），以及 `nft`、`ip`、`ss`、`python3`、`pgrep`、`pidof`、`nsenter`、`openvpn` 和 `openssl`。内核需支持 nftables 和透明代理。安装包沿用 `lovestgateway-<版本>-debian-amd64.tar.gz`，供各发行版共用。

本分支的发布流程以 musl 静态链接 `sniffbox`，无需匹配构建机的 glibc。Python、系统工具和独立更新的 Mihomo 仍需满足各自的运行要求。自行构建时请按 [CI 工作流](../.github/workflows/debian.yml) 安装 Rust musl 目标并校验 Bootlin 工具链，将 `MUSL_TOOLCHAIN` 指向解压目录的绝对路径，然后运行 `bash sniffbox/build.sh`。原生测试通过后，脚本会检查生成的 ELF 是否包含动态解释器或共享库依赖。

- **Ubuntu** 常有 systemd-resolved 在 `127.0.0.53:53` 监听。用 `sudo ss -lntup 'sport = :53'` 检查 TCP 和 UDP。若仅回环地址被占用，首次安装可传 `--dns-listen 192.0.2.10:53`（替换成网关实际 LAN IP）。若已有服务监听所有地址，可改用 1053 并同步设置前置 DNS 转发或客户端。仅在安排好宿主解析后按需调整 `DNSStubListener`，并复核 `/etc/resolv.conf`。
- **Ubuntu 的 ufw 和 RHEL 系、Fedora 的 firewalld** 可能限制入站和转发。按实际接口和可信网段检查 Web、DNS（TCP/UDP）及转发策略。重新加载防火墙后检查网关的 nft 规则，避免清空整套规则。
- **RHEL、Rocky、AlmaLinux 9** 若软件源找不到 `openvpn`，先检查 EPEL 是否启用。启用 SELinux 的主机如遇启动、读写或绑定失败，结合 `journalctl -u lovestgw` 和 AVC 审计记录检查文件标签与策略。安装器不会关闭防火墙或 SELinux。
- **Arch / Manjaro** 使用 `pacman -S --needed`，请先按发行版惯例维护好系统和软件仓库。其他包管理器可手工装齐依赖后运行安装器。

## 升级

在“系统设置 → 维护与更新 → LovestGateWay 更新”检查本项目 GitHub 正式版，查看发行说明并确认升级。检查只读取版本信息；确认后下载并校验指定版本，再备份和安装。重启期间管理页面与转发会短暂断开，重新登录后继续查询原任务，不要重复提交。完成后刷新页面加载新版界面。

旧版没有此入口时，先重新运行在线安装命令升级一次；命令行升级以后仍可使用。升级沿用原有网卡、监听、密码、配置、订阅和启动设置，不必手工停服务。自动化升级可加 `--yes`，无需再传网卡。

Web 更新仅支持较新的 amd64 正式发行版，检查结果 30 分钟内有效。下载失败不会替换程序；安装或启动验收失败会走原有恢复流程，若提示恢复尚未确认，请在“诊断与维护”核对事务状态。

网关程序升级与 Mihomo 核心更新相互独立。Mihomo 在“系统设置 → 维护与更新”管理；v1/v2/v3 表示 CPU 指令集型号，通常选择“自动”。已运行的网关会为官方下载提供出站路径，无需开启对外显式代理。

### 旧服务名的一次性迁移

旧版的更新器只认识旧包内文件名。第一次迁移请运行新版在线安装命令，或在解压后的新版安装包中运行 `sudo sh install.sh --yes`。不要传首次安装参数。检测到 `/etc/paopaogw` 下的 `files/ppgw.ini` 或 `instance-id` 时，安装程序会按升级处理。若同时存在新旧配置目录，安装程序会停止，请核对并备份两套配置后再处理冲突。

默认逐项保留网关、订阅、设置服务及维护定时器的运行和开机启动状态。安装程序停用旧服务，复制配置、密码、运行数据和两代 Mihomo 核心，启动并检查新服务后清理旧程序与旧命令。迁移期间需预留一份数据副本及安装备份的空间。旧浏览器会话失效，请用原密码重新登录。

原有备份移至 `/var/backups/lovestgw/legacy/`。旧索引包含旧程序和路径，仅供人工查阅。迁移成功后建议用 `sudo lovestgw-admin backup create` 创建新的完整备份。验收失败会恢复旧文件和服务。若中途断电或恢复未确认，请保留现场，在新版安装包目录运行 `sudo sh install.sh --recover --yes`，再检查服务状态。

## 离线安装或指定版本

从 [Releases](https://github.com/Lovest20018/LovestGateWay/releases) 下载安装包及同名 `.sha256`，传到目标机器。示例使用 `0.2.20`。

```sh
sha256sum -c lovestgateway-0.2.20-debian-amd64.tar.gz.sha256
tar -xzf lovestgateway-0.2.20-debian-amd64.tar.gz
cd lovestgateway-0.2.20-debian-amd64
sudo sh install.sh
```

离线包使用同一个安装向导，也可以升级现有安装。源码包用于开发，不是安装包。

## 安装后

打开 Web，在“维护与更新”安装 Mihomo，再到“订阅与策略”添加配置。新安装默认直连，UDP、IPv6、统计和自动更新 均按需启用。管理密码保存在 `/etc/lovestgw/files/ppgw.ini` 的 `clash_web_password`，仅管理员可读；升级沿用原密码。

```sh
sudo lovestgw-admin                 # 中文管理菜单
sudo lovestgw-admin status          # 服务与事务状态
sudo journalctl -u lovestgw -n 80 --no-pager
```

独立模式的直连、SOCKS5 和 OpenVPN 出站不启用 FakeIP DNS。使用订阅或本地 YAML 后由 Mihomo 监听 DNS。先配置国内直连和服务分流规则，再把测试终端的默认网关与 DNS 都指向网关，或使用 1080 显式代理。

协作模式由 sniffbox 监听 FakeIP DNS。依照[单终端协作流程](lovestdns-first-run.md)配置 LovestDNS 转发和主路由的 FakeIP 静态路由。两种模式均可在概览核对 DNS 归属和实际透明接管范围。

## 常见问题与恢复

- **GitHub 访问失败**：已安装时先确认网关可正常出站；若连在线脚本本身也下载失败，可在上面的 curl 命令中增加 `--proxy socks5h://127.0.0.1:1079`。新机器需有可用的 GitHub 网络连接，或使用离线安装包。下载失败不会替换程序。
- **安装被中断**：先运行 `sudo lovestgw-admin status`；提示需要恢复时运行 `sudo lovestgw-admin recover --yes`。
- **只安装不启动**：在向导中选择，或传入 `--startup disabled`；其他启动方式见[命令行管理](debian-management.md)。
- **卸载**：在解压后的安装包目录运行 `sudo sh uninstall.sh`，配置和数据保留。

详细服务路径、隔离机制和低层操作放在[运行机制参考](reference/debian-runtime.md)；日常设置见 [Web 使用说明](debian-web-settings.md)。
