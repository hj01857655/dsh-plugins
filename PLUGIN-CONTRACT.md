# dsh 插件开发契约（0.3.0-rc.3 运行时校准）

本文件记录本目录下 dsh 插件的**硬性契约**。每一条都来自对官方运行时包与源码的实际核验，不是推测。

**校准基线（2026-12-17）**：本机 CLI `dsh --version` = **0.3.0-rc.3**；其 `node_modules/@deepseek-ai` 下 cordis = **4.2.1**，dsh-tools / dsh-plugin-manager / dsh-llm = **0.3.0-rc.3**。本机源码参考 checkout（`E:\VSCodeSpace\Agent\DeepSeek\deepseek-harness`）已 pull 到 **dsh-v0.3.0-rc.3-189-gd87fa15ef2**（领先运行时 189 个提交，2026-12-17 拉取），与运行时 API 事实对齐，冲突处以运行时为准；下面标注 `【0.3.0】` 的条款是相对旧版（0.2.1）的变化。

配色与样式的内容不在这里 —— 见 `THEME-CONTRACT.md`。

---

## 0. 先分清三个位置

| | 位置 | 用途 |
|---|---|---|
| **CLI 运行时** | `C:\Users\12925\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh` | 官方 npm 全局安装，版本以 `dsh --version` 为准 |
| **Desktop 运行时** | `C:\Users\12925\AppData\Local\Programs\DeepSeek Harness\resources\app.asar\dsh` | Electron 自带，包名 `@deepseek-ai/dsh-desktop-runtime` |
| **源码参考（只读）** | `E:\VSCodeSpace\Agent\DeepSeek\deepseek-harness` | 阅读契约用，**不参与运行**；已 pull 到 dsh-v0.3.0-rc.3+189（领先运行时）。官方插件开发 skill 在 `packages\preset\agent-preset\skills\dsh-doc`（SKILL.md + 17 篇 references + decoration/mcp 模板） |

三个位置可能三个版本。旧文件写在 0.2.1 时代的结论（cordis 4.0.5、`^0.2.1-rc.2` peer 范围）在 0.3.0 上已失效——**不要照抄旧范围**，见 §3 和 §9.4。

**铁律：契约以运行时为准。** 核验命令：

```powershell
# CLI 运行时依赖版本
$g = "C:\Users\12925\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh\node_modules\@deepseek-ai"
(Get-Content "$g\cordis\package.json" -Raw | ConvertFrom-Json).version
(Get-Content "$g\dsh-plugin-manager\package.json" -Raw | ConvertFrom-Json).version

# 一手文档：plugin-manager 中文 README
code "$g\dsh-plugin-manager\README.zh.md"
```

---

## 1. 骨架不变量

一个 dsh 插件 = **宿主半边** + **浏览器半边**，两者通过 HTTP 路由通信。

```
<plugin>/
├── package.json            # manifest：dsh.bundle.patch + dsh.client
├── cordis.patch.yml        # 注册进 profile 的装载行
├── tsconfig.json           # 宿主半边（编译到 lib/）
├── tsconfig.client.json    # 浏览器半边（必须 noEmit）
├── locale/*.json           # 显示元数据：meta.title / meta.description / meta.detail（见 §14.1）
├── docs/DETAIL.md          # 插件详情页文档（meta.detail 指向）
├── icon.svg                # 包图标（≤256 KiB，包内相对路径；见 §14.1）
├── src/
│   ├── index.ts            # 宿主入口：apply(ctx)（导出形态见 §14.2）
│   ├── routes.ts           # 宿主路由：ctx.inject(['connection'], ...)
│   ├── cli.ts / bin.ts     # 命令行入口（不启动 dsh 也能用）
│   └── client/
│       ├── index.tsx       # 浏览器入口：注册槽位 + 词典
│       ├── locales.ts      # zh / en 词典
│       └── view.tsx        # React 组件（纯渲染）
├── scripts/bundle-client.mjs   # 浏览器半边打包成 loader 工厂
└── tests/
```

---

## 2. `cordis.patch.yml` 格式

dsh loader 要求**顶层是 YAML 数组**，不是对象：

```yaml
- insert:
    - id: <plugin-name>
      name: '<plugin-name>'
```

写成顶层对象（`insert:` 开头）会报：

