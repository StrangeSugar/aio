# aio

基于 [TencentDB Agent Memory](https://github.com/TencentCloud/TencentDB-Agent-Memory) 改造的单体容器版本：

**去掉 Chat Memory 与 Skill，只保留 Wiki 与 CodeGraph 两类知识资产，通过 MCP 把能力交给 Agent。**

一个容器跑起知识台（MemoryCore + Knowledge Service + Panel + Web + MCP），面板里把文档和代码库喂进去，Agent 侧用 MCP 直接查。

## 与上游的差异

| | 上游 | 本仓库 |
|---|---|---|
| 资产类型 | Chat Memory / Skill / Wiki / CodeGraph | **Wiki / CodeGraph**（团队共享，无 Agent 分配） |
| 记忆分层 | L0–L3 记忆与提炼流水线 | 已移除 |
| MCP | 仅 stdio 单文件分发 | 新增 **streamable HTTP**（`/mcp-http`，客户端 URL 直连、无需下载），单文件 stdio 仍保留 |
| 部署 | 三个独立镜像（core / hub / proxy） | 新增 **AIO 单体镜像**（`Dockerfile.aio` + `run-aio.sh`）与生产 compose |

`MemoryCore` 与 `MemoryProxy` 代码未改动，仍与上游一致；改动集中在 `MemoryPanel`（移除 skill / chat-memory / Agent 页面与资产分配）、`MemoryKnowledge`（新增 `assets` 路由与 MCP HTTP 服务，移除 Agent 绑定接口）以及部署脚本（AIO 不再启动 Proxy）。

## 快速开始

前置：Docker（>= 24）；一个 OpenAI 兼容的 LLM 端点。

### 1. 构建镜像

```bash
docker build -t agentmemory/aio:latest -f Dockerfile.aio .
```

### 2. 准备环境变量

```bash
cat > .env.aio <<'EOF'
LLM_MODE=custom
LLM_PROTOCOL=openai
LLM_PROVIDER=custom
LLM_API_KEY=sk-your-key-here
LLM_BASE_URL=https://api.openai.com/v1
LLM_MODEL=gpt-4o-mini
LLM_MAX_TOKENS=32768
LLM_TIMEOUT_MS=1200000
EOF
```

`LLM_*` 供 Knowledge Service 生成 Wiki 使用（Wiki ingest、页面总结）；`LLM_PROTOCOL` 可选 `openai` / `anthropic`。

私有 Git 仓库鉴权在 `.env.aio` 中统一配置（可选）：

```bash
GIT_USERNAME=your-git-username
GIT_PASSWORD=your-git-token   # 可填 Access Token
```

配置 `GIT_USERNAME` 后，代码图谱 clone / 同步优先使用该账号；未配置时回退到已有仓库保存的旧凭据。配置后需重启容器生效。

### 3. 准备面板实例注册表

面板不保存状态，实例信息由 `/opt/panel/config/metadata-instances.json` 提供（**未打进镜像，需要挂载**）：

```json
{
  "instances": [
    {
      "id": "default",
      "name": "本地默认实例",
      "gateway_endpoint": "http://127.0.0.1:8420",
      "api_key": "local"
    }
  ]
}
```

`id` 即实例 ID（对应请求头 `x-tdai-service-id`，AIO 下为 `default`）；`api_key` 是内核网关的 Bearer，需与 MemoryCore 的 `TDAI_GATEWAY_API_KEY` 一致 —— AIO 默认没有设置它（即网关未开鉴权），填 `local` 即可，但请勿把 8420 直接暴露到公网。

### 4. 启动

```bash
./run-aio.sh -d       # 后台启动；--logs 看日志，--stop 停止
```

`run-aio.sh` 只挂载数据卷，若需要面板可用（面板的 `/opt/panel/config`），用等价的 `docker run` 自行加上挂载目录：

```bash
docker run -d --name tdai-aio \
  -p 80:80 -p 8125:8125 -p 8420:8420 -p 8424:8424 \
  -v tdai-aio-data:/data \
  -v "$PWD/aio-config:/opt/panel/config:ro" \
  --env-file .env.aio \
  --restart unless-stopped \
  agentmemory/aio:latest
```

### 入口与端口

| 入口 | 地址 | 说明 |
|---|---|---|
| 面板 UI | http://localhost/ | Web 控制台（nginx 托管） |
| 面板 API | http://localhost:8125 | `/api/v1/*`，nginx 以 `/api/` 反代 |
| Knowledge Service | http://localhost:8424/v3 | Wiki / CodeGraph，Swagger 在 `/docs` |
| MCP（远程） | http://localhost/mcp-http | Agent 直连，无需下载 |
| MCP（单文件） | http://localhost/mcp/server.mjs | 下载后 `node server.mjs` 以 stdio 启动 |
| MemoryCore | http://localhost:8420 | 内核网关（元数据 / 鉴权） |

所有数据都在卷 `tdai-aio-data`（容器内 `/data`：`knowledge/` 的 knowledge.db + wiki 文件 + code-graph、`tdai-memory/` 内核数据、`log/` 日志）。

### 面板首次使用

创建团队 → 在 Wiki / Code 页创建团队共享的知识资产 → 到「访问密钥」页拿 `user_key`（`sk-mem-…`）。该页同时给出 MCP 接入配置（方式一 / 方式二），复制到客户端即可。访问密钥用于登录 Panel 和 Core 元数据鉴权，不是大模型 API Key。

### GitLab Webhook 自动同步（代码图谱）

代码图谱支持由 GitLab 推送自动触发同步，不必开启定时扫描：

1. 部署时配置一个固定的 Webhook Secret Token：`GITLAB_WEBHOOK_TOKEN=<你的固定token>`（AIO / compose / 进程环境变量均可；未配置时所有 webhook 请求都会被 403 拒绝）；
2. 面板 → Code → 仓库详情，复制「Webhook」一行的全局地址，形如 `http://<host>/v3/webhook/gitlab`（所有仓库共用，不再带 `code_graph_id`）；
3. GitLab 项目 → **Settings → Webhooks**：URL 填第 2 步的地址，Secret token 填第 1 步的固定 Token，勾选 **Push events**，保存。**同一仓库被多个团队注册时也只需配置这一条 webhook**。

之后每次推送到某仓库的某个分支，服务端会从 payload 的 `project.git_http_url`（回退 `http_url` / `web_url`）识别仓库地址（归一化忽略主机大小写、末尾 `/` 与 `.git`），并触发所有「仓库地址匹配 + 分支严格相等」的 code_graph 同步（`pending → processing → ready`，`commit_hash` / `last_sync_at` 随之更新）。同一仓库同一分支的多个团队记录会全部同步，其它分支、未注册仓库、删分支、tag 推送都会返回 200 并被忽略；构建期间连续推送会合并成一次补同步，不会丢掉最新 commit。

> 固定 Token 由 `GITLAB_WEBHOOK_TOKEN` 统一校验（恒定时间比较），页面不展示明文，也不再提供每仓库 Token 设置。
> 旧地址 `/v3/webhook/gitlab/<code_graph_id>` 与每仓库 Token 方案已废弃；升级后请删除 GitLab 里的旧 webhook，改为上面的全局地址 + 固定 Token。
> 该端点只校验 `X-Gitlab-Token`，不校验 `x-tdai-service-id`。
> 内网 nginx 默认 `client_max_body_size 1m`，如果单次 push 的 payload 超过 1MB 会被 413（GitLab 会判失败并自动停用 webhook），可在 `/v3/` 的 location 里调大。

## 接入 Agent（MCP）

**方式一：远程 HTTP（推荐，无需下载）**

```json
{
  "mcpServers": {
    "tdai-knowledge": {
      "type": "http",
      "url": "http://<host>/mcp-http",
      "headers": {
        "x-tdai-team-id": "<team-id>"
      }
    }
  }
}
```

**方式二：单文件 stdio（兼容不支持 HTTP MCP 的客户端）**

```bash
curl -O http://<host>/mcp/server.mjs
node server.mjs      # 同样的值通过客户端配置的环境变量注入
```

可用工具共 13 个，全部只读：

- `list_assets`
- `code_search` / `code_explore` / `code_callers` / `code_callees` / `code_impact` / `code_node` / `code_status` / `code_files`
- `wiki_search` / `wiki_read` / `wiki_list` / `wiki_graph`

> `x-tdai-service-id` 可选，不填时默认使用 `default`（AIO 单实例即此实例；多实例部署需填对应实例 ID）；`x-tdai-team-id` **必须**填当前团队 ID，`list_assets` 会按团队过滤，填错会返回空列表。知识资产按团队共享，不再有 Agent 维度，也不需要 `x-tdai-user-key`——Knowledge Service 的查询接口不校验它（该 header 只被 MemoryCore 的 `/v3/meta/*` 使用）。

## 从源码开发

各模块可独立运行，完整命令与架构说明见 [CODEBUDDY.md](./CODEBUDDY.md)。

| 模块 | 开发启动 | 端口 |
|---|---|---|
| `MemoryCore` | `npm install && npm run build`，再 `node --import tsx src/gateway/server.ts` | 8420 |
| `MemoryKnowledge` | `pnpm install --ignore-workspace`，`cp .env.example .env`，`pnpm dev` | 8421 |
| `MemoryPanel` | 后端 `pnpm dev`；前端 `cd web && npm run dev` | 8123 / 5173 |
| `MemoryProxy` | `cp config.example.yaml config.yaml`，`npm run start:config` | 8096（可选；AIO 默认不启动） |

## 与上游同步

`origin` 是本仓库，`upstream` 指向上游 TencentCloud 仓库，可用 cherry-pick 按需取改动：

```bash
git fetch upstream
git cherry-pick <upstream-sha>
```

> 本仓库历史在 2026-09-16 做过一次重写（清理误提交的本地数据库与凭证），与上游共有提交的 SHA 因此发生变化、公共祖先回退到上游 `v2.0.0-beta.1`。直接 `git merge upstream/feat/server_team` 会把 2.0.0 之后的改动重新合并一遍，改造过的 Panel 等文件必然冲突，因此优先用 cherry-pick。

## 许可与致谢

MIT，见 [LICENSE](./LICENSE)。

- 基于 [TencentCloud/TencentDB-Agent-Memory](https://github.com/TencentCloud/TencentDB-Agent-Memory) 改造
- CodeGraph 能力来自 [@colbymchenry/codegraph](https://github.com/colbymchenry/codegraph)
- Wiki 的设计参考了 [Karpathy 的 LLM Wiki](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f)
