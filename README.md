# TraceCart 平台

此仓库包含电商商城、任务签发、采集管理和浏览器采集扩展。采集中心独立管理采集数据版本。

## 目录

| 目录 | 用途 |
| --- | --- |
| `commerce-platform/` | 商城、购物车、订单和支付 |
| `task-platform/` | 任务签发、领取和判定 |
| `data-platform/` | 采集、复核、管理界面和浏览器扩展 |
| `contracts/`、`runtime/` | 共享契约和平台运行入口 |
| `deploy/` | 部署和运行配置 |

## 构建和校验

使用支持 `node:sqlite` 的 Node.js 和 `package.json` 指定的 pnpm 版本。

```sh
pnpm install --frozen-lockfile
pnpm run check
```

商城和管理界面分别启动。Windows 本地联调默认使用独立 SQLite。Ubuntu 生产环境通过 MySQL 双库读写，操作说明见 [存储与下载](deploy/storage.md)。浏览器采集扩展须用实际商城地址构建，并与目标平台的数据版本匹配。

请求与页面的字段定义、覆盖范围及验证命令见[请求页面关联与拓扑采集](data-platform/docs/请求页面关联与拓扑采集.md)。
