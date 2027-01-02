# 文档导航

首次使用从安装指南开始，日常设置通过 Web 完成。主线文档包含正式版之后的改动，已发布功能请对照相应版本的发布说明。

版本 [v1.0.2](releases/1.0.2.md) · [更新记录](../CHANGELOG.md) · [正式安装包](https://github.com/Lovest20018/LovestGateWay/releases/latest)

| 需求 | 文档 |
| --- | --- |
| 与上游相比，部署、分流和统计有哪些变化 | [LovestGateWay 与 PaoPaoGateWay 的区别](project-differences-and-web-settings.md) |
| 独立网关和 LovestDNS 协作如何选择 | [接入方式与初始化](gateway-access.md) |
| LovestDNS 协作模式首次配置、静态路由与排障 | [LovestDNS 首次接入](lovestdns-first-run.md) |
| 安装、离线包与常见问题 | [Linux 安装指南](debian-deployment.md) |
| 为 Bettbox / Mihomo 生成独立订阅 | [客户端订阅管理](debian-web-settings.md#客户端订阅管理) |
| 面板导航、订阅、策略及设置 | [Web 使用说明](debian-web-settings.md) |
| 在 LovestSub 中检索服务、GeoSite / GeoIP 与自定义图标 | [服务库与规则集](routing-library.md) |
| 代理账号、故障转移和实时指标 | [首页常用设置](../README.md#常用设置) · [Web 详细说明](debian-web-settings.md) |
| 命令行管理、备份和恢复 | [命令行参考](debian-management.md) |
| 已完成内容、待验收场景 | [项目状态](optimization-roadmap.md) |

## 开发与维护

- [参与开发与目录说明](../CONTRIBUTING.md) · [测试与验收](testing.md)
- [前端源码](../frontend/README.md) · [截图复现](images/README.md)
- [发布流程](releasing.md) · [版本变化](../CHANGELOG.md) · [GitHub Releases](https://github.com/Lovest20018/LovestGateWay/releases)
- [历史基线与按需参考](upstream-maintenance.md)
- [第三方来源、版权与致谢](../THIRD_PARTY_NOTICES.md)

## 专项参考

按遇到的问题查阅，无需逐份阅读。

- [Debian 运行机制](reference/debian-runtime.md)
- [Mihomo 热加载边界](mihomo-reload-assessment.md) · [新连接窗口](mihomo-selection-window.md)
- [节点选择保留](node-selection-persistence.md) · [浏览器管理会话](browser-sessions.md)

<details>
<summary>历史设计资料</summary>

- [v0.2.12 起的性能测量与优化记录](optimization-roadmap.md#历史优化记录)
- [早期 UI 实施记录](ui-optimization-plan.md)
- [UI 优化原始设计](reference/ui-optimization-history.md)：保留当时的判断、阶段状态与测量，不作为当前待办。

</details>
