# 界面截图

README 使用真实前端源码和完全虚构的演示数据生成截图，不连接运行中的网关。节点名称、统计值、版本显示及文档示例地址均不代表真实部署或性能结果。

- `overview.png` 展示 v0.2.20 的亮色桌面概览和实时图表。
- `proxies.png`：桌面代理页面，亮色。
- `mobile-dark.png`：390px 手机代理页面，暗色。
- `device-remarks.png` 展示设备管理中的自动识别、MAC 与近期活动，取自 `scripts/verify-monitors-fixture.cjs` 生成的 `connections-device-manager-desktop.png`。

## 更新截图

需要 Node.js、Playwright 和本机 Chrome。使用 Playwright 自带的 Chromium 时，设置环境变量 `PPGW_BROWSER_CHANNEL=chromium`。先安装 Playwright，或将 `PPGW_PLAYWRIGHT_MODULE` 指向已有 Playwright 模块，然后在项目根目录运行：

```sh
node frontend/build.mjs --output dist/docs-ui
node scripts/capture-doc-screenshots.cjs dist/docs-ui docs/images
```

设备备注图由监控夹具生成。在同一构建目录上运行夹具，然后复制桌面备注列表截图。

```sh
node scripts/verify-monitors-fixture.cjs dist/docs-ui dist/monitor-docs
cp dist/monitor-docs/connections-device-manager-desktop.png docs/images/device-remarks.png
```

渲染脚本拦截所有请求，只返回脚本内演示数据和本地构建文件；遇到未定义接口、外部地址或页面错误会失败。公开前逐张检查图片内容，避免用真实部署截图替换演示数据。

README 使用仓库内的概览图，其余图片通过 jsDelivr 加载。换图后，将预览说明和图片链接更新到包含新图片的已公开标签或提交。