```
Error: overlay .../cordis.patch.yml must be a top-level YAML array of loader patch entries
```

一个包只保留一条 insert 行；重复 id 会被 loader 拒绝启动。

---

## 3. `package.json` 必填字段

```json
{
  "main": "lib/index.js",
  "exports": {
    ".": { "types": "./lib/index.d.ts", "default": "./lib/index.js" },
    "./client": { "types": "./lib/client/index.d.ts", "default": "./lib/<plugin>.web.js" },
    "./package.json": "./package.json"
  },
  "files": ["lib", "cordis.patch.yml", "README.md", "CHANGELOG.md"],
  "dsh": {
    "bundle": { "patch": "./cordis.patch.yml" },
    "client": { "platform": "web", "inject": ["@deepseek-ai/dsh-client-ui-renderer", "..."] }
  },
  "peerDependencies": {
    "@deepseek-ai/cordis": ">=4.0.5 <5.0.0",
    "@deepseek-ai/dsh-agent": ">=0.2.1-rc.2 <0.4.0"
  }
}
```

要点：

- **`dsh.bundle.patch` 必填**——否则 dsh 把它当普通依赖，不加载 patch 层。
- **宿主共享包必须放 `peerDependencies`，绝不能放 `dependencies`**。宿主只拦截 peer 里点名的包（`app-boot` 的 resolver 用 `readPeerNames(directory).has(name)`），放 `dependencies` 会得到第二份 cordis 实例，服务互相看不见。
- **peer 里的包同时也是 devDependency**：`pnpm-workspace.yaml` 里 `autoInstallPeers: false`，peer 不会被自动装进工作区；漏了 devDependency 就是 `ERR_MODULE_NOT_FOUND`。
- 被依赖的官方包自己的运行时 import 也要能解析（如 `dsh-tools` 会 import `dsh-scope`、`dsh-sandbox`、`dsh-brand`）。测试里实例化真实 `ToolRuntime` 时，这几个必须同时进 devDependencies。宿主 patch 里已点名它们，所以**不需要**进本插件的 peerDependencies。
- **不能有 `prepare` 等生命周期脚本**——dsh 拒绝安装，除非在 `allowBuilds` 白名单里。所以 `lib/` 必须随包预构建发布。
- `exports["./client"]`：`default` 指向打包产物 `lib/<name>.web.js`，`types` 指向 tsc 产物 `lib/client/index.d.ts`。运行时 `clientExportOf()` 要求它要么是字符串，要么是含 `default` 的对象；声明了 `dsh.client` 却没有 `./client` export 会直接抛错。

### 【0.3.0】版本兼容判定：`engines.dsh` 独占

`dsh-app-boot` 的 `evaluatePluginCompatibility()` 实测规则（**覆盖旧文档写的所有 peer 细节**）：

1. manifest 自己声明 `engines.dsh` → **只用它判定，peerDependencies 全部忽略**；
2. 没有 `engines.dsh` → 逐个校验名字为 `@deepseek-ai/dsh` 或 `@deepseek-ai/dsh-*` 的 peer 是否覆盖当前运行时版本；
3. prerelease 参与范围判定：`semver.satisfies(version, range, { includePrerelease: true })`；
4. 对 peer 而言 `workspace:^` / `workspace:~` / `workspace:*` 表示「当前运行时」；其他空或非法范围（包括 `engines.dsh` 里的 `workspace:`）视为不满足；
5. 不满足 → **整包被跳过，不是警告**：

```
> dsh: skipping profile bundle "xxx": Plugin xxx@1.0.0 is incompatible with dsh 0.3.0-rc.3
```

**实测反例（重要）**：本机用运行时 semver 验证，`^0.2.1-rc.2` 对 `0.3.0-rc.3` 返回 **false**；`>=0.2.1-rc.2 <0.4.0` 返回 **true**，cordis `>=4.0.5 <5.0.0` 对 4.2.1 返回 **true**。旧文档推荐的 `^0.2.1-rc.2` 在 0.3.0 上会让插件整包失效——**新插件一律写显式下界 + 上界**，或者直接写 `engines.dsh`。

`dsh.profile.bundles`（组合包列表）由 profile 的 `package.json` 维护；`dsh plugin add` 会把包追加为 profile 依赖并把 patch 行追加进 profile 的 `cordis.patch.yml`。

---

## 4. ⚠️ 两个 inject，别搞混

