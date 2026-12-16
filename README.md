# JoinQuant 聚宽每日自动签到

聚宽（joinquant.com）每日自动签到工具。核心能力：

- **Cookie 签到**：复用本地 `jq_cookies.json` 登录态，自动点击「签到领积分」并破解滑块拼图验证码。
- **登录凭据自动刷新**：当 cookie 过期 / 登录失效时，自动重新登录并更新 `jq_cookies.json`。支持两种方式：
  - **微信二维码扫码登录（默认，推荐）** `jq_qr_login.js`：显示微信登录二维码（保存为 `jq_qrcode.png`），用**手机微信扫一扫**并确认即可登录。**不依赖本机微信 PC 客户端，也不依赖任何缓存的浏览器 profile，换机器也能用。**
  - **本机微信快捷登录（可选）** `jq_wechat_login.js`：依赖本机已登录的微信 PC 客户端 + Chrome 缓存的微信 web 登录态，全自动点击授权，无需扫码。

## 快速开始

```bash
# 0) 安装依赖
npm i playwright-core

# 1) 准备配置：复制模板并填入你的聚宽账号密码（仅账密兜底登录用；主流程靠 cookie/扫码）
cp jq_config.example.json jq_config.json

# 2) 首次登录，生成 cookie（二选一）
node jq_qr_login.js        # 二维码扫码：按提示扫描 jq_qrcode.png，手机上点确认
# 或 JQ_LOGIN_MODE=quick 时走本机快捷登录

# 3) 每日签到（编排：先签到，失败则自动重新登录再签到）
node jq_signin_wechat.js
```

`jq_signin_wechat.js` 退出码 `0` = 签到成功或今日已签到；非 0 = 失败。结果写入 `jq_last_run.json`。

## 配置

`jq_config.json`（不入库，从 `jq_config.example.json` 复制）：

| 字段 | 说明 |
|------|------|
| `user` / `pwd` | 聚宽账号密码（账密登录兜底用，主流程靠 cookie） |
| `headless` | 签到浏览器是否无头，默认 `true` |
| `maxAttempts` | 滑块验证码最大尝试次数，默认 5 |

## 环境变量（覆盖默认值，便于跨机器使用）

| 变量 | 说明 | 默认 |
|---|---|---|
| `JQ_LOGIN_MODE` | 登录方式：`qr`（二维码扫码，默认）/ `quick`（本机快捷登录） | `qr` |
| `WAIT_MS` | 二维码扫码等待时长（毫秒） | `300000` |
| `CHROME_PATH` | Chromium/Chrome 可执行文件路径 | 见脚本内默认值 |
| `CHROME_USERDATA` | 真实 Chrome 用户数据目录（仅 quick 模式需要） | 见脚本内默认值 |
| `PYTHON_PATH` | Python 路径（仅 quick 模式的 native 点击需要） | 见脚本内默认值 |
| `PW_CORE` | playwright-core 模块绝对路径 | 见脚本内默认值 |
| `JQ_USER` / `JQ_PWD` | 覆盖账号 / 密码 | 读配置文件 |
| `JQ_HEADLESS` | `1` / `0` 覆盖是否有头 | 读配置 |
| `JQ_MAX_ATTEMPTS` | 覆盖验证码重试次数 | 读配置 |

## 文件说明

| 文件 | 用途 |
|---|---|
| `jq_signin_wechat.js` | 总编排：签到 → 失败则刷新登录凭据 → 再签到 |
| `jq_checkin.js` | 签到 + 滑块验证码破解 |
| `jq_qr_login.js` | 微信二维码扫码登录（刷新 cookie，默认） |
| `jq_wechat_login.js` | 本机微信快捷登录（可选，全自动） |
| `jq_wechat_native.py` | Windows 原生点击辅助（仅快捷登录用） |
| `jq_config.example.json` | 配置模板（复制为 `jq_config.json` 后填写） |

## 安全说明

- `jq_config.json`、`jq_cookies.json`、`jq_chrome_profile/`、所有 `*.png`/`*.log` 均已在 `.gitignore` 中排除，**不会**被提交。
- 请不要把真实账号、密码、cookie 提交到仓库。仓库内只保留 `jq_config.example.json` 模板。

## 工作流

1. 首次运行：手机微信扫码登录生成 `jq_cookies.json`（`node jq_qr_login.js`），或直接跑编排脚本自动引导。
2. 日常运行：`node jq_signin_wechat.js`（可挂定时任务）。
3. cookie 过期时编排脚本会自动调用二维码登录刷新凭据；扫码登录需人工在手机微信确认一次。

> 注意：本项目仅用于个人账号的日常签到自动化，请遵守目标网站的服务条款。
