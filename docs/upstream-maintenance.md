# 历史基线与按需参考

LovestGateWay 源自 [kkkgo/PaoPaoGateWay](https://github.com/kkkgo/PaoPaoGateWay)，永久保留上游来源、原有版权头与 GPL-3.0 许可。

本项目现已面向 Linux amd64 原生部署**独立演进与发版**，不再定时跟踪上游主分支，也不再自动创建上游评审分支或草稿 PR。

## 历史基线记录

历史来源与早期已审查提交记录保留在 [.github/upstream.json](../.github/upstream.json)（供正式发布清单的来源溯源使用）：

| 字段 | 含义 | 记录值 |
| --- | --- | --- |
| `merged_base` | 进入本项目 Git 祖先链的初始上游基线 | `4a5757e93a46669a54c9e5864d7b4a8d5484da76` |
| `reviewed_head` | 历史逐项审查完成的上游提交 | `8a165c2b1dcbb3f21426791e155ec88e4c5e9a84` |
| `reviewed_release` | 历史审查对应的上游稳定发布 | `20261120-8a165c2` |

另按功能移植了 `94c7413` 的分时流量统计，保留本地设备编号和旧 SSE 接口。详见[功能对比](project-differences-and-web-settings.md)。

## 按需只读参考

如果未来需要查看上游对 `sniffbox` 底层（TPROXY / UDP / FakeIP / 依赖安全修复）是否有值得借鉴的变更，可按需执行只读对照：

- **GitHub Actions 手动运行**：[Review upstream updates](../.github/workflows/upstream.yml) 仅保留 `workflow_dispatch` 手动触发与只读 `contents: read` 权限，生成差异报告摘要和 artifact，不创建分支、不提 PR、不修改主线。
- **本地只读检查**：

```sh
git fetch --no-tags https://github.com/kkkgo/PaoPaoGateWay.git main:refs/remotes/upstream/main
python3 scripts/check-upstream.py --release-tag 20261120-8a165c2 \
  --output dist/upstream-report.md --json-output dist/upstream-status.json
```

如需借鉴特定底层修复，按功能独立移植到本项目并通过完整 Debian CI 验收，切勿使用 GitHub「Sync fork」覆盖本项目主线。
