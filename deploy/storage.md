# 生产存储与下载

Windows 默认打开 SQLite。Ubuntu 的两个服务先加载 /srv/tracecart/shared/tracecart.env，再加载 /srv/tracecart/shared/storage.env。后者指定 MySQL 运行账号、密码、数据库、驱动和归档脚本依赖路径。运行生产 CLI 也要按这个顺序加载配置，环境变量以已设置的为准。禁止向日志输出密码。若数据目录有 .mysql-only，程序拒绝回退到 SQLite。

- tracecart 保存新任务、会话、票据、业务状态、判定、页面、压缩明细和计数。任务编号从旧库对应场景最大值继续。只有新库接受采集写入。
- tracecart_history 保存所有旧数据，运行账号仅有 SELECT。原始表按 SQLite 行号保存，旧样本不追加业务唯一约束。历史数据不接受删除、人工失效和重验。历史请求缺少页面证据时，导出保留原始请求，不根据时间猜测。
- 管理总览只读取已完成、有效、未删除会话的汇总字段。审阅列表可以查询无效样本。总览、审阅、详情、轨迹和上下文读取两个库。

## 一次性迁移与复核

脚本针对 /srv/tracecart/shared/data/storage-check 工作目录以及当次发布目录。原库位于相邻的 collection/research-test/data.sqlite。备份为 ../backups/storage-cutover/before.sqlite。运行依赖在 storage-requirements.txt。生产环境使用 Node 22.23.3 和 Python 3.10。

1. snapshot.py 用 SQLite 在线备份接口复制已提交的 WAL 数据，执行 quick_check。迁移只读取快照。
2. init-storage.mjs 建立新库表并接续采集版本与计数器。首次运行需先创建空库 tracecart，指定 TRACECART_LEGACY_DB 和有建表权限的账号。
3. migrate-history.py 将元数据与原始记录按会话写入历史库，解压回读比对每条记录、页面归属、SHA-256、计数和元数据。中断后按会话摘要续传。切换封存后仅可使用 --verify-only。复查示例如下，使用只读历史权限的服务账号，另选报告文件。

```sh
cd /srv/tracecart/shared/data/storage-check
set -a
. /srv/tracecart/shared/storage.env
set +a
python3 /srv/tracecart/current/deploy/migrate-history.py ../backups/storage-cutover/before.sqlite --verify-only --report recheck.json
cmp verified.json recheck.json
```

4. check-storage.mjs 在指定的 QA 数据目录验证 API。仅在隔离的 tracecart_qa_cutover 库创建测试会话。使用正式库配置时不生成测试数据，设置 VERIFIED 指向迁移报告可验证汇总、全量下载和 HTTP Range。verify-archive.py 依次接收 TAR、快照、迁移报告、输出报告四个参数。
5. switch-storage.py 针对本次发布，校验旧发布路径、两份报告、数据库计数和 SQLite 写入状态。停止两个服务后再次确认源库未变，切换发布目录和环境配置，检查两个健康端点。已有新写入时禁止直接回退，须先核对增量。日常发布不重复执行迁移或切换脚本。后续发布须保留 storage.env 及其 PYTHONPATH 指向的依赖目录。

## 下载

管理员 POST /api/admin/export 获取 jobId，GET /api/admin/export/:jobId 查询进度和下载地址。最终文件为 TAR，支持 Range，链接有效期 24 小时。后续导出清理过期任务。归档包含 manifest.json、schema.json、sessions.jsonl 及 sessions/<sampleId>.msgpack.zst。索引提供文件大小与 SHA-256。每个会话先 Zstandard 解压，再 MessagePack 解码。请求只包含采集有效时间窗内的记录，未分配页面的请求和事件位于 unassignedRequests 和 unassignedEvents。页面跳转只使用显式关联。下载无需将全量数据放入浏览器内存。

导出脚本按一致性快照逐会话生成压缩文件，未变更的会话复用缓存。未变更的完整归档通过硬链接复用。缓存和归档位于 collection/exports，需监控磁盘空间。