| 位置 | 语义 | 值 |
|---|---|---|
| `package.json` → `dsh.client.inject` | **包名**依赖边 | `["@deepseek-ai/dsh-client-locale", ...]` |
| `src/client/index.tsx` → `export const inject` | **cordis 服务名** | `["slots", "locale"]` |

服务 → 提供包对照：

| 服务名（源码 inject） | 提供包（manifest inject） |
|---|---|
| `slots` | `@deepseek-ai/dsh-client-ui-renderer` |
| `locale` | `@deepseek-ai/dsh-client-locale` |
| `connection` | `@deepseek-ai/dsh-client-connection` |
| `settings.section` 槽位 | `@deepseek-ai/dsh-client-ui-settings` |

### 4.1 host 半边：`inject` 里写什么，等于「没有它我就不跑」

cordis 的 `inject` 是**硬依赖**：任一声明服务未提供，fiber 停在 `pending`，`apply` 根本不执行。启动时只打印：

```
dsh-context-memory: pending (waiting for service: workingDirectory)
```

`pending` 和「没装」在观感上没有区别。所以：

- **只写你真的不能没有的服务**。能降级的服务用 `ctx.get('name')` 读：未提供时返回 `undefined` 而不是抛错（cordis 4.x 实测），`?.` 加兜底即可。
- 判断某服务是否被挂：`dsh --profile <p> --dump-config | Select-String "id: working-directory"`。同一个 CLI 版本可以配着不同的 base，服务挂载不齐是宿主问题，插件不该被拖死。

#### 可降级能力：`ctx.inject` 挂子 fiber，而不是写进 `inject`

当一项能力需要**注册**东西（工具、路由、事件里的额外监听），且它缺失时只该丢掉那一项、其余照跑，正确写法是 `ctx.inject(['name'], (child) => …)`：

```ts
export function registerMemoryTools(ctx: Context, options: MemoryToolOptions): void {
  ctx.inject(['tools'], (toolCtx) => {
    toolCtx.tools.register(defineTool({ name: 'memory_recall', /* … */ }))
  })
}
```

区别是硬的：写成静态 `export const inject = ['tools']`，没有工具注册表的宿主（CLI、headless profile）上**整个插件** `pending`。`ctx.inject` 让缺失只损失那一个子 fiber。

`ctx.inject` 只在注册那一刻被调用；服务后到也没关系。反过来，别指望它同步执行完——测试里要等一次 `setImmediate` 再去调工具。

**【0.3.0】注册时机**：`apply(ctx)` 里对 `registerMemoryRoutes` / `registerMemoryTools` 用**静态 import + 直接调用**（函数内部再用 `ctx.inject` 挂子 fiber）。不要用 `import('./routes.js').then(...)` —— 动态 import 完成得太晚，可能赶不上宿主同步装配。本仓库曾踩过这个坑，已修正。

#### 工具注册的额外约束（`@deepseek-ai/dsh-tools` 0.3.0-rc.3 实测）

- `ToolRuntime` 自带 `static inject = ["systemPrompt"]`。测试里要实例化它，得先提供一个 `systemPrompt` 服务替身，否则 `ctx.tools` 永远是 `undefined`，`ctx.inject(['tools'])` 的回调也不会触发。
- `defineTool` 在**注册时**编译 schema，在**每次调用时**校验入参与返回值。测试必须走 `ctx.tools.execute({ callId, name, arguments, signal })` 真实通路；直接调 `execute` 实现会绕过注册表校验。
- `parameters` 里的每个属性用 `required: true` 标必填；`output.schema` 若声明了 `properties`，`additionalProperties` 必须显式写 `true` 或 `false`（省略会编译报错）。
- `DefineToolOptions` 在 0.3.0 新增可选字段 `deferLoading`、`timeoutMs`、`host`、`guidance`；全是可选，旧写法兼容。
- 走 `ctx.tools.execute` 的入参不合法时，错误由注册表返回 `isError`，错误串是 `invalid arguments: "x" must be one of [...]`；在实现里自己校验会得到与「合法但没结果」无法区分的失败。

---

## 5. 浏览器半边打包：必须是 loader 工厂，不是裸 ESM

dsh 把多个插件的客户端产物**拼成一个 `<script>` 串行求值**。裸 ESM 自带顶层 `import`，拼接后语法非法，求值中断：

