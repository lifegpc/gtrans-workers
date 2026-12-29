# GTransWorkers

基于 **Cloudflare Workers + Vite + Cloudflare D1 + Cloudflare Zero Trust** 实现的 [GTransAgent](https://github.com/gami-labs/GTransAgent) 兼容层，无需本地运行 Java 进程即可在云端提供与 GTransAgent 完全一致的 gRPC 翻译服务。

## 特性

- **100% 兼容 GTransAgent gRPC 协议**（零依赖纯 TypeScript Protobuf 编解码 + gRPC-Web 帧封装）：
  - `net.gtransagent.grpc.GTransAgentService/agentInfo`
  - `net.gtransagent.grpc.GTransAgentService/usabilityCheck`（服务端流）
  - `net.gtransagent.grpc.GTransAgentService/translate`（服务端流）
  - `grpc.health.v1.Health/Check`
- **完整 AES-128-CBC 加解密兼容**：与原版 `.skey`（16 位 ASCII）及 `IV(16) + Ciphertext` Base64 格式完全一致。
- **LLM Chat 翻译引擎**：支持所有 OpenAI 兼容 `/v1/chat/completions` 接口（OpenAI、DeepSeek、硅基流动、Gemini 兼容端、阿里百炼、火山方舟、OpenRouter、自建模型等），支持术语表、上下文 (`previousTranslationInputs`)、自定义 Prompt、`response_format` 与 `enableThinking` 开关。
- **在线配置前端 + Cloudflare D1 持久化**：可视化管理 Security Key、服务商、引擎映射、Prompt 模板，并提供在线翻译测试工具。相比 Workers KV，D1 主键点查在读取成本与免费额度上更具优势。
- **Cloudflare Zero Trust 鉴权**：管理前端与 `/admin/api/*` 均在 Worker 端强制校验 Cloudflare Access JWT（RS256 签名 + `iss` + `aud` + `exp`）。

## 项目结构

```text
├── migrations/
│   └── 0001_init.sql       # D1 初始化建表迁移脚本
├── public/                 # 在线配置前端（经 ASSETS 绑定，受 Zero Trust 保护）
│   ├── index.html
│   ├── styles.css
│   └── app.js
├── src/
│   ├── index.ts            # Worker 入口路由
│   ├── access.ts           # Cloudflare Zero Trust JWT 验签
│   ├── adminApi.ts         # 管理后台 API（配置 CRUD、密钥重生、在线测试）
│   ├── grpc.ts             # gRPC-Web 帧编解码与流式响应
│   ├── grpcHandlers.ts     # agentInfo / usabilityCheck / translate / Health 处理
│   ├── proto.ts            # 零依赖 Protobuf 编解码（对应 gtransagent.proto）
│   ├── crypto.ts           # Web Crypto AES-128-CBC 加解密
│   ├── llm.ts              # OpenAI 兼容 Chat 翻译与 JSON 容错解析
│   ├── langCodes.ts        # 语言代码映射（同步自 LangCodes.kt）
│   ├── storage.ts          # Cloudflare D1 读写与 API Key 脱敏合并
│   └── types.ts
├── test/
│   └── core.test.ts        # 单元测试（crypto / proto / grpc / json parser / storage）
├── vite.config.ts          # Vite + @cloudflare/vite-plugin
└── wrangler.jsonc          # Workers / D1 / Assets / Zero Trust 配置
```

## 快速开始（本地开发）

```bash
# 1. 安装依赖
pnpm install

# 2. 复制本地环境变量（仅本地跳过 Zero Trust）
cp .dev.vars.example .dev.vars

# 3. 启动 Vite + Workers 开发服务器
pnpm dev
```

打开终端输出的地址即可访问配置后台。

## 常用命令

```bash
pnpm typecheck   # TypeScript 类型检查
pnpm test        # 运行 Vitest 单元测试
pnpm build       # 使用 Vite 构建 Worker 与静态资源
pnpm deploy      # 构建并部署到 Cloudflare Workers
```

## 部署到 Cloudflare

### 1. 创建 Cloudflare D1 数据库并执行迁移

```bash
pnpm exec wrangler d1 create gtrans-db
```

将返回的 `database_id` 填入 [wrangler.jsonc](./wrangler.jsonc) 的 `d1_databases[0].database_id`，然后应用表结构迁移：

```bash
# 本地 D1
pnpm exec wrangler d1 migrations apply gtrans-db --local
# 远程 D1
pnpm exec wrangler d1 migrations apply gtrans-db --remote
```

> 即使首次部署忘记执行迁移，`src/storage.ts` 也会在捕获到 `no such table` 时自动创建 `app_config` 表。

### 2. 配置 Cloudflare Zero Trust (Access)

1. 前往 **Cloudflare Zero Trust Dashboard → Access → Applications**，为你的 Worker 域名（如 `gtrans.example.com`）创建一个 **Self-hosted** 应用，并允许你的邮箱登录。
2. 记录该应用的 **Application Audience (AUD) Tag** 以及你的 **Team Domain**（如 `your-team.cloudflareaccess.com`）。
3. 将这两个值填入 [wrangler.jsonc](./wrangler.jsonc) 的 `vars`：
   ```jsonc
   "vars": {
     "CF_ACCESS_TEAM_DOMAIN": "your-team.cloudflareaccess.com",
     "CF_ACCESS_AUD": "your-application-audience-tag"
   }
   ```
4. **重要**：由于 Gaminik 客户端不会携带 Zero Trust 登录态，请为以下路径单独配置一个 **Bypass** 策略（或创建路径为 `gtrans.example.com/net.gtransagent.grpc.GTransAgentService/*` 的 Self-hosted 应用并设置 Action 为 `Bypass` / Include `Everyone`）：
   - `/net.gtransagent.grpc.GTransAgentService/*`
   - `/grpc.health.v1.Health/*`（可选）

   gRPC 接口本身继续使用 GTransAgent 的 16 位 `Security Key` 进行 AES-128-CBC 加密校验。

### 3. 部署

```bash
pnpm deploy
```

部署后访问你的域名，通过 Zero Trust 登录后即可在线配置 LLM 服务商、引擎映射与 Security Key。

## 关于 gRPC 协议兼容说明

Cloudflare Workers 原生支持 gRPC 协议转换：外部原生 HTTP/2 gRPC 客户端请求进入 Cloudflare 边缘后，会被自动转换为 **gRPC-Web** 传入 Worker，Worker 返回的 gRPC-Web 帧与 `0x80` trailer 帧也会被自动转换回原生 HTTP/2 gRPC 响应及 trailers。
