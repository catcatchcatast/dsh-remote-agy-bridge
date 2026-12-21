# dsh-remote-agy-bridge

面向 [DSH (DeepSeek Harness)](https://github.com/deepseek-ai/dsh) 的轻量级远程多模型桥接插件，通过你自建的远程模型网关统一接入 **Antigravity (Gemini / Claude)**、**GPT 订阅 (Codex)** 与 **DeepSeek** 模型。

> **隐私与安全设计**：本插件是完全通用的公开客户端，**不包含任何硬编码的服务器域名、IP、邀请码或令牌**。接入时必须由用户显式提供**服务器地址 (`gatewayUrl`)** 与**限次邀请码 (`inviteCode`)**（或已签发的专属令牌），避免公开分发插件时泄露任何私有服务器信息。

---

## 核心特性

- **零服务器信息内置**：不预置任何默认网关地址，必须由管理员私下向使用者提供「服务器地址 + 限次邀请码」。
- **内置 DSH 网页端设置页（「设置 → 远程模型」）与聊天底栏状态条**：
  - **一键接入**：直接在 DSH 设置页填写服务器地址 + 限次邀请码，自动换领本机专属令牌落盘。
  - **个人用量实时可见**：展示当前授权设备的**今日 / 本月 / 累计** Token 消耗与官方 API 折算费用（CNY & USD）及按模型明细。
  - **总库剩余额度与重置时间透明可见**：仅展示各通道（Antigravity / GPT 订阅 / DeepSeek）的剩余额度百分比、重置/限制解除倒计时与可用余额，不暴露任何底层账户邮箱、节点拓扑或重置卡信息。
  - **客户端按需筛选模型**：服务器全量提供全部已登录通道的模型，客户端可在设置页勾选只把需要的模型放进自己 DSH 的模型选择器（保存后实时生效，告别模型列表杂乱）。
- **限次邀请码自助换领**：首次连接自动向网关换取本机专属长期令牌，以 `0600` 权限保存至 `~/.dsh/remote-agy.json`，同时自动清除明文邀请码。
- **跨平台本地工具执行**：所有文件读写、终端命令与本地 MCP 仍在用户本机执行，远端仅负责模型推理；本地图片自动内联传输。
- **零外部运行时依赖**：纯 Node.js ESM 实现，可直接从 GitHub 一键安装。

---

## 第一步：安装插件

在安装了 `dsh` 的电脑（Windows / macOS / Linux）上执行：

```bash
dsh plugin --profile web add github:catcatchcatast/dsh-remote-agy-bridge
```

> 如果网络环境需要完整 HTTPS 地址，也可使用：
> ```bash
> dsh plugin --profile web add https://github.com/catcatchcatast/dsh-remote-agy-bridge.git
> ```

---

## 第二步：配置「服务器地址 + 邀请码」（三选一）

接入前，请向你的网关管理员获取两项信息：
1. **服务器地址（`gatewayUrl`）**：例如 `https://your-gateway.example.com`
2. **限次邀请码（`inviteCode`）**：例如 `AGY-XXXX-XXXX-XXXX`

### 方式一：在 DSH 网页设置页中直接操作（推荐）

启动或重启 DSH 后，打开 **设置（Settings） → 远程模型**：
1. 输入 **服务器地址** 与 **限次邀请码**（可选填设备备注名），点击 **「连接并自动换领令牌」**；
2. 接入成功后即可在同一页面实时查看：
   - **我的用量统计**（今日 / 本月 / 累计 Token 与 API 折算费用）
   - **总库剩余额度**（Antigravity / GPT 订阅窗口进度条与 DeepSeek 总库余额）
   - **本机可用模型筛选**（按需勾选放进本机 DSH 的模型，点击保存立即生效）
3. 聊天输入框底栏也会自动显示精简状态条（`已用 x.xx 元 (xxK) ｜ 总库 ...`），点击即可刷新。

### 方式二：交互式命令行接入

```bash
# 交互式输入服务器地址与邀请码
npx --prefix ~/.dsh/profiles/web dsh-remote-agy-enroll
```

或者一行命令完成（支持 `--models` 直接预设本机启用的模型白名单）：

```bash
node ~/.dsh/profiles/web/node_modules/dsh-remote-agy-bridge/enroll.mjs \
  --server "https://your-gateway.example.com" \
  --code "AGY-XXXX-XXXX-XXXX" \
  --models "deepseek/deepseek-flash,antigravity/gemini-4-argon"
```

### 方式三：手动编辑 `~/.dsh/remote-agy.json`

在用户目录 `~/.dsh/remote-agy.json`（Windows 为 `%USERPROFILE%\.dsh\remote-agy.json`）写入：

```json
{
  "gatewayUrl": "https://your-gateway.example.com",
  "inviteCode": "AGY-XXXX-XXXX-XXXX",
  "enabledModels": [
    "deepseek/deepseek-flash",
    "antigravity/*"
  ]
}
```

- `enabledModels` 说明：
  - **不写或设为 `null`**：默认全部放行（跟随服务端全量模型）；
  - **填写字符串数组**：严格按白名单放行，支持 `通道/模型ID`（如 `deepseek/deepseek-flash`）、纯模型 ID（如 `gpt-5.4`）以及整通道通配（如 `antigravity/*`）；
  - **设为空数组 `[]`**：暂时隐藏全部远程模型。

---

## 环境变量覆盖（可选）

| 环境变量 | 说明 |
| --- | --- |
| `DSH_REMOTE_AGY_URL` | 远程模型网关服务器地址（`https://...`） |
| `DSH_REMOTE_AGY_INVITE_CODE` | 首次接入用的限次邀请码 |
| `DSH_REMOTE_AGY_TOKEN` | 已签发的设备专属 Bearer 令牌（若已配置则跳过邀请码换领） |
| `DSH_REMOTE_AGY_MODELS` | 逗号分隔的模型白名单（如 `deepseek/deepseek-flash,codex/*`） |
| `DSH_REMOTE_AGY_DEVICE_NAME` | 设备备注名（默认使用系统主机名） |
| `DSH_REMOTE_AGY_CONFIG` | 自定义配置文件路径（默认 `~/.dsh/remote-agy.json`） |

---

## 服务端接口协议要求

本插件与兼容以下 HTTP 接口的远程网关配合工作：

- `POST /api/v1/enroll`：提交 `{ inviteCode, deviceName, hostname, platform }`，返回 `{ ok: true, clientId, token }`
- `GET /api/v1/status`（`Authorization: Bearer <token>`）：返回当前设备个人用量 (`me`)、脱敏总库剩余额度 (`pool`) 与服务器全量模型目录 (`catalog`)
- `GET /api/v1/llm/models`（`Authorization: Bearer <token>`）：返回当前已登录通道的模型目录及 `providerFamily`（`antigravity` / `codex` / `deepseek`）
- `POST /api/v1/llm/stream`（`Authorization: Bearer <token>`）：接收 `{ provider, model, clientSessionId, messages, ... }` 并以 NDJSON（`chunk` / `ping` / `error` / `done`）流式返回响应

---

## 升级插件

```bash
dsh plugin --profile web add github:catcatchcatast/dsh-remote-agy-bridge
```

## License

MIT