```
... loaded without registering "@deepseek-ai/dsh-client-hmr" via __ModuleLoader__.load
```

正确格式（`scripts/bundle-client.mjs` 用 esbuild）：

```js
await build({
  entryPoints: ['src/client/index.tsx'],
  bundle: true,
  platform: 'browser',
  format: 'cjs',                 // 关键
  target: 'es2022',
  outfile: 'lib/<name>.web.js',
  sourcemap: true,
  jsx: 'automatic',              // 关键
  external: ['react', 'react/jsx-runtime'],
  banner: { js: 'window.__ModuleLoader__.load({ id: "<name>", factory: (require) => {'
    + '\nvar module = { exports: {} }; var exports = module.exports;' },
  footer: { js: 'return module.exports; } });' },
})
```

react 由 loader 的模块表提供，保持 external。验证产物首行：

```powershell
(Get-Content lib\<name>.web.js -TotalCount 1)
# window.__ModuleLoader__.load({ id: "<name>", factory: (require) => {
```

### 5.1 【0.3.0】客户端发现与新 manifest 字段

宿主按 bundle 的 patch 层组装 roster：读每个包的 `dsh.bundle.patch` → 只挑 `dsh.client.platform === 'web'` 的 → 把 `inject` 与 `immediately` 带进 roster → 按包名去重。

`dsh-client-modules` 0.3.0 的 `parseDshClient()` 校验以下字段：

| 字段 | 类型 | 说明 |
|---|---|---|
| `platform` | string | 必须是 `web`，否则静默跳过（不报错，只是页面不出现） |
| `inject` | string[] | 包名依赖边 |
| `external` | string[] | 【新】额外外部模块名 |
| `immediately` | boolean | 【新】stage-one 行，启动即加载 |

另外，loader entry 的选项 `__unstable_enable_client_isolation` 可为 `"script"` / `"style"` / `"scriptandstyle"`；**stage-one（`immediately`）行不能隔离 script**，否则抛错。同一包被两个 active loader source 解析也会抛 `resolves from multiple active Loader sources`。

浏览器请求 `/plugins/<pkg>/client.js`，host 映射到 `exports["./client"]`。所以 `exports["./client"]` 键名必须正好是 `./client`，且指向真实产物文件。

---

## 6. ⚠️ `tsconfig.client.json` 必须 `noEmit`

带 `rootDir: src/client` + `outDir: lib` 时，`tsc -p tsconfig.client.json` 会把 `src/client/index.tsx` 输出到 `lib/index.js`，覆盖宿主半边。宿主加载到客户端代码后去等客户端服务，profile 拒绝启动：

```
plugin tree failed to load: 3 entries did not activate
  <plugin>: pending (waiting for services: ...)
```

正确写法：

```json
{
  "extends": "./tsconfig.json",
  "compilerOptions": { "jsx": "react-jsx", "noEmit": true }
}
```

自检：

```powershell
(Select-String -Path lib\index.js -Pattern 'dsh-client-' -AllMatches).Matches.Count   # 必须为 0
```

---

## 7. 浏览器半边：locale 与槽位

`zh` 是词典的 key-set 源，`en` 用 `typeof zh` 约束，缺一个 key 就编译失败。namespace 必须在自己的模块里 augment：

```ts
declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap { myPlugin: keyof typeof zh }
}
```

【0.3.0】`ctx.locale.register` 有两个重载，**两个都还有效**：

```ts
ctx.locale.register(ns, { zh, en })        // 声明式：双基线词典，类型检查完整（推荐）
ctx.locale.register(ns, 'zh-CN', dict)     // 单 locale：语言包 / 未声明 namespace
```

`ctx.locale.bind(ns)` 返回稳定函数引用；`locale: NS` 写在 slot 注册项上时，渲染器会注入 `t` 座位并在语言切换时触发重渲染。所有可见文字走 `t`。

---

## 8. host 半边：路由与降级

```ts
export function apply(ctx: Context): void {
  const service = { /* … */ }
  ctx.provide('contextMemory', service)
  registerMemoryRoutes(ctx, service)   // 静态 import，函数内部 ctx.inject(['connection'])
}

export function registerRoutes(ctx: Context, service: MyService): void {
  ctx.inject(['connection'], (connectionCtx) => {
    const connection = (connectionCtx as unknown as { connection: FetchRegistrar }).connection
    connection.fetch.register({
      path: '/api/<plugin>.panel', methods: ['GET'], requestBody: 'buffered',
      fetch: async () => Response.json(await service.panel(), { headers: { 'cache-control': 'no-store' } }),
    })
  })
}
```

