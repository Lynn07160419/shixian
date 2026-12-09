# 自习课表后端联通

事线通过回环服务 `shixian-study.service` 复用 `/opt/pku-classrooms/scripts/personal_api.py` 和 `personal_calendar.py`。桥接服务以原来的 `pku-classrooms` 用户运行，使用现有 Python venv、个人数据库和课程校验逻辑。无需改动公共自习服务、采集程序或数据库结构；事线同步服务没有直接访问自习数据库的文件权限。

## 配置

在服务器 `/etc/shixian-sync/study.json` 保存以下配置，目录和文件只允许 root 访问，不加入仓库。`key` 使用 `secrets.token_urlsafe(32)` 新生成；`owner` 必须与事线账号名称一致，且为用户明确授权关联的自习账号。

```json
{
  "owner": "your-account",
  "owner_id": "the-existing-study-user-id",
  "key": "generate-on-the-server",
  "origin": "https://39.96.206.228",
  "url": "http://127.0.0.1:8802/bridge"
}
```

将 `study_gateway.py`、`study_client.py` 和事线服务的其他 Python 源码放在 `/opt/shixian-sync`。安装 `shixian-study.service` 到 `/etc/systemd/system/`；将 `shixian-study-sync.conf` 安装到 `/etc/systemd/system/shixian-sync.service.d/study.conf`。两个服务均通过 systemd `LoadCredential` 读取连接密钥。先启动桥接服务，再重启事线同步服务。

空闲教室查询还需安装同目录的 `classroom_query.py`、`classroom_query.mjs` 和系统 Node.js。桥接服务携带关联账号的会话向固定回环地址 `127.0.0.1:8792/api/data` 读取数据，保留源平台访问验证，再调用 `/opt/pku-classrooms/site/dist` 的 `engine.mjs`、`capacity.mjs`、`floors.mjs` 计算；不传递任意网址，不读取采集凭据，不修改源平台文件。`POST /api/shixian/study/classrooms` 只接受查询参数并返回最多 20 间教室和分页信息，模型工具为 `query_classrooms`。

查询回归运行 `SHIXIAN_STUDY_SITE=/path/to/study/site/dist node --test tests/classrooms.mjs` 及同环境的 `python -m unittest discover -s tests -p classrooms.py`。使用源平台真实引擎及独立 HTTP 样例，覆盖时点、全程空闲、连续课程课间、闭楼、容量楼层、分页、完整日期与访问验证；原课表联通测试同时覆盖查询身份和记录保留。

安排默认避开占用，明确指定的重叠通过 `overlap_reason` 进入确认预览。`check-schedule` 使用已有桥接密钥签名当前日期、条目时间/文字、原因和冲突发生次序/版本，返回 `overlap_approval`；前端只在用户确认后保存该字段。保存时重新查阅占用并校验签名，旧确认不能批准新时间或新增占用。勾选完成不改变时间，可继续同步；普通备份保留这些可选字段，无 SQL 结构迁移。密钥轮换后，修改已有重叠安排时需要重新确认，原记录仍保留。

发布模型相关代码时一并发布 `server/skills` 中的两份 `SKILL.md`；同步服务启动时固定加载它们。来源和许可在同目录的 `SOURCES.md`、`LICENSES.md`。这些规则指导任务分块、休息用餐和缓冲，不运行上游脚本或新增外部日历依赖。

课表标题标了停课的那一次（「（停课）」、末尾「停课」、开头「停课：」，或「（取消）」「（已取消）」）不算占用：`study_client.is_cancelled` 统一判断，`calendar` 给事件加 `cancelled` 字段，`timetable_conflicts` 跳过这些事件，模型说明同步注明。名字里恰好含「停课」二字的普通事件（如「停课通知会」）不受影响。无需数据库或源平台改动。

全天表由页面将自主任务和实时课表按时间合并，不把原课程复制到 `schedules.items`。`propose_schedule` 立即返回草案，后续聊天更新同一张表；保存按钮再次读取课表并检查签名。草案沿用标签页聊天存储，保存后的安排继续跨设备同步。

学习条目可有 `focus={work_minutes, session_minutes, break_minutes}`，由前端生成准确的学习/休息分段，后端 `schedule_math.py` 校验参数及总时长，签名同时绑定该节奏。旧版没有 `focus` 的安排保持兼容，原重叠确认签名也保持有效；无需数据库结构迁移。回退时保留现有数据库，新字段会随记录一同保留。

`owner_id` 在首次关联时从自习数据库按已确认用户名读取并固定保存。运行期间同时检查用户名和用户 ID；删除后重新注册同名账号不会继承原来的事线权限，不要在重启时重新按同名账号覆盖关联 ID。

桥接服务只绑定 127.0.0.1:8802，所有操作都验证连接密钥，不配置任何公网 Nginx 转发。来源平台 Cookie `__Host-pku_session` 是 Secure、HttpOnly、Path=/，在同一个 IP 的 HTTPS 443 和 8443 端口间由浏览器共享。事线入口写请求继续检查自己的 Origin；桥接服务仅给已关联身份调用原课表 API，并由原 API 检查课程归属、CSRF 和版本号。

事线登录沿用原账号密码校验，成功后由受信任的本机桥接服务为关联账号发放共享会话，不复制或改写任一平台的密码。自习平台登录后，事线只接受配置的 owner；其他账号即使同时持有旧事线会话也不能进入。旧事线会话迁移时撤销原令牌，共享会话过期或退出后两处均须重新登录。

## 发布与回退

发布前使用 SQLite 在线 backup API 分别备份 `/var/lib/shixian-sync/records.sqlite3`、`/var/lib/pku-classrooms/personal.sqlite3`，运行完整性检查。备份原程序文件、systemd 配置和已有连接配置。备份文件放在网页目录外，目录 700、数据库文件 600。先在临时库验证，再更新事线服务源码、构建产物和新桥接服务。不要覆盖两个状态目录或将线上数据库复制到源码仓库。

回退只恢复程序、systemd 配置及连接配置，保留两个当前数据库和发布后新增的课表、事线记录、附件。回退到仅支持旧会话的事线程序后，用户需要重新在事线登录；共享会话仍可在自习平台使用。不需要停止或重启公共自习服务、教室采集或显示服务。

发布后验证两个方向的登录、退出、原有课表和事线附件完整性、模型课表增改删及安排冲突拦截。正式站测试只操作带唯一前缀的临时课表，完成后仅按已记录的测试 ID 清理。记录原有课程和例外、偏好、事线快照摘要，测试结束后核对其内容不变。
