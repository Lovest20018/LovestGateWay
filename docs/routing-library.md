# 服务库与规则集

策略组下的「添加服务」支持按中文别名、服务名或标签检索。勾选服务后可跨分类继续选择。「规则集查询」直接检索 GeoSite 和 GeoIP，两个视图共用选择结果。点击已选标签可移除单项。「从服务库创建」会自动填组名，确认前请检查成员和插入位置。确认仅修改编辑器草稿，仍需预览和应用。

本地 GEO 使用最近读取网关配置时的标签快照。目录条数和包含关系来自 Bettbox，实际库版本可能不同。既有 11 套组合模板保留原始在线和本地规则。服务库会将可映射的旧服务补入新索引。自定义 MRS 一次只绑定一个标签，GeoSite 对应 domain，GeoIP 对应 ipcidr。请自行核实文件内容。手工 URL、原始规则和批量编辑仍可使用。

全局规则表的异常筛选会显示同一服务跨策略组、已知父集在前、来源清单缺失、标签未核实等提示。诊断按手工规则顺序分析直接 GEO 和已识别的上游 MRS，无法推断任意自定义文件、逻辑表达式或当前实际网络可达性。新增具体规则可以选择置顶，随后在全局表调整顺序。

## 图标

点击策略组或节点组名称左侧的图标可以搜索、替换或恢复自动匹配。自动匹配只影响显示，手动选择在组的 `x-lovest-icon` 扩展字段里保存本地图标标识。保存配置后生效。现有名称中的 Emoji 会保留。图标不随规则转发给外部站点。

品牌素材来自 [Simple Icons](https://github.com/simple-icons/simple-icons) 16.41.0 和 11.15.0，地区旗帜来自 [flag-icons](https://github.com/lipis/flag-icons) 7.9.0。使用 `python scripts/build_routing_icons.py` 在维护时生成本地数据，CC0 和 MIT 声明随 routing-icons-data.js 发布。商标归各自权利人所有，仅用于识别服务。Disney+ 使用本地 D+ 文字标识。

## 数据维护

服务及集合元数据改编自 [Bettbox contributors 的 routing.json](https://github.com/appshubcc/Bettbox/blob/95850991cba269a3ddbe36f1d49cf010a37d9598/assets/scripts/routing.json)，沿用 [GPL-3.0](../LICENSE)。生成器保留服务、关键词、标签、数量与包含索引，排除上游脚本、图标和运行配置。在线文件索引取自 [bett-rules](https://github.com/appshubcc/bett-rules/tree/meta/geo) 和 [meta-rules-dat](https://github.com/MetaCubeX/meta-rules-dat/tree/meta/geo) 的 meta 分支。规则内容由网关按配置下载。版本、提交和文件树标识随 frontend/src/routing-data.js 一起发布。

在仓库根目录运行以下命令。检查只读取上游元数据，更新会将此前的目录保存在 .build/routing-data.previous.js。可使用 --commit 指定 Bettbox 完整提交。每次更新或回退后均需测试、重新构建前端并发布。

```sh
python scripts/routing_catalog.py check
python scripts/routing_catalog.py update
npm --prefix frontend test
npm --prefix frontend run build
node scripts/verify-routing-library.cjs
```

回退命令为 `python scripts/routing_catalog.py rollback`。浏览器验证依赖 Playwright 和 Chrome，可通过 PPGW_PLAYWRIGHT_MODULE 和 PPGW_BROWSER_CHANNEL 指定本机运行环境。