- **必须用 `ctx.inject(['connection'], cb)`**——直接属性访问会抛 `cannot get property "connection" without inject`。
- headless 宿主没有 connection 服务时，那个子 fiber 不触发，插件照常加载（静默降级）。
- 面板数据每次请求从磁盘重新推导，不缓存。`requestBody` 用 `'buffered'`。
- 客户端取数走 `/api/*`，用 `fetch()`。

---

## 9. Web / Desktop / 安装

Desktop 的 Host 启动方式就是 web profile，只是进程由 Electron 拉起，端口为动态分配（rc.3 起观察到 `127.0.0.1:65008`；定位：按 PID 查 `@deepseek-ai/dsh-desktop-host` 的 LISTEN 端口）。所以宿主半边与浏览器半边写法完全一致。

### 9.1 CLI 对 desktop profile 硬拦截（0.3.0 仍成立）

本机 0.3.0-rc.3 的 `lib/bin-W6I3O0EG.js` 里仍有：

```js
function rejectElectronProfile(program, profile) {
  if (profile.toLowerCase() === "desktop")
    program.error('error: profile "desktop" is managed exclusively by the Electron application')
}
```

且 `plugin` action 无条件调用它，没有环境变量/旗标能从外部打开。实测 `dsh plugin --profile desktop add <path>` 被拒。**desktop profile 只能通过应用内「插件」页管理**（或手工复刻 installBundle：profile 目录 `pnpm add` + 向 patch 追加 insert 行）。

### 9.2 安装来源与 pnpm 转发

0.2.0 起 `dsh plugin` 把参数原样转给 pnpm（在 profile 目录里执行）。支持 registry、本地 path、tarball、git。

【0.3.0 修正】plugin-manager README 明确：源码 Web / 开发 Desktop 提供 `link:<工作区包绝对目录>`，**开发目标保留普通 `link:` 依赖**；旧文档写的「rc.3 必须 file:」按 0.2.x 理解。关键是 peer 由宿主拦截保证模块身份—验证方法：从插件目录 `require.resolve('@deepseek-ai/cordis')` 落在 profile/宿主的副本上。

安装相关新能力（plugin-manager 0.3.0）：

- `inspect(spec)`：安装前读出 spec 指向什么，返回 `invalid-spec` / `already-installed` / `not-found` / `not-a-package` / `not-a-bundle` / `network` 等问题码；
- `listBundles` / `installBundle` / `updateBundle` / `listVersions`：组合包管理，`availability`、`official`、`listedByDefault`、`update` 资格、`restart-required` / `no-hmr`；
- 组合包有**平台声明**，宿主不支持时返回 `unsupported-platform`，界面仍可取消选择；
- 安装/更新失败时恢复 `package.json` 与 `pnpm-lock.yaml`；`pendingBuilds` 报 `allowBuilds` 键，Web 插件页提供「允许这些脚本并重试」；授权按精确键存在当前 profile，**以宿主用户权限执行命令**。

### 9.3 版本兼容闸门与豁免

点名包的 `add` / 带 spec 的 `install` 在 pnpm 运行前检查版本要求（规则见 §3）。不兼容直接失败，不下载、不跑构建脚本。豁免：

```powershell
dsh plugin --profile <profile> version-exemptions
dsh plugin --profile <profile> allow-version <pkg>@<version> --dsh-version <runtime> --accept-risk
dsh plugin --profile <profile> revoke-version <pkg>@<version> --dsh-version <runtime>
```

豁免存在 profile 自己的 `compatibility.json`，把**精确** `package@version` 映射到**精确** DSH 运行时版本：插件升级、DSH 升级都不继承；豁免**不授权依赖脚本**；在线 profile 授权后当次会话即重新组合（`applied`），仅启动型 profile 要重启（`restart-required`）。

### 9.4 peer 与模块身份（仍然成立）

