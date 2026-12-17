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

管理员 POST /api/admin/export 获取 jobId，GET /api/admin/export/:jobId 查询进度和下载地址。最终文件为 TAR，支持 Range，链接有效期 24 小时。后续导出清理过期任务。归档包含 manifest.json、schema.json、sessions.jsonl、labels.jsonl 及 sessions/<sampleId>.msgpack.zst。索引提供文件大小与 SHA-256。每个会话先 Zstandard 解压，再 MessagePack 解码。主请求计数覆盖有效时间窗，窗外请求另存于 outsideWindowRequests，未分配页面的请求和事件位于 unassignedRequests 和 unassignedEvents。页面跳转只使用显式关联。下载无需将全量数据放入浏览器内存。

导出脚本按一致性快照逐会话生成压缩文件，未变更的会话复用缓存。未变更的完整归档通过硬链接复用。缓存和归档位于 collection/exports，需监控磁盘空间。

## MySQL 研究下载

服务端直接导出研究数据。labels.jsonl 保存 sampleId、原始 label、actor（Human、Script、Agent）、sourceSubtype、experimentId、scenarioId、实验 batchId 和完整 task，以 sampleId 连接 sessions.jsonl。文件名和索引不能作为模型特征。使用 python deploy/verify-archive.py sessions.tar 校验研究包。

每个会话包含 pages、unassignedRequests 和 unassignedEvents。页面数组下标标识页面，document 标识会话内文档，previous 指向显式前驱页，未知或多义时为 null。事件取 clientTimestamp，请求取 clientStartedAt。clientOffsetMs 相对最早保留的客户端时间，缺失值为 null，排在末尾。服务端仅按原入库规则核对有效采集窗口和过滤前总数。清单和索引报告过滤后的条数。

按已完成、有效、未删除的会话导出。请求和事件保留原始字段，包括 payloadJson、请求参数、协议、标识符和原始时间。页面保留原始页面及文档 ID、路由、前驱和局部索引。browserSnapshots 的 data.componentsJson 是原始浏览器环境，未混淆。session 保留会话信息，business 和 businessState 分别保存业务流水及状态，verdict 保留业务判定，agentContexts 保存 Agent 上下文及分片。包内含敏感环境和实验数据，应限制访问。

排除上传批次、采集生命周期、采集授权、传输模式、控制事件和采集质量检查。实验 batchId 与上传批次无关。网络事件 elapsedMs 为客户端观测值。原始库仍用于审计。独立的 Windows SQLite 测试导出沿用本地格式。研究包使用 research- 任务目录，旧下载链接失效。归档脚本内容变更后自动重建缓存。


每条请求及事件单独携带 serverTiming，缺失的字段省略。客户端时间轴不使用该对象。请求的 appReceivedAt 是应用收到请求的时间，bodyParsedAt、responseReadyAt、responseFinishedAt 分别对应解析完成、响应就绪、响应完成。当前请求的旧字段 serverReceivedAt 实际表示响应完成，历史记录按 serverTimestampSemantics 解读。durationMs 为处理毫秒数，两个 MonotonicNs 字段为同一进程内的纳秒字符串。事件的 serverReceivedAt 是整批接收时间，可能暴露上传批次，建模前应单独处理。
