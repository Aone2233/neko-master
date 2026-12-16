# Nikki / Mihomo 控制面板（Fork 扩展）

这是 `Aone2233/neko-master` 相对上游 `foru17/neko-master` 增加的功能：在 Neko Master 的流量分析 UI 上增加 **Mihomo 控制能力**，让它可以作为 Nikki（OpenWrt + Mihomo）的 Web 面板使用。

## 已实现功能

- **节点页（Nodes）**
  - 拉取 Mihomo `/proxies`，按策略组展示（Selector 优先）
  - 点击 Selector 选项切换节点（`PUT /proxies/{group}`）
  - 整组测速（并发请求 `/proxies/{name}/delay`，显示 ms / 超时 / 失败）
  - 切换代理模式：`rule` / `global` / `direct`（`PATCH /configs`）
- **连接页（Connections）**
  - 每 2 秒刷新 `/connections`，展示主机、网络、链路、规则、来源、上下行流量、时长
  - 关闭单条连接（`DELETE /connections/{id}`）与关闭全部（`DELETE /connections`）
- **两种接入方式**
  - **直连模式**：collector 能直接访问 Mihomo API（如面板与 Nikki 同一内网）时直接请求
  - **Agent 模式**：R68S 等内网设备运行 `neko-agent`，通过面板的长轮询通道执行控制命令，适用于面板在 BERO、路由器在 NAT 后的情况

## 新增 API

Web 端（受既有认证保护；`SHOWCASE_SITE_MODE=true` 时返回 403）：

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/gateway/control/proxies?backendId=` | 完整 `/proxies` 快照（含 `all` 选项） |
| POST | `/api/gateway/control/select` | `{backendId, group, name}` 切换 Selector |
| POST | `/api/gateway/control/delay` | `{backendId, name, timeout?}` 测试单个节点/组延迟 |
| GET | `/api/gateway/control/configs?backendId=` | 当前代理模式 |
| POST | `/api/gateway/control/mode` | `{backendId, mode: rule\|global\|direct}` |
| GET | `/api/gateway/control/connections?backendId=` | 连接列表与累计流量 |
| POST | `/api/gateway/control/connections/close` | `{backendId, ids?}`；不传 ids 关闭全部 |

Agent 通道（用后端 agent token 通过 `Authorization: Bearer` 或 `x-agent-token` 认证）：

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/api/agent/control/poll` | 长轮询（默认挂起 7 秒），返回 `{command}` 或 `{command:null}` |
| POST | `/api/agent/control/result` | 上报 `{backendId, commandId, ok, data?, error?, status?}` |

相关环境变量：
- `AGENT_CONTROL_POLL_HOLD_MS`（默认 7000）
- `AGENT_CONTROL_TIMEOUT_MS`（默认 15000）

## Agent 要求

Agent 模式下的控制需要**本 fork 的 agent**（`apps/agent` 新增 `runControlLoop`）。旧版 agent 仍可正常上报流量，但面板发起控制会超时（503/504）。构建/替换 agent 时使用本 fork 源码，或下载对应 release。

控制通道只对 `gateway-type=clash` 生效；Surge 后端不支持控制（接口返回 400）。

## 开发与构建

```sh
pnpm install --frozen-lockfile
pnpm --filter @neko-master/shared build
pnpm --filter @neko-master/collector build
pnpm --filter @neko-master/collector test
pnpm --filter @neko-master/web build
node scripts/check-api-routes.mjs

# agent
cd apps/agent && go test ./...
```

## 安全

- 控制接口受既有登录/令牌保护；`SHOWCASE_SITE_MODE=true` 时全部关闭
- 延迟测试目标 URL 仅允许 `http(s)://`
- Agent 通道只接受本 fork agent 通过后端 token 认证的长轮询，命令白名单限定在 `proxies/select/delay/configs/mode/connections/close-connections`