`pnpm-workspace.yaml` 里 `nodeLinker: hoisted`、`autoInstallPeers: false`。宿主共享包写进 `dependencies` 会得到两份实例，服务互相看不见。写 `peerDependencies` 时注意 §3 的实测范围——`^0.2.1-rc.2` 在 0.3.0 上会被判不兼容。

### 9.5 常见静默失败

| 现象 | 原因 |
|---|---|
| 装成功但页面没有 | `dsh.client.platform` 拼错（如 `browser`）被静默跳过 |
| 装成功但 roster 不认 | 插件不在 bundle 的 patch 层；检查 `cordis.patch.yml` 的 insert 行 |
| profile 拒绝启动 | `tsconfig.client.json` 漏 `noEmit`，客户端代码覆盖宿主 `lib/index.js` |
| 服务互相看不见 | 共享包写进 `dependencies` 而非 `peerDependencies` |
| 客户端语法错误 | `.web.js` 是裸 ESM 而非 `__ModuleLoader__.load()` 工厂 |
| 整包被跳过 | peer 范围不覆盖当前运行时；见 §3 的实测反例 |

---

## 10. 构建与测试约定

```json
{
  "scripts": {
    "build": "tsc -p tsconfig.json && node scripts/bundle-client.mjs",
    "typecheck": "tsc -p tsconfig.json --noEmit && tsc -p tsconfig.client.json",
    "test": "tsc -p tsconfig.json && node --test",
    "prepublishOnly": "npm run build && npm test"
  }
}
```

- 测试用 Node 内置 `node --test`，**不引入 Vitest / Jest**。
- `test` 脚本不能写 `node --test tests/*.test.mjs`——Windows PowerShell 不展开 glob，Node 拿到字面量找不到文件。用无参数的 `node --test` 自动发现。
- `tests/*.test.mjs` 必须是**纯 JS，零类型注解**。
- CLI 入口 `bin.js`；`cli.js` 只导出 `run()`，不自动执行。
- 测试指向编译产物 `lib/`，所以 `test` 脚本里先 `tsc`。
- CI 矩阵双平台（ubuntu + windows）——guard 语义与 glob 行为平台相关。

---

## 11. 真机验证清单

```powershell
# 0. 版本对齐
dsh --version
$g = "C:\Users\12925\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh\node_modules\@deepseek-ai"
(Get-Content "$g\cordis\package.json" -Raw | ConvertFrom-Json).version

# 1. 装载（web profile）
dsh plugin --profile web add <本地路径>
# 版本不兼容时照抄 CLI 打印的 allow-version 命令

# 2. 配置层识别（patch 格式错误会在这里暴露）
dsh --profile web --dump-config 2>&1 | Select-String "^# == <plugin>"

# 3. 启动（host 半边被污染 / inject 写错会在这里暴露）
dsh web --no-open

# 4. 面板路由（带 token 会话，否则 401）
$token = "<启动输出的 token>"
$s = New-Object Microsoft.PowerShell.Commands.WebRequestSession
Invoke-WebRequest "http://127.0.0.1:3080/?token=$token" -WebSession $s -UseBasicParsing | Out-Null
Invoke-WebRequest "http://127.0.0.1:3080/api/<plugin>.panel" -WebSession $s -UseBasicParsing
```

浏览器侧：打开页面看 Settings / sidebar 是否出现插件页、文字是否跟随语言、Console 有无报错。Desktop 侧通过应用内「插件」页装载（见 §9.1）。

---

## 12. 命名与发布

- 包名 / 仓库名 / 目录名三者一致。
- npm 上重名或过于相似会被拒（如 `dsh-trace` 因近似 `dd-trace` 被 403）。
- GitHub 仓库打 `dsh-plugin` topic 后进 dsh-plugin-hub。
- README 顶部 badges：npm version、downloads、CI、license、node、stars、topic。
- LICENSE 文件（MIT）必备。

---

## 13. Agent / Session 生命周期钩子

### 13.1 `agent/pre-step`（waterfall）

`runtime-types.ts`（源码 checkout 0.2.2，0.3.0 运行时类型一致）的 payload：

```ts
'agent/pre-step'(
  payload: {
    agent: Agent
    messages: UserMessage[]
    turn: number
    step: number
    signal: AbortSignal
    modelSelection: Readonly<ModelSelection>   // 【0.3.0】新增
  },
  next: () => Promise<PreStepDecision>
): Promise<PreStepDecision>
```

契约要点：

