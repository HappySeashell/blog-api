# Blog API

[中文](#中文) | [English](#english)

## 中文

Blog API 是 HappySeashell 博客的共享后端。目前它提供与 Artitalk 兼容的 Momentide 接口，以及奇迹暖暖衣柜的查询与管理接口。服务运行在 Vercel Node.js 24 函数中，并通过标准 PostgreSQL 协议访问数据库。Supabase 只是当前的 PostgreSQL 托管平台，不属于公开 API，也不是项目的必需依赖。

### 数据与权限边界

- `momentide_*`：说说、内联评论、限流等 Momentide 数据。
- `nikki_*`：衣柜条目、分类与管理员操作历史。
- `blog_admins`、`blog_sessions`：两个功能共用的管理员认证与可撤销会话。
- `wl_*`：由独立的 Waline 服务使用；本项目的迁移和接口永不修改这些表。
- 浏览器只访问 HTTPS API，不会获得 PostgreSQL 密码、Turnstile Secret 或服务器端密钥。

所有建表与数据迁移均由站点所有者离线执行。生产服务不提供网页初始化接口，也不开放用户注册。

### 环境变量

只填写值到本地忽略的 `.env.local` 或 Vercel Environment Variables，不要提交到 Git。

| 名称 | 用途 |
| --- | --- |
| `PG_HOST`、`PG_PORT`、`PG_DB`、`PG_USER`、`PG_PASSWORD` | 标准 PostgreSQL 连接参数 |
| `PG_SSL` | 除明确设置为 `false` 外，默认启用 TLS |
| `BLOG_IP_HASH_SECRET` | 对匿名评论来源做 HMAC 哈希；应为独立随机密钥 |
| `TURNSTILE_SECRET_KEY` | 服务端校验 Cloudflare Turnstile；仅保存在服务端 |
| `ALLOWED_ORIGINS` | 精确、逗号分隔的 CORS 来源白名单 |

旧安装可暂时使用 `MOMENTIDE_IP_HASH_SECRET`，新配置应使用 `BLOG_IP_HASH_SECRET`。`.env.example` 仅包含占位符和 Cloudflare 官方测试值。

### 本地启动与检查

```bash
node --version  # 24.18.0
pnpm --version  # 12.29.0
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm build
pnpm check:db
pnpm dev:local
```

本地 API 默认位于 `http://127.0.0.1:3000`。`check:db` 只检查连通性，不打印凭据。Nikki 迁移工具读取工作区中的受保护数据；执行 `pnpm migrate:nikki` 前必须先审阅生成的载荷与报告。

### HTTP 接口

公共接口：

- `GET /api/health`
- `GET /api/classes/shuoshuo`
- `GET /api/classes/atComment`
- `POST /api/classes/atComment`（匿名评论需 Turnstile、蜜罐、长度限制、IP 限流和幂等键）
- `GET /api/nikki/items`、`/items/random`、`/items/:id`、`/facets`

管理员接口：

- `POST /api/login`、`POST /api/logout`、`GET /api/users/me`
- `POST|PUT|DELETE /api/classes/:className[/:objectId]`
- `/api/admin/nikki/items` 下的新增、编辑、软删除、恢复与历史查询

管理员会话可通过 `Authorization: Bearer <token>` 发送；为兼容 Artitalk，Momentide 路由也接受 `X-LC-Session`。注销会立即撤销会话。说说、评论和衣柜删除均采用软删除，公共查询自动排除已隐藏记录。匿名评论每个来源 10 分钟最多 5 条、每天最多 30 条；服务端只保存带密钥的 IP 哈希，不保存原始 IP。

### Vercel 部署

1. 将仓库导入 Vercel，运行时选择 Node.js 24。
2. 在 Production 环境配置上表变量；正式 `ALLOWED_ORIGINS` 只加入实际站点来源。
3. Turnstile Site Key 可放在前端，Secret 只能由所有者直接录入 Vercel。
4. 部署后先访问 `/api/health`，再进行只读检查；任何真实评论写入应单独授权。

CI 使用 Node.js 24 和锁定的 pnpm，执行类型检查、16 项测试、构建和生产依赖审计。

## English

Blog API is the shared backend for HappySeashell's blog. It currently provides the Artitalk-compatible Momentide API and the Nikki wardrobe query/administration API. It runs as a Vercel Node.js 24 function and connects through the standard PostgreSQL protocol. Supabase is only the current PostgreSQL host; it is neither part of the public API nor a required dependency.

### Data and permission boundaries

- `momentide_*`: Momentide talks, inline comments, and rate-limit data.
- `nikki_*`: wardrobe entries, taxonomy, and administrator audit history.
- `blog_admins` and `blog_sessions`: shared administrator authentication and revocable sessions.
- `wl_*`: owned by the separate Waline service; this project's migrations and APIs never modify these tables.
- Browsers only call the HTTPS API and never receive PostgreSQL passwords, Turnstile secrets, or server-side keys.

All schema and data migrations are run offline by the site owner. Production exposes no web setup endpoint and no public registration.

### Environment variables

Put values only in an ignored local `.env.local` or in Vercel Environment Variables. Never commit them to Git.

| Name | Purpose |
| --- | --- |
| `PG_HOST`, `PG_PORT`, `PG_DB`, `PG_USER`, `PG_PASSWORD` | Standard PostgreSQL connection parameters |
| `PG_SSL` | Enables TLS by default unless explicitly set to `false` |
| `BLOG_IP_HASH_SECRET` | Independent random key used to HMAC anonymous-comment sources |
| `TURNSTILE_SECRET_KEY` | Server-side Cloudflare Turnstile verification secret |
| `ALLOWED_ORIGINS` | Exact comma-separated CORS origin allowlist |

Existing installations may temporarily use `MOMENTIDE_IP_HASH_SECRET`; new configurations should use `BLOG_IP_HASH_SECRET`. `.env.example` contains placeholders and Cloudflare's official test value only.

### Local development and checks

```bash
node --version  # 24.18.0
pnpm --version  # 12.29.0
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm build
pnpm check:db
pnpm dev:local
```

The local API defaults to `http://127.0.0.1:3000`. `check:db` verifies connectivity without printing credentials. The Nikki migration reads protected workspace data; review its generated payload and report before running `pnpm migrate:nikki`.

### HTTP API

Public endpoints:

- `GET /api/health`
- `GET /api/classes/shuoshuo`
- `GET /api/classes/atComment`
- `POST /api/classes/atComment` (anonymous comments require Turnstile, a honeypot, length checks, IP rate limits, and an idempotency key)
- `GET /api/nikki/items`, `/items/random`, `/items/:id`, and `/facets`

Administrator endpoints:

- `POST /api/login`, `POST /api/logout`, and `GET /api/users/me`
- `POST|PUT|DELETE /api/classes/:className[/:objectId]`
- create, update, soft-delete, restore, and history routes below `/api/admin/nikki/items`

Administrator sessions may use `Authorization: Bearer <token>`; Momentide routes also accept `X-LC-Session` for Artitalk compatibility. Logout revokes the session immediately. Talks, comments, and wardrobe entries use soft deletion, and public queries exclude hidden records. Anonymous sources are limited to five comments per ten minutes and thirty per day. The server stores only a keyed IP hash, never the raw IP.

### Vercel deployment

1. Import the repository into Vercel and select Node.js 24.
2. Configure the variables above for Production; the production `ALLOWED_ORIGINS` should contain only the real site origin.
3. The Turnstile Site Key may be public, but the owner must enter the Secret directly in Vercel.
4. Check `/api/health` after deployment, then perform read-only verification. Any real comment write requires separate authorization.

CI uses Node.js 24 and the locked pnpm version to run type checking, all 16 tests, the production build, and a production dependency audit.

## License

MIT © HappySeashell.
