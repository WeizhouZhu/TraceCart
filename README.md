# TraceCart 正式采集版本 1.0.0

本版本以 Ubuntu 现役发布 `20261207083343-collection-version-control` 为准，包含电商商城、任务签发、采集管理和浏览器采集扩展。

正式发布标签为 `v1.0.0`。采集中心独立管理数据版本，发布核对时当前启用的数据版本为 V2。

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

商城和管理界面分别启动，共用环境指定的 SQLite。联调时使用独立的本地数据库。浏览器采集扩展须用实际商城地址构建，并与目标平台的数据版本匹配。