- **先调 `next()`，再改 `decision.messages`**。中间件链顺序由加载顺序决定，后加载的插件在外层。
- 注入的消息要声明自己的 `kind`——0.2.0-rc.2 起没有通用 `plugin` 兜底 kind。`MessageSourceMap` 是可合并 sum type，生产者在自己模块里 augment：

```ts
declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'my-plugin': { kind: 'my-plugin' } & ContextFormed
  }
}
export const recallSource = { kind: 'my-plugin', form: 'recall' } as const
```

`form` 是另一轴（`instructions` / `catalog` / `snapshot` / `notice` / `relay` / `recall`；省略 = 不透明内容）。旧写法 `kind: 'plugin'` 在 0.2.0-rc.2 起直接 `TS2322`。

- **清理上一步的注入**：每次 pre-step 先 `agent.inbox.remove(previousId)` 移除上一步注入的消息，再插入新的。
- **空内容不要注入**。
- 文档明写 *"Model-visible content must use logged channels"*——只能用 logged 消息追加，不能偷改既有消息内容。

### 13.2 `agent/request` 已废弃

0.2.2 源码里 `agent/request` 带 `@deprecated`：保留给旧 listener，不要新增。模型/推理选择用 `agent.model.select()` 在 step 准备前完成；输出上限用 `AgentOptions.maxTokens`。其他 per-request override 没有替代 API。

### 13.3 `session/event`（parallel）

`SessionEventMap` 的词汇（payload 就是这些 event）：

```
turn/start · turn/end · step/start · step/end · user/message · developer/message
· system/message · assistant/message · assistant/attempt · tool/call · tool/result
· request/header · request/context · session/end-seed
```

消息产出事件只有 5 种：`system/message` / `developer/message` / `user/message` / `assistant/message` / `tool/result`；compaction 用 `SurfaceOp.replace` 替换 surface 节点。

**【0.3.0】payload 结构差异（容易写错）**：

- `user/message` 的 `event.data` **就是 `UserMessage` 本身**（有 `.content`），不是 `{ message: ... }`；
- `assistant/message` 的 `event.data` 是 `{ turn, step, message: AssistantMessage, ... }`；
- `turn/end` 的 `event.data` 是 `{ turn: number, reason: TurnEndReason }`。

读会话文本时必须按事件类型分别取 content，不能统一用 `data.message?.content`——那会漏掉全部用户消息。

### 13.4 系统提示词

`ctx.systemPrompt.section({ name, order, text })` 返回 disposer；完整 section 会被恢复，`system-prompt/assemble` listener 无法覆盖完整提示词。要注入内容就注册 section。

---

## 14. 显示元数据与安装流程（官方 dsh-doc skill 校准）

以下条款来自运行时内嵌的官方 skill `dsh-agent-preset/skills/dsh-doc/references/host-plugin.md` + `ui-plugin.md`（源码 checkout 同步副本已核对）。

### 14.1 安装前显示清单（Plugin Manager 不激活插件就读这些字段）

- `locale/en.json`（及用户语言包）导出 `meta.title` / `meta.description` / `meta.detail`；标题用 sentence case（只大写首词与专有名词，如 `Git worktrees`）；不留与交付物无关的模板文案。
- detail 文档只写已实现并验证的行为；`meta.detail` 畸形、文件缺失、或超过 `pluginManager.detailMaxBytes`（默认 1 MiB）时详情区显示失败 + **Retry**，不回退 README。
- 图标：包根插件可在 `package.json` 顶层声明 `icon`（相对路径，优先于 `./icon` export）；subpath 插件（如 `my-plugins/search`）不是包，导出 `./search/locale/*.json` 和 `./search/icon`。图标限 SVG/PNG/JPEG/WebP、256 KiB 内、不得越出包（绝对路径/URL/越界 symlink 拒绝）。
- `exports` 保留 `./locale/*.json` 与 `./icon`；`files` 必须含 patch、locales、docs 目录、icon 与全部运行文件——加模块/资源时同步更新 `files`。
- 安装后验证：插件行显示各自导出的图标（无则通用图）、title/description/detail 在英文与用户语言下正确、无 metadata 诊断。

### 14.2 Host 导出形态（二选一，不混用）

