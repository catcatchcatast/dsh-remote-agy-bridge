# dsh-remote-agy-bridge

面向 [DSH (DeepSeek Harness)](https://github.com/deepseek-ai/dsh) 的轻量级远程多模型桥接插件，通过你自建的远程模型网关统一接入 **Antigravity (Gemini / Claude)**、**GPT 订阅 (Codex)** 与 **DeepSeek** 模型。

> **隐私与安全设计**：本插件是完全通用的公开客户端，**不包含任何硬编码的服务器域名、IP、邀请码或令牌**。接入时必须由用户显式提供**服务器地址 (`gatewayUrl`)** 与**限次邀请码 (`inviteCode`)**（或已签发的专属令牌），避免公开分发插件时泄露任何私有服务器信息。

---

## 核心特性

- **零服务器信息内置**：不预置任何默认网关地址，必须由管理员私下向使用者提供「服务器地址 + 限次邀请码」。
- **多通道自动发现**：服务端任意节点登录哪些模型通道，DSH 模型列表中就自动挂载对应远程提供方：
  - `remote-agy`（Remote Antigravity — Gemini / Claude）
  - `remote-gpt`（Remote GPT (Codex)）
  - `remote-deepseek`（Remote DeepSeek）
- **限次邀请码自助换领**：首次连接使用「服务器地址 + 限次邀请码」自动向网关换取本机专属长期令牌，并以 `0600` 权限落盘至 `~/.dsh/remote-agy.json`，同时自动清除明文邀请码。
- **跨平台本地工具执行**：所有文件读写、终端命令与本地 MCP 仍在用户本机执行，远端仅负责模型推理；本地图片自动内联传输。
- **零外部运行时依赖**：纯 Node.js ESM 实现，可直接从 GitHub 一键安装。

---

## 第一步：安装插件

在安装了 `dsh` 的电脑（Windows / macOS / Linux）上执行：

```bash
dsh plugin --profile web add github:catcatchcatast/dsh-remote-agy-bridge
```

> 如果你的网络环境需要通过完整 HTTPS 地址安装，也可使用：
> ```bash
> dsh plugin --profile web add https://github.com/catcatchcatast/dsh-remote-agy-bridge.git
> ```

---

## 第二步：配置「服务器地址 + 邀请码」（三选一）

接入前，请向你的网关管理员获取两项信息：
1. **服务器地址（`gatewayUrl`）**：例如 `https://your-gateway.example.com`
2. **限次邀请码（`inviteCode`）**：例如 `AGY-XXXX-XXXX-XXXX`

### 方式一：交互式命令行接入（推荐，一次完成换领与连通性测试）

安装插件后，直接运行自带的接入工具：

```bash
# 交互式输入服务器地址与邀请码
npx --prefix ~/.dsh/profiles/web dsh-remote-agy-enroll
```

或者通过参数一行完成：

```bash
node ~/.dsh/profiles/web/node_modules/dsh-remote-agy-bridge/enroll.mjs \
  --server "https://your-gateway.example.com" \
  --code "AGY-XXXX-XXXX-XXXX"
```

成功后会自动将服务器地址与专属令牌写入 `~/.dsh/remote-agy.json`（权限 `0600`），并立即校验模型列表连通性。随后启动或重启 DSH 即可使用。

### 方式二：在 DSH 网页设置中直接填写

启动 DSH 后，打开 **Settings（设置） → 插件配置 → `llm-remote-agy`**：
- **gatewayUrl**：填写管理员提供的服务器地址（例如 `https://your-gateway.example.com`）
- **inviteCode**：填写管理员提供的限次邀请码（输入框自动按敏感字段脱敏保护）
- **deviceName**：可选，本机备注名（默认系统主机名）

保存后插件会自动向服务器换领专属长期令牌并持久化到 `~/.dsh/remote-agy.json`。

### 方式三：手动创建 `~/.dsh/remote-agy.json`

在用户目录 `~/.dsh/remote-agy.json`（Windows 为 `%USERPROFILE%\.dsh\remote-agy.json`）写入：

```json
{
  "gatewayUrl": "https://your-gateway.example.com",
  "inviteCode": "AGY-XXXX-XXXX-XXXX"
}
```

启动或重启 DSH 后，插件会自动将 `inviteCode` 换领为本机专属 `token` 并回写该文件。

---

## 环境变量覆盖（可选）

除配置文件与 DSH 设置外，也支持通过环境变量指定：

| 环境变量 | 说明 |
| --- | --- |
| `DSH_REMOTE_AGY_URL` | 远程模型网关服务器地址（`https://...`） |
| `DSH_REMOTE_AGY_INVITE_CODE` | 首次接入用的限次邀请码 |
| `DSH_REMOTE_AGY_TOKEN` | 已签发的设备专属 Bearer 令牌（若已配置则跳过邀请码换领） |
| `DSH_REMOTE_AGY_DEVICE_NAME` | 设备备注名（默认使用系统主机名） |
| `DSH_REMOTE_AGY_CONFIG` | 自定义配置文件路径（默认 `~/.dsh/remote-agy.json`） |

> 切换至另一台网关服务器时，只要更改了 `gatewayUrl`，插件不会将旧服务器的令牌发往新服务器，而是使用新服务器的邀请码/令牌重新完成接入。

---

## 服务端接口协议要求

本插件与兼容以下 HTTP 接口的远程网关配合工作：

- `POST /api/v1/enroll`：提交 `{ inviteCode, deviceName, hostname, platform }`，返回 `{ ok: true, clientId, token }`
- `GET /api/v1/llm/models`（`Authorization: Bearer <token>`）：返回当前已登录通道的模型目录及 `providerFamily`（`antigravity` / `codex` / `deepseek`）
- `POST /api/v1/llm/stream`（`Authorization: Bearer <token>`）：接收 `{ provider, model, clientSessionId, messages, ... }` 并以 NDJSON（`chunk` / `ping` / `error` / `done`）流式返回响应

---

## 常见问题

1. **安装后在 DSH 里没看到远程模型？**
   - 确认已填写**服务器地址**与**邀请码**，且本机网络（如内网/VPN/Tailscale）可直连该服务器地址。
   - 若本机开启了代理软件的 Fake-IP 模式，请将私有网关域名（如内网后缀）加入直连/Fake-IP 过滤列表。
   - 确认服务端至少有一个节点已登录对应模型通道（Antigravity / GPT 订阅 / DeepSeek）。
2. **提示 `INVITE_EXHAUSTED` 或 `INVALID_INVITE_CODE`？**
   - 邀请码已达到使用次数上限或已作废，请联系管理员重新生成限次邀请码。
3. **如何升级插件？**
   ```bash
   dsh plugin --profile web add github:catcatchcatast/dsh-remote-agy-bridge
   ```

## License

MIT