```js
// 形态一：函数插件
export function apply(ctx, config) {}
export const inject = ['tools']   // 可选
export const Config = { ... }     // 可选，激活时校验行 config

// 形态二：服务类默认导出
export default class MyService { ... }
```

所有资源在 `apply` 内用 `ctx.effect` / `ctx.on` 注册并返回清理；声明 `Config` 的插件在激活时校验行 `config`——写已装插件的 config 前先读 schema（`cordis_inspect` 的 `Config.listConfigs`，或包 README/源码）。

### 14.3 安装 / 启用 / 观察状态机

- `plugin_manager install_bundle` 负责安装 + bundle 选择，不手写 profile 的 package.json / cordis.patch.yml、不在 profile 目录跑 pnpm。
- 状态三态：`failed` 需诊断；`overridden` = 更高层覆盖；`restart-required` = 未生效。**以返回的 `application` 字段为准，不看日志/进程列表/页面 boot payload。**
- HMR：新 bundle 安装即激活；已装包的磁盘变更（含本地链接目录）在下次 profile recomposition 重载——对已启用行调 `set_plugin({ enabled: true })` 触发 recomposition。已装 spec 重复 `install_bundle` 返回 `already-installed` 且不重载。Client bundle 的 `client.js` 变更经 Client HMR 到达已开页面。
- UI 半边：浏览器产物注册 **lazy factory**（id = 包名），React 从浏览器模块表取，不重复安装 React；非基线运行时导入声明在 `dsh.client.external`；factory 内无副作用，资源在 `apply` 内注册并返回清理；可见文字走 Client locale；不替换 app root、不向 `document.body` 追加第二个应用、不读别的插件的 DOM/样式/组件源码估位置；优先选已分配空间的 slot（如 `conversation.composer.dock`），`shell.overlay` 仅在确需覆盖层且位置已知时用。

---

## 15. 会话投影（`ctx.sessionProjections`）

依据：`@deepseek-ai/dsh-session-projection`（运行时内嵌服务，shipped profile 已提供；AgentRegistry、system-prompt、user-approval、working-directory 都在用）。

**契约**：一个投影单元 = `ProjectionDefinition { key, stateSchema, init(header, inheritedEventCount), apply(state, event), stateVersion }`，经 `ctx.sessionProjections.register(definition)` 注册（返回 `ProjectionHandle`）。框架**自己订阅** session 事件并驱动每个 live cell 的 `apply`——插件不再自己 `ctx.on('session/event')` 扫事件。

- `apply` 必须同步纯函数；**不感兴趣的事件返回同一个 state 引用**（`Object.is` 未变 → 零下游工作）
- state 必须是 plain JSON（持久化缓存的前提）；`sessionData` 检查点化 state，**冷读 `handle.stateOf(session)` 只重放 checkpoint 之后的日志尾部**
- `stateVersion`：state 字段或折叠语义变化时升版，失效持久 checkpoint；schema 接受不等于语义等价
- **host-only 单元（无 `wire` view）没有变更推送**——`onChanged` / `onEventChanged` 只覆盖 client-visible 单元；host 侧靠 `stateOf` 读面消费（dsh-agent 的 `turnBoundaryOf` 就是这么读的）
- 注册是异步的（`await register(...)`），插件里用 `ctx.inject(['sessionProjections'], async (ic) => {...})` 挂，disposer 随 fiber

---

## 16. 相关文档

- `THEME-CONTRACT.md` —— 主题与样式（令牌分层、`ctx.theme` API、定义在 `body`、不得自创令牌名）。
- `@deepseek-ai/dsh-plugin-manager/README.zh.md` —— 安装、组合包、豁免的一手文档（运行时包内）。
- `E:\VSCodeSpace\Agent\DeepSeek\deepseek-harness\packages\preset\agent-preset\skills\dsh-doc` —— 官方插件开发 skill（已随源码 checkout 同步到 rc.3+189）：`SKILL.md`（加载索引）+ `references/`（plugin-development / host-plugin / ui-plugin / tool-design / practices / upgrading / verification / compositions 等 17 篇）+ `templates/decoration`、`templates/mcp` 两套可复制模板。与本契约互补：它管工作流，本契约管硬不变量。
- `E:\VSCodeSpace\Agent\DeepSeek\deepseek-harness` —— 源码参考（已 pull 到 dsh-v0.3.0-rc.3+189，与运行时 API 事实对齐）。
