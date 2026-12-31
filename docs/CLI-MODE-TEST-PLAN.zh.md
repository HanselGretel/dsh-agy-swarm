# 鲸群 CLI 模式测试方案（Test Plan）

> **状态：Proposed（规划中，尚未实现）** — 本计划是给贡献者实现 CLI 模式后的验收依据，当前仓库 **1.0.3 未包含本功能**，对应自动化用例尚不存在。
>
> 日期：2026-12-31
>
> 适用版本：`@tigaly/dsh-whale-pod` 1.0.3 之后的 CLI 模式实现（规划基线 `4a45c68`）
>
> 对应方案：[CLI 模式接入方案（RFC）](./CLI-MODE-PLAN.zh.md) · [架构设计](./ARCHITECTURE.zh.md) · [异机验收](../TESTING.md)

> **当前状态（先看）**：CLI 模式尚未实现；真实 CLI 端到端（E2E）**未执行**。早期探测（讨论板 #5/#6/#13）记录本机当时没有 `codex`/`agy` 且无认证目录；编写本文档时本机 PATH 上已出现 `codex`（`codex-cli 0.180.0`，`D:\tools\npm-global\codex.cmd`，仅只读查看 `--version` 与 `codex exec --help`），`agy` 仍不在 PATH，二者登录态与真实调用均未验证。下文标注 **blocked** 的 E2E 用例必须等真实 CLI 安装、用户登录并在真实宿主上执行后才能记为通过；不得用 fake CLI 的结果替代，也不得伪造登录。

---

## 目录

1. [测试目标与范围](#1-测试目标与范围)
2. [测试环境与前置](#2-测试环境与前置)
3. [分层测试矩阵与失败矩阵](#3-分层测试矩阵与失败矩阵)
4. [测试用例](#4-测试用例)
5. [测试数据与 fixture 建议](#5-测试数据与-fixture-建议)
6. [手工 E2E 操作剧本与证据记录](#6-手工-e2e-操作剧本与证据记录)
7. [进入 / 退出标准与阻塞条件](#7-进入--退出标准与阻塞条件)
8. [与 CI / 发布检查的关系](#8-与-ci--发布检查的关系)
9. [当前状态与未执行项](#9-当前状态与未执行项)

---

## 1. 测试目标与范围

### 1.1 目标

验证 CLI 模式实现满足 [方案文档](./CLI-MODE-PLAN.zh.md) 的 MVP 契约，且不破坏现有 DSH 路径：

1. **契约**：`executor` 路由字段、互斥校验、权限枚举与默认值、旧配置/旧板兼容。
2. **配置与设置**：保存/重新加载、Remote options 的执行器可用性、设置页“执行方式/CLI 权限”交互。
3. **派工与预检**：`swarm_assign` 与自动路径对 CLI 路由的预检、`isolated` 互斥、不支持角色的拒绝。
4. **CLI runner**：可执行文件解析（Windows/POSIX）、参数构造、工作目录、环境清洗、stdin、UTF-8、超时/取消杀进程树、大输出、错误捕获。
5. **输出解析**：最终回答中的 JSON 提取、Markdown 围栏/噪声容错、严格 schema 校验、歧义拒绝、坏输出不伪造报告。
6. **运行时与板面**：CLI worker/verifier/auditor 的 `working`/`waiting`/`paused` 状态、report/review/post 入板、deliver 唤醒、退回修改重跑、取消/失败/重启处理。
7. **安全**：不泄露凭据/环境变量、不自动提权、不自动登录、不越权写板。
8. **回归**：executor 缺省或 `dsh` 时，现有 DSH 路由、讨论板、验收、发帖、换模、私信、isolated、UI 与全部现有测试保持通过。

### 1.2 范围内（MVP）

对应方案 §3.2：`worker` / `auditor` / `verifier` 的 `executor = dsh | codex | agy`；插件级权限三档（默认 `workspace-write`，`danger-full-access` 需显式开启，`read-only` 可用）；本机 `codex` 与 `agy` CLI；one-shot；最终回答结构化 JSON → 板面；失败暂停不伪造。

### 1.3 非目标 / 不测项

- CLI 成员私信、换模、`isolated` worktree、冷恢复续跑、CLI 会话续聊（这些只测“被明确拒绝且不产生副作用”）。
- 协调者 / narrator / monitor 使用 CLI（只测拒绝）。
- 把 CLI 注册成 LLM provider；宿主官方 Codex bundle 的行为与安装。
- CLI 自身的内部质量（模型回答正确性、代码质量另由 prompt/人工验收评估；本计划测插件契约与集成行为）。
- 真实账号/真实登录流程自动化、凭据管理、计费/额度、CLI 版本升级管理。
- 性能基准与成本测量（仅测大输出、超时、并发下不崩溃/不泄漏进程）。
- POSIX 全平台的强制发布门槛（作为兼容性测试项，见 §2；MVP 发布验收以 Windows 真机为主，POSIX 结果如实记录）。

---

## 2. 测试环境与前置

### 2.1 软件环境

| 项 | 要求 | 说明 |
| --- | --- | --- |
| 插件源码 | CLI 模式实现所在分支/PR（合并后为对应版本） | 基线 `4a45c68`（1.0.3）；真实 E2E 必须记录被测 commit |
| Node / npm | 仓库 `engines.node >= 24.9.0`；建议与 `TESTING.md` 当前记录一致（本机 `v24.22.3` / npm `11.17.0`） | 以实际输出为准 |
| 宿主 DSH | **0.4.x**（调查基线 0.4.0-rc.2）用于 CLI E2E；**0.3.x** 用于降级验证 | 外部子代理扩展点 `ctx.subagents.registerProvider()` 仅 0.4.x 调查确认 |
| 浏览器 | 真实 Edge（UI 用例，沿用 `tools/browser-check.mjs` / `TESTING.md`） | 仅 fake Remote 不证明真实渲染 |
| 操作系统 | **Windows 10/11（主要）**；POSIX（Linux/macOS）作为补充兼容验证 | 进程树、`.cmd` 包装、编码在 Windows 风险最高 |
| 真实 CLI（仅 E2E） | 本机安装的 `codex` 与 `agy`，**由用户本人登录**；执行前只读记录版本与 help 摘要 | 截至编写时：`codex-cli 0.180.0` 在 PATH；`agy` 不在 PATH；均未验证登录/真实调用 |
| 自动化依赖 | 除仓库 `package.json` 已有依赖外，测试不新增需要联网的依赖；fake CLI 只需 Node 与 Windows cmd/shell | 不引入真实 CLI npm 包作为测试依赖 |

### 2.2 安全约束（所有测试适用）

- **不打印、不记录、不提交**任何 token、API key、cookie、认证文件内容或完整 `env`；测试断言环境清洗时用占位符（如 `FAKE_SECRET_SHOULD_NOT_LEAK`）。
- **不自动化真实登录**：不执行 `codex login`、不填写账号/验证码、不打开登录页、不伪造认证目录或 auth 文件；登录由用户手工完成。
- **测试用 fake CLI**：自动化一律使用 fake 可执行脚本（见 §5），不调用真实 CLI、不联网、不产生模型费用。
- 真实 E2E 只使用**一次性临时 Git 仓库/临时工作目录**（建议 `N:\pi-tmp\cli-e2e-…` 或其他系统临时目录），不指向真实项目/用户配置；测试结束清理临时产物，不清理或修改用户的 CLI 登录文件。
- 不测试危险全权限时在真实用户目录/工作区之外执行破坏性操作；危险档只在隔离临时目录做安全验证，或只验证设置与参数构造。
- 日志与报错只保留截断摘要；PR/讨论板证据里不写敏感路径、账号信息或完整 stdout。
- 默认不修改 DSH profile 的全局设置；手工 E2E 如需改设置，先记录原值并在结束后恢复（或使用隔离 profile 测试）。

### 2.3 测试前置检查（执行前记录）

```sh
node --version && npm --version
git rev-parse HEAD && git status --porcelain
npm ci --ignore-scripts        # 干净检出时（若依赖已就绪可跳过，记录实际执行）
codex --version                 # 期望 exit 0、输出真实版本；仅 E2E 需要
agy --version                   # 期望 exit 0；当前可能 not found → 记录 blocked，不得伪造
```

> 具体 `codex`/`agy` 非交互 flag 以安装后 `--help` 为准；本计划命令模板中的参数是建议，不是已验证事实。

---

## 3. 分层测试矩阵与失败矩阵

### 3.1 分层矩阵

| 层 | 被测对象 | 测试手段 | 放置位置（建议） | 是否默认必跑 |
| --- | --- | --- | --- | --- |
| L1 单元 | 配置/路由校验、权限枚举、路由规范化与互斥、plan 透传、输出提取工具函数、参数构造、环境 allowlist | `node --test` 纯函数，注入假数据 | `test/config*.test.*`、`test/board*.test.*`、`test/cli-*.test.*` | 是 |
| L2 契约（fake CLI） | CLI runner 启动/编码/退出码/超时/取消/杀树/大输出；Codex/agy 适配器对固定输出的解析；可执行文件解析 | 临时目录中的 fake `codex`/`agy` 脚本，加可注入 spawn | `test/cli-runner.test.*`、`test/cli-codex.test.*`、`test/cli-agy.test.*` | 是 |
| L2 契约（fake provider/宿主） | `ctx.subagents.registerProvider()` 外部 one-shot 句柄：start/result/dispose、run id、不传 childId | 内存 fake provider/host 或宿主契约桩（参照现有 `test/runtime*.test.js` 的假上下文风格） | `test/cli-provider.test.*` | 是 |
| L3 集成 | runtime drain 的 CLI 分支、状态机、report/review 写板、唤醒、取消/失败、重启、拒绝路径 | 内存 board/host + fake CLI 执行器（不起真实 DSH 子会话） | `test/runtime-cli.test.*`、`test/tools-cli.test.*` | 是 |
| L4 Remote / UI | `options.executors` 与保存；设置页执行方式/权限控件；隐藏字段；未安装提示；旧配置加载；成员标签与 i18n | Remote 单测 + Client 纯函数/渲染测试 + `tools/browser-check.mjs`（真实 Edge，按 `TESTING.md` 开关） | `test/remote-cli.test.*`、`test/client*.test.mjs`、`test/whale-ui*.test.mjs` | Remote/纯函数默认跑；真实 Edge 用例 opt-in（沿现有约定） |
| L5 手工 E2E | 真实 `codex` / `agy` + 真实 DSH 0.4.x + 真实登录：极小 worker → report → verifier → finish；失败/取消/重启/权限 | 人工按 §6 剧本操作并记录证据 | 不写入 CI；结果记录在 PR/验收单 | **否（人工门槛，发布前必做）** |
| L6 回归 | 现有全部测试、`npm run check`、guard-shortcuts、metadata、browser check、旧行为 | 现有命令集 | 仓库根目录命令 | 是 |

### 3.2 失败矩阵（必须全部有对应用例）

| 失败情形 | 期望处理（方案 §5.4） | 对应用例 |
| --- | --- | --- |
| CLI 未安装 / 不在 PATH | 配置可保存（仅形状校验）；派工/开班预检拒绝并给原因；运行期找不到 → paused + notice | T-CFG、T-CLI-RUN-10、T-RT-16 |
| 未登录 / 认证失败 | CLI 非零退出/stderr；成员 paused + notice；不自动登录；超时兜底不挂死 | T-E2E-09、T-RT-08 |
| 非零退出 | 不写报告；paused + fault（退出码 + 截断 stderr）；不自动重试/换执行器 | T-CLI-RUN-12、T-RT-08 |
| 超时 | 插件计时器到点 → 杀进程树；paused + notice；迟到输出丢弃 | T-CLI-RUN-07、T-RT-08 |
| 部分输出但 exit 0（agy `--print-timeout` 风险） | 终态校验失败 → 视为失败，不写报告 | T-OUT-15、T-RT-08 |
| 非法 JSON | 解析失败 → paused + notice；不写假报告 | T-OUT-05、T-RT-08 |
| 未知字段 / 缺必填 / 枚举外取值 | 严格校验拒绝 → paused + notice；不写板 | T-OUT-06/07/12 |
| 输出与板面冲突（brief/worker/report 号、越权 verdict） | 写板前拒绝；paused + notice；不伪造 | T-OUT-09/10/11、T-RT-18 |
| 权限不足 / 沙箱拒绝 | CLI 失败或如实报告；paused + notice；不自动提权 | T-E2E-06、T-RT-08 |
| 取消（stop / remove / dispose） | abort + dispose → 杀进程树；无迟到报告 | T-CLI-RUN-08、T-RT-09、T-RT-17 |
| 宿主重启 / 冷恢复 | 在途 CLI 成员置 paused + 明确 fault；不自动重启；DSH 成员恢复不受影响 | T-RT-14、T-E2E-12 |
| 宿主 0.3.x 无扩展点 | executors 标 available:false；DSH 路由照常；不崩溃 | T-REG-08、T-E2E-10 |
| 大输出 / 超长错误 | 缓冲上限、截断标记、通知截断脱敏；不 OOM、不把全文写板 | T-CLI-RUN-11、T-OUT-13 |
| 并发（多成员/多运行） | 各成员独立运行句柄；取消一个不影响其他；同一成员同时至多一个在途 | T-CLI-RUN-15、T-RT-15 |

---

## 4. 测试用例

> 约定：**方式** = `自动`（建议进入 `npm test` 默认套件）/ `自动(opt-in)`（需环境变量或真实 CLI）/ `手测`；**优先级** = P0（MVP 发布前必须有证据）/ P1（MVP 应有）/ P2（可后续）。所有用例在**实现落地后**才有对应测试代码；当前均未执行。

### 4.1 T-CFG：配置与路由契约

| ID | 场景 / 前置 | 输入 / 操作 | 预期结果 | 方式 | 优先级 |
| --- | --- | --- | --- | --- | --- |
| T-CFG-01 | 旧配置兼容：无 `executor`、无 `cliPermission` | `normalizeConfig(legacy)` | 输出与 1.0.3 规范结果一致（DSH 路由不新增 `executor`；无 `cli` 相关字段泄漏进旧规则）；无异常 | 自动 | P0 |
| T-CFG-02 | 规则 worker 配置 `executor: 'codex'`（provider/model/effort 为空） | `normalizeConfig({rules:[{…workers:[{name,brief,executor:'codex'}]}]})` | 接受；规范化后保留 `executor`；不出现 provider/model 字段；`resolveAutoAssignment` 候选带 `executor` | 自动 | P0 |
| T-CFG-03 | 规则 worker 配置 `executor: 'agy'` | 同上 | 接受并保留 `executor: 'agy'` | 自动 | P0 |
| T-CFG-04 | 显式 `executor: 'dsh'` | 规则 worker / 角色路由带 `executor:'dsh'` | 按 DSH 路由处理；规范化时视同缺省（不写入 `executor`，见方案 §4.2）；provider/model 成对规则仍生效 | 自动 | P0 |
| T-CFG-05 | 未知 executor | `executor: 'claude'` / `'CODEX'` / 非字符串 | 拒绝；错误指明字段与允许取值；不生成配置 | 自动 | P0 |
| T-CFG-06 | CLI 与 provider/model 混用 | `{executor:'codex', provider:'p', model:'m'}`；只带 provider；只带 model | 全部拒绝；错误点明不能混用；不生成配置/成员 | 自动 | P0 |
| T-CFG-07 | CLI 与 reasoningEffort 混用 | `{executor:'agy', reasoningEffort:'high'}` | 拒绝；错误点明不能混用 | 自动 | P0 |
| T-CFG-08 | DSH 旧成对规则回归 | provider 无 model、model 无 provider、effort 无显式路由 | 与 1.0.3 相同的拒绝/接受结果 | 自动 | P0 |
| T-CFG-09 | `narratorRoute` 不接受 CLI | `narratorRoute: {executor:'codex'}`；`{executor:'agy'}` | 拒绝并指明 narrator 仅支持 dsh；配置不生效 | 自动 | P0 |
| T-CFG-10 | `verifierRoute` / `auditorRoute` 接受 CLI | `{executor:'codex'}` / `{executor:'agy'}` | 接受并规范化；`plan()` 为自动 verifier / auditor 写入带 `executor` 的 route，`routeOrigin: 'explicit'`；自动 verifier 仅在未显式给 `verifier_route` 时使用 `verifierRoute` | 自动 | P0 |
| T-CFG-11 | `blockedModels` 不作用于 CLI 路由 | `blockedModels` 含任意 `provider/model`；CLI route | CLI route 不被 blacklist 拒绝；DSH route 仍按旧规则被拒绝 | 自动 | P0 |
| T-CFG-12 | 长度与枚举边界 | executor 超长、大小写变体、空串、null；权限枚举非法值 | 缺省、`null`、空串视同 `dsh`（与现有空路由字段惯例一致，按 P1 冻结）；其余非法值拒绝；权限非法值拒绝 | 自动 | P1 |
| T-CFG-13 | 权限默认值与显式危险档 | `normalizeConfig({})`；`cliPermission:'read-only'`；`'workspace-write'`；`'danger-full-access'` | 缺省语义为 `workspace-write`（规范化对象是否显式写出由 P1 决定并锁定测试）；三档均接受；未显式给值时默认绝不是 danger | 自动 | P0 |
| T-CFG-14 | 规则候选透传 `executor`（配置 → 提案 → `swarm_assign`） | 配置命中规则后查看 `proposalText`/候选；协调者按候选派工 | 候选名单包含 executor 信息；按候选调用 `swarm_assign` 后成员 route 带同样 executor | 自动 | P1 |
| T-CFG-15 | 未知/多余字段拒绝 | route 含 `foo`；CLI route 含任意意外字段 | 按 `swarm_assign` 现有参数白名单/严格校验拒绝；不创建成员 | 自动 | P1 |

### 4.2 T-CLI-RUN：共享 runner 与适配器（fake CLI / 注入 spawn）

| ID | 场景 / 前置 | 输入 / 操作 | 预期结果 | 方式 | 优先级 |
| --- | --- | --- | --- | --- | --- |
| T-CLI-RUN-01 | Codex 参数构造（三档权限） | `buildInvocation({executor:'codex', permission:'read-only'/'workspace-write'/'danger-full-access', cwd, prompt, timeoutMs})` | 参数包含 `exec`、`--skip-git-repo-check`、`-C <cwd>`、对应 `-s` 值；prompt 经 stdin 而非 argv；不包含模型/额外权限覆盖；临时文件路径不泄露到日志 | 自动 | P0 |
| T-CLI-RUN-02 | agy 参数构造（按安装后 help 校准） | 同构 `buildInvocation({executor:'agy', permission:…})` | 使用非交互打印模式与 JSON 输出（具体 flag 以校准后的常量/表为准）；默认 `workspace-write` 与 `read-only` **不得**带 `--dangerously-skip-permissions`；仅 danger 档带对应全权限参数；模型参数默认不传 | 自动 | P0 |
| T-CLI-RUN-03 | 环境清洗 | 父环境含 `OPENAI_API_KEY=FAKE_SECRET_…`、`GEMINI_API_KEY=…`、`DEEPSEEK_API_KEY=…`、`DSH_*` 变量；spawn fake CLI 打印可用 env 名 | 子进程 env 不含上述密钥/DSH 变量；保留 allowlist（PATH/HOME/SystemRoot/TEMP 等）；不因剥离导致 Node/包装器不可用；断言输出中无真实密钥 | 自动 | P0 |
| T-CLI-RUN-04 | 工作目录生效 | 以目标 `cwd` 启动 fake CLI 输出 `process.cwd()` | 子进程 cwd 等于解析后的成员/会话工作目录；相对路径解析正确；不存在的 cwd 给出明确错误 | 自动 | P0 |
| T-CLI-RUN-05 | UTF-8 解码与分块 | fake CLI 以 Buffer 分片写出中文/emoji（含跨字节边界）；CRLF 行尾 | 解码结果完整无乱码（不出现 GBK/替换符）；CRLF 规范化符合解析器约定 | 自动 | P0 |
| T-CLI-RUN-06 | stdin 长 prompt | 生成 64KB–256KB 的 prompt（含中文） | 完整经 stdin 传入（fake 回显长度/hash 一致）；不因命令行长度失败（Windows 尤其） | 自动 | P0 |
| T-CLI-RUN-07 | 超时杀进程树 | fake CLI 启动子进程（孙进程）并 sleep，超时设为短值（如 300–500ms） | 超时后 runner 返回 `timedOut: true`；fake 主进程与孙进程都在宽限期内被终止（用 pid 存活探测/标记文件验证）；无孤儿进程；不抛未捕获异常 | 自动 | P0（Windows 为主）；POSIX 附加 |
| T-CLI-RUN-08 | 取消（dispose/AbortSignal） | 运行中触发 abort / 调用 `dispose()` | 杀进程树；返回 `aborted: true`；不产生结果写入；重复 dispose 幂等；取消与自然结束竞争时以“最终是否已 settle”为界（不双写） | 自动 | P0 |
| T-CLI-RUN-09 | Windows `.cmd` wrapper 解析与启动 | 临时 PATH 目录放 fake `codex.cmd`、`agy.cmd`；不设 shell 拼接；另放同名 `.exe` 的 case 验证优先顺序 | 能解析并成功启动 `.cmd`；参数（含含空格路径/prompt 经 stdin）不被错误拆分；同名 `.exe` 存在时按约定优先；`.ps1` 行为按 P1/P2 冻结契约断言（支持或明确 unavailable） | 自动 | P0 |
| T-CLI-RUN-10 | 可用性探测与缓存 | fake 可执行存在 / 不存在 / 路径指向目录 / 无执行权限；显式 bin 覆盖环境变量 | `available: true/false` 正确；false 带明确 `reason`；显式覆盖优先；探测不运行真实 prompt、不等待登录；缓存按契约失效 | 自动 | P0 |
| T-CLI-RUN-11 | 大输出 | fake CLI 输出超过缓冲上限（如 32MB 或测试调小的上限） | 不超过配置上限；返回 `truncated: true`；不崩溃/OOM；诊断摘要截断 | 自动 | P1 |
| T-CLI-RUN-12 | 非零退出 + stderr | fake 退出码 3，stderr 写多行错误 | 结果含 exitCode=3 与 stderr；上层转为失败；错误文本截断后可用；不把 stdout 残片当结果 | 自动 | P0 |
| T-CLI-RUN-13 | 启动失败（ENOENT/EACCES） | bin 路径不存在 / 不可执行 | 返回结构化错误（不崩溃 host）；上层 paused/notice；错误可读 | 自动 | P0 |
| T-CLI-RUN-14 | 并发运行隔离 | 同时启动两个成员（codex 与 agy fake，或两个 codex） | 各自独立 stdout/stderr/退出码/超时；取消 A 不影响 B；runId 不串 | 自动 | P1 |
| T-CLI-RUN-15 | Codex 事件流与最终消息 | fake 输出 `--json` JSONL（含噪事件/工具事件）并写 `--output-last-message` 文件；再测最终文件缺失但事件流存在 | 只从最终消息取结果；最终文件缺失/为空 → 失败（不拼接事件流冒充）；临时文件用完清理 | 自动 | P0 |
| T-CLI-RUN-16 | agy JSON 信封终态 | fake 输出 `status: SUCCESS` + `response`；输出 `status` 非 SUCCESS；输出截断 JSON；exit 0 但缺终态 | 仅 `SUCCESS` 且最终内容完整的信封被接受；其他全部失败；不因 exit 0 误判成功 | 自动 | P0 |
| T-CLI-RUN-17 | 超时兜底不依赖 CLI 自身超时 | fake 模拟 CLI 自身 `--print-timeout` 到点但 exit 0、输出带“timeout/incomplete”标记 | runner 的终态校验判定失败；成员 paused；不生成报告 | 自动 | P0 |

### 4.3 T-OUT：输出提取与校验

| ID | 场景 / 前置 | 输入 / 操作 | 预期结果 | 方式 | 优先级 |
| --- | --- | --- | --- | --- | --- |
| T-OUT-01 | 合法 worker report | 纯 JSON：`{type:'report', brief:<n>, evidence:'…', changes:'…', checks:[…], notRun:'…'}` | 解析成功；字段与 board 现有 report 校验一致；写入板后成员为 report 帖、verdict=pending | 自动 | P0 |
| T-OUT-02 | Markdown 围栏 + 前后说明 | `Here is my result:\n```json\n{…}\n```\nThanks` | 提取成功（取围栏内对象）；说明文字不入报告 | 自动 | P0 |
| T-OUT-03 | 无围栏噪声 + CRLF/BOM/空白 | 前后普通文字 + 一个 JSON 对象；`\r\n` 行尾；首 BOM | 提取成功；规范化正确 | 自动 | P1 |
| T-OUT-04 | 多个候选 JSON（内容不同） | 回答里有两个可解析且通过 schema 的不同对象 | 判定歧义 → 拒绝；paused + notice；不写报告（不猜最后一个） | 自动 | P0 |
| T-OUT-05 | 非法 JSON | 截断的 JSON、单引号 JSON、纯文本 | 解析失败；paused + notice 含截断错误摘要；不写假报告 | 自动 | P0 |
| T-OUT-06 | 缺必填字段 | worker 缺 `evidence`/`brief`/`type`；verifier 缺 `verification`/`residualRisk` | 拒绝；错误指出字段名；不写板 | 自动 | P0 |
| T-OUT-07 | 未知顶层字段 | report 带 `verdict:'pass'`、`foo` 等未知字段 | 严格模式拒绝（方案 §5.5 策略）；不写板；错误指出未知字段 | 自动 | P0 |
| T-OUT-08 | 类型错误 | `brief` 为字符串、`checks` 非数组、`verification` 元素缺 `outcome` | 拒绝；不写板 | 自动 | P0 |
| T-OUT-09 | worker 引用错误 brief | report.brief 与 prompt 给出的简报帖号不一致（如旧号/未来号） | 拒绝；paused + notice；不写报告 | 自动 | P0 |
| T-OUT-10 | verifier 越权/伪造 pass | verifier 输出 `pass` 但 `verification` 为空或没有 `confirmed`；或输出 `type:'report'` | 拒绝；不写 pass/report；成员 paused；绝不伪造通过 | 自动 | P0 |
| T-OUT-11 | verifier 指向错误对象 | `worker` 非本组、`report` 非当前 pending 报告号 | 拒绝；不写 review；paused + notice | 自动 | P0 |
| T-OUT-12 | 枚举外取值 | `checks[].result:'ok'`；`verification[].method:'run'`；`outcome:'yes'`；`verdict:'ok'` | 拒绝；错误指出合法枚举；不写板 | 自动 | P0 |
| T-OUT-13 | 错误信息截断入 notice（不泄密/不刷屏） | fake 在 stdout/stderr 输出 1MB 文本并含敏感标记 | notice 只包含 ≤ 约定上限的截断摘要；板面长度受控；敏感标记按脱敏策略不落板；原日志不写入 board | 自动 | P1 |
| T-OUT-14 | `post` 输出映射 | worker 输出 `{type:'post', text:'进展…', to:['coordinator']}`；`to` 含不存在成员/系统身份 | 合法时以该成员身份发公开帖并唤醒目标；非法 `to`/冒充作者被拒绝；不能产生私信/系统帖 | 自动 | P1 |
| T-OUT-15 | agy 部分输出 exit 0 | 已由 T-CLI-RUN-16/17 覆盖的信封不完整/非 SUCCESS 情况 | 失败，不写报告 | 自动 | P0 |
| T-OUT-16 | 字符串内含括号/转义的 JSON | `evidence` 中含 `{}`、`\"`、反斜杠、换行转义 | 平衡扫描/解析正确；不误切 | 自动 | P1 |
| T-OUT-17 | 超长/超量证据字段 | `evidence` 超长、`checks` 超过上限、`verification` 超量 | 与现有 `swarm_report`/`swarm_review` 上限一致的拒绝；不写板；错误指出限制 | 自动 | P1 |
| T-OUT-18 | 空回答 / 仅空白 / 仅围栏无内容 | 分别输入 | 失败；paused + notice；不写板 | 自动 | P0 |
| T-OUT-19 | 板面门禁复验（双层保险） | 输出通过 schema 但当前 board 已变化（简报被修订/报告被移除/成员被移除） | 写板被 `board.js` 门禁拒绝；不写过期报告/验收；成员按失败处理；不留半截状态 | 自动 | P0 |

### 4.4 T-RT：runtime / tools 集成

| ID | 场景 / 前置 | 输入 / 操作 | 预期结果 | 方式 | 优先级 |
| --- | --- | --- | --- | --- | --- |
| T-RT-01 | `swarm_assign` 创建 CLI worker | `workers:[{name,brief,route:{executor:'codex'}}]`；fake 执行器可用 | 成员创建为 `waiting`、route 保留 executor；不调用 `spawn`/不传 `childId`；板面/投影含 executor | 自动 | P0 |
| T-RT-02 | `verifier_route` 指定 CLI | `verifier_route:{executor:'agy'}`（fake 可用） | 分配独立 verifier 且 route 带 executor；首次报告前不启动；启动时走 CLI provider | 自动 | P0 |
| T-RT-03 | drain 组装 prompt 并启动 | worker 有 pending brief；fake provider 记录请求 | 请求包含 objective、完整 brief（owns/acceptance）、成员名/角色、cwd、权限档、输出 schema 说明；provider 为内部命名空间 id；**不含** `childId`/`agentOptions`/`agentPreset`/`maxDepth`；成员 `working`；cursor 在请求被接受后推进到最后 pending 帖号 | 自动 | P0 |
| T-RT-04 | CLI worker 报告写板 | fake 返回合法 report JSON（brief 正确） | 板面新增 report 帖，作者为该成员，含 evidence/changes/checks/notRun；成员 verdict=pending、回到 `waiting`；协调者收到投递；若有未启动 verifier，按现有流程在报告后触发 | 自动 | P0 |
| T-RT-05 | CLI verifier 通过 | worker 报告后，fake agy verifier 返回合法 pass review（含 confirmed） | 板面新增 review 帖，verdict=pass；协调者收到投递；`swarm_finish` 门禁满足（所有 worker 有当前 pass） | 自动 | P0 |
| T-RT-06 | CLI verifier 退回 → 新一次 one-shot | review `changes` 后 worker 有新 pending | worker 被唤醒并**启动新的** CLI 运行；prompt 含上一份报告与 review 发现；旧报告不再是当前有效交付；新 report 落板后重新送验 | 自动 | P0 |
| T-RT-07 | CLI auditor | `role:'auditor'` + `route:{executor:'codex'}`；返回合法 report | 不配 verifier；报告落板后协调者可 `finish`（沿用现有 auditor 规则） | 自动 | P0 |
| T-RT-08 | CLI 运行失败（各失败类型参数化） | fake 分别返回非零退出、超时、坏 JSON、不完整 exit 0、认证错误样式 stderr | 成员 `paused` + fault/notice；无 report/review 生成；协调者可看到原因；不自动重试/提权/换执行器；其他成员不受影响 | 自动 | P0 |
| T-RT-09 | 运行中停止/移除 | `/swarm stop`、`swarm_manage remove` 或等效 runtime 操作，fake 慢速运行 | 触发 abort + dispose；fake 进程树被杀；无迟到写板（即使 fake 之后打印合法 JSON）；成员/板状态按既有 stop/remove 语义 | 自动 | P0 |
| T-RT-10 | 私信 CLI 成员被拒 | `/swarm tell @cliworker …`；Remote `tell` 私信；内存 runtime `promptMember` | 明确错误（CLI 不支持私信）；不启动新运行、不写板；参数校验在启动任何进程前完成 | 自动 | P0 |
| T-RT-11 | CLI 成员换模被拒 | `swarm_manage {action:'model', member:cliMember, route:{provider,model}}`；或把目标 route 设为 CLI | 明确错误；成员 route 不变；对 DSH 成员换模仍按旧行为成功 | 自动 | P0 |
| T-RT-12 | CLI + isolated 被拒 | `swarm_assign` 中 worker `isolated:true` 且 route.executor=codex/agy | 预检拒绝；不创建任何成员、不落板；错误说明不支持；`isolated` + DSH 行为不变 | 自动 | P0 |
| T-RT-13 | 角色限制 | 尝试给 narrator/coordinator/monitor 配 CLI（配置保存/开班/调用路径） | narrator 配置保存即拒绝；协调者/监控者不存在 CLI 入口；无绕过路径 | 自动 | P0 |
| T-RT-14 | 重启/冷恢复处理 | 构造投影：CLI 成员 state=working（带 runId）；模拟 runtime 重建/冷加载；再调 `recoverMember` | 重载后 CLI 在途成员为 `paused` + 明确 fault/notice；不自动启动新 CLI 运行；`recoverMember` 对 CLI 成员拒绝并给指引；DSH 成员冷恢复原样通过 | 自动 | P0 |
| T-RT-15 | 运行期间新消息排队 | CLI 成员运行中，新增点名该成员的公开帖；fake 第一次运行慢 | 第一轮完成前不启动第二次运行；新帖保留 pending；settle 后启动新一次 one-shot，prompt 含新帖；同一成员任意时刻至多一个在途 | 自动 | P0 |
| T-RT-16 | 预检不可用 | fake/注册表标记 codex 不可用（或宿主无 registerProvider）；`swarm_assign` 请求 codex worker | 整批拒绝，不创建半支队伍、不留活动 board 副作用；错误说明原因；DSH worker 同批/其他入口不受影响 | 自动 | P0 |
| T-RT-17 | 运行时销毁 | runtime `dispose()`，存在多个在途 CLI 运行 | 所有 CLI 运行被 abort/dispose，无迟到写板；等待的 DSH 运行按现有逻辑处理 | 自动 | P1 |
| T-RT-18 | 输出与板面冲突（集成层） | fake 返回 schema 合法但 brief/report/worker 号过期或越权 | 写板被拒；成员 paused + notice；无伪造帖；状态不半提交 | 自动 | P0 |
| T-RT-19 | prompt 有界化 | 构造很长的 board 历史（大量长帖）+ 长 brief | prompt 长度受上限控制；摘要截断并在 prompt 标注；不丢 brief 必需内容/输出契约；CLI 参数不超 argv 限制（走 stdin） | 自动 | P1 |
| T-RT-20 | 缺省路径不变（集成接缝） | executor 缺省和 `dsh` 的 worker/verifier/narrator/auditor 全流程 | 仍走 `ctx.subagents.startActivation({provider:'spawn', childId:member.id, …})`、sendMessage、selectModel、interrupt 与事件路径；行为与 1.0.3 相同 | 自动 | P0 |

### 4.5 T-UI / T-OPT：Remote options 与设置页

| ID | 场景 / 前置 | 输入 / 操作 | 预期结果 | 方式 | 优先级 |
| --- | --- | --- | --- | --- | --- |
| T-UI-OPT-01 | `options.executors` 形状 | 调 Remote `options`（fake 执行器状态） | 返回 `executors`（含 dsh/codex/agy 的 `available`、`version?`、`reason?`，具体形状按 P3 冻结）；现有 options 字段（任务/角色/模板/providers/providerError）不变 | 自动 | P0 |
| T-UI-OPT-02 | 未安装/不可用提示 | fake codex=available、agy=unavailable(reason) | UI 中 agy 选项禁用或明确提示不可用及原因；dsh 始终可用；已保存的 CLI 配置在不可用时给出警告而非静默改写 | 自动 | P0 |
| T-UI-OPT-03 | 设置页执行方式选择 | 角色默认路由（verifier/auditor）、团队规则/成员路由：选择 codex/agy | 选择 CLI 后 provider/model/reasoningEffort 字段隐藏或禁用并从保存载荷中省略；保存后 `config` 读回只有 executor；切换回 DSH 时旧逻辑恢复 | 自动 + Edge | P0 |
| T-UI-OPT-04 | 权限选项与危险二次确认 | 设置页权限选择：默认 workspace-write；切到 danger-full-access | 默认显示/保存为 workspace-write；read-only/workspace-write/danger 可选；danger 必须出现显式警告/确认步骤，未确认不保存；保存后重新加载保持一致 | 自动 + Edge | P0 |
| T-UI-OPT-05 | 旧配置加载与保存 | 加载 1.0.3 旧配置并原样保存 | 不新增 executor/不改写 DSH 路由/provider/model；仅正常保存；无异常提示 | 自动 | P0 |
| T-UI-OPT-06 | narrator/协调者无 CLI 选项 | 设置页 narratorRoute 区 | 不提供 CLI 执行方式；直接提交 CLI narrator route 时被校验拒绝并显示本地化错误 | 自动 + Edge | P1 |
| T-UI-OPT-07 | 成员显示 | CLI worker/verifier/auditor 的成员卡/列表/看板（fake 投影） | 显示 `CLI: codex/agy`（或约定文案），不误显示模型路由；旧成员无 executor 字段正常渲染 | 自动 | P1 |
| T-UI-OPT-08 | 中英文案与 i18n | 切换 zh/en，查看新增标签/错误/提示 | 全部有对应文案，不泄露未翻译 key；危险权限文案醒目 | 自动 | P1 |
| T-UI-OPT-09 | options 部分失败降级 | `listProviders` 抛错（沿用现有 providerError 降级） | 仍返回 executors 字段与本地目录；不因 LLM catalog 失败导致 CLI 选项消失；反之 executor 探测失败不影响 providers | 自动 | P1 |
| T-UI-OPT-10 | 真实 Edge 预览回归 | `tools/browser-check.mjs`/`SWARM_PREVIEW_BROWSER_TEST=1`（按 TESTING.md） | 设置页新增控件在当前布局/主题/窄屏下无溢出/遮挡；截图人工核对；现有布局断言不回归 | 自动(opt-in) | P1 |

### 4.6 T-REG：回归与工程门禁

| ID | 场景 / 前置 | 输入 / 操作 | 预期结果 | 方式 | 优先级 |
| --- | --- | --- | --- | --- | --- |
| T-REG-01 | 全量单元/集成测试 | `npm test` | 全绿；现有（基线 1.0.3）用例数不减少、既有断言未被削弱/删除；新增用例计入本次实际输出；默认跳过仅限沿现有 opt-in 约定的真实 Edge/真实 CLI 用例 | 自动 | P0 |
| T-REG-02 | 语法/元数据/同步检查 | `npm run check` | exit 0（`node --check` + `check-metadata` + `sync-wire` + `sync-avatar` 全部通过） | 自动 | P0 |
| T-REG-03 | 防捷径检查 | `node tools/guard-shortcuts.mjs --require-diff` | exit 0（PR 有 diff 时）；不触发断言削弱/跳过测试等守卫 | 自动 | P0 |
| T-REG-04 | 元数据检查 | `node tools/check-metadata.mjs` | exit 0 | 自动 | P0 |
| T-REG-05 | UI/浏览器检查 | `node tools/browser-check.mjs`（或 `TESTING.md` 指定命令/环境变量） | 真实 Edge 场景通过；按环境记录开关与结果 | 自动(opt-in) | P0（UI 改动时） |
| T-REG-06 | DSH 全流程回归 | 现有 runtime/tools/board/acceptance 测试：assign（provider/model）、verifier、auditor、narrator、`tell`、`model`、`isolated`、恢复投递、finish | 全部通过；无行为变化 | 自动 | P0 |
| T-REG-07 | 旧板回放与 fork | 无 executor 字段的历史 board 记录、普通 fork | 投影回放与 1.0.3 一致；旧成员按 dsh 处理；新可选字段不丢失/不破坏旧记录 | 自动 | P0 |
| T-REG-08 | 宿主 0.3.x 降级 | 模拟无 `ctx.subagents.registerProvider` 的宿主 ctx | 插件 `apply()` 不抛错；DSH 路由/工具正常；`options.executors` 标 codex/agy 不可用并给原因；CLI 派工被预检拒绝 | 自动 | P0 |
| T-REG-09 | 文档/包元数据一致性 | 更新 README/文档/CHANGELOG 后跑 `npm run check`；如涉及 `package.json files[]`，`npm pack --dry-run --ignore-scripts --json` | 元数据检查通过；如声明文档随包发布则打包内容符合预期；不夹带凭据/临时文件 | 自动 | P1 |
| T-REG-10 | 源码范围 | `git show --stat <sha>`（或 `git diff --stat`） | PR 只包含声明的文件范围；无 `docs/google/` 参考材料、无临时/日志文件、无真实凭据 | 手测/审阅 | P0 |

### 4.7 T-E2E：真实 CLI 手工端到端（当前 blocked）

> 以下全部需要真实安装并**已由用户登录**的 `codex` 与 `agy`、真实 DSH 0.4.x 宿主与（CLI 模式实现的）本地插件构建。**当前状态：blocked**（实现未存在；编写本文档时 `agy` 未安装、登录态未验证、E2E 未执行）。执行时按 §6 记录版本、OS、commit、板号与结果，禁止记录凭据。

| ID | 场景 / 前置 | 输入 / 操作 | 预期结果 | 方式 | 优先级 | 当前状态 |
| --- | --- | --- | --- | --- | --- | --- |
| T-E2E-01 | 真实环境预检 | 只读运行 `codex --version`、`codex exec --help`、`codex login status`（如存在）、`agy --version`、`agy --help`；记录版本与路径 | 两个 CLI 可执行、help 可用；已登录（或明确记录未登录为阻塞）；参数与本计划/方案校正项一致并回写文档 | 手测 | P0 | **blocked**（时点：codex-cli 0.180.0 在 PATH；agy 未找到；登录未验证） |
| T-E2E-02 | Codex 最小 worker 闭环 | 隔离配置/临时 Git 仓库；设置执行方式/权限（默认 workspace-write）；`/swarm` 或 `swarm_assign` 一个 `executor:'codex'` worker，brief 为极小任务（如在临时仓库创建/修改一个文件并运行一条命令）；配 verifier（DSH 或 CLI） | CLI 真实修改工作区文件；讨论板出现该成员 report（含 changes/checks/notRun，提交按协议）；verifier review `pass`；协调者 `swarm_finish`；版本/板号记录完整 | 手测 | P0 | **blocked** |
| T-E2E-03 | agy 最小 worker 闭环 | 同 T-E2E-02，executor=`agy` | 同 T-E2E-02 | 手测 | P0 | **blocked** |
| T-E2E-04 | Codex 作为 verifier | 已有 DSH worker 的 report；`verifier_route:{executor:'codex'}` | CLI verifier 实际核查（inspect/rerun）并输出合法 review JSON；板面记录；`pass` 至少含 confirmed；`changes` 能退回并触发 worker 修复 | 手测 | P1 | **blocked** |
| T-E2E-05 | agy 作为 verifier | 同 T-E2E-04，executor=`agy` | 同 T-E2E-04 | 手测 | P1 | **blocked** |
| T-E2E-06 | read-only 权限真机 | 设置 `read-only`；派一个需要写文件的 CLI worker（临时仓库） | CLI 写操作被其沙箱拒绝或 worker 如实报告只有只读；仓库无未授权改动；不自动提权、不伪造成功报告；成员按失败/如实报告处理 | 手测 | P1 | **blocked** |
| T-E2E-07 | danger-full-access 显式开启 | 设置页显式选择 danger（二次确认）；在隔离临时目录做极小运行；之后切回 workspace-write | 未确认前不能保存/生效；显式保存后才有对应参数；默认/普通任务不携带危险参数；切回后恢复；仅隔离目录验证 | 手测 | P1 | **blocked** |
| T-E2E-08 | 真实取消/超时 | 派一个耗时较长的 CLI worker；用 `/swarm stop` 或极短超时 | CLI 进程树被终止（任务管理器/`tasklist` 确认无残留）；成员按停止/暂停处理；无迟到报告；其他成员/会话正常 | 手测 | P0 | **blocked** |
| T-E2E-09 | 未登录/认证失效路径 | 在隔离的临时用户配置（不修改用户真实认证目录/不删除凭据）或未登录机器上尝试极小 CLI 调用 | CLI 明确报认证错误并退出；插件 paused + notice、提示用户登录；不自动打开/完成登录；不卡住（超时兜底）；不写报告 | 手测（仅安全隔离环境） | P1 | **blocked** |
| T-E2E-10 | DSH 0.3.x 降级真机 | 在声明兼容的 0.3.x 宿主打开插件设置与普通 DSH 轮次 | 插件加载正常；CLI 执行器显示不可用/原因；DSH 路由全部正常；不崩溃 | 手测 | P1 | **blocked**（环境依赖） |
| T-E2E-11 | Windows 中文/CRLF 真机 | 中文 prompt 与中文文件内容、CRLF 行尾、`.cmd` 包装的 codex | 中文不乱码；最终 JSON 解析正确；报告与提交内容正确；`.cmd` 包装可启动 | 手测 | P1 | **blocked** |
| T-E2E-12 | 运行中重启宿主 | CLI worker 运行中重启/关闭并重开 DSH | 重开后该成员为 paused + 明确原因；不自动重跑、不产生重复/伪造报告；DSH 成员恢复行为不变；临时进程无残留（如 OS 未清理则记录） | 手测 | P1 | **blocked** |

---

## 5. 测试数据与 fixture 建议

### 5.1 原则

- 自动化用 fake CLI；**不提交**真实 CLI 二进制、登录产物、cookie、token、真实输出中的敏感内容。
- 测试运行时临时目录放在 `os.tmpdir()`（Windows 建议 `N:\pi-tmp\cli-tests-…` 等隔离卷，遵循仓库/环境临时文件约定），用例结束清理；不往项目目录写 fixture 运行产物。
- fixture 生成尽量用代码/工厂函数，小文件可放 `test/fixtures/cli/`（只含无害脚本与样例 JSON）；fake 可执行脚本若必须由测试生成（因需要可执行位/`.cmd` 包装），在临时目录现场创建，不依赖仓库内可执行位。

### 5.2 建议的 fake CLI 结构

```text
test/fixtures/cli/                       # 可选：只放源码样例/生成器/说明
  fake-cli.mjs                           # 读取 FAKE_MODE / 参数，按模式输出
  sample-report.json
  sample-review.json
  sample-post.json
  bad/*.json                             # 坏样例（见下）
```

运行时生成（示例）：

```text
<tmp>/bin/
  fake-cli.mjs
  codex.cmd        # @echo off & "<node>" "<tmp>\bin\fake-cli.mjs" %*
  codex            # POSIX: #!/bin/sh + exec node ...（chmod +x）
  agy.cmd
  agy
```

Windows 包装器注意：`.cmd` 中路径加引号并转义；测试 prompt 经 stdin 传入（避免 `%`/`&` 等 cmd 元字符问题）；如需测 argv 中含空格/特殊字符，用例应明确说明经安全转义。

### 5.3 fake CLI 模式矩阵（建议）

| 模式（FAKE_MODE 或参数） | 行为 |
| --- | --- |
| `ok-report` | 输出合法 worker report JSON（读入的 brief 号/成员上下文由测试注入为期望值） |
| `ok-review-pass` / `ok-review-changes` | 输出合法 verifier review（pass 含 confirmed；changes 含缺陷项） |
| `ok-post` | 输出合法 `type:'post'` |
| `fenced` | 在说明文字中输出 ` ```json ` 围栏对象 |
| `noise` | 前后文字 + 对象；`noise-bom-crlf` 加 BOM/CRLF |
| `multi-json` | 两个不同且都通过 schema 的对象 |
| `bad-json` | 截断/语法错误 JSON |
| `unknown-field` / `missing-field` / `bad-enum` | 各返回一种 schema 违规 |
| `wrong-brief` / `wrong-worker` / `wrong-report` | 合法 JSON 但板面标识不匹配 |
| `pass-without-confirmed` | verifier pass 但 verification 无 confirmed |
| `exit-3` | stderr 输出多行错误，exit 3 |
| `auth-error` | stderr 输出登录提示文本（不含任何真实凭据），exit 非 0（用于失败路径自动化） |
| `hang` | sleep 很久（直到被杀）；`hang-tree` 额外 spawn 一个孙进程并记录 PID |
| `ignore-term` | 忽略温和终止信号，验证宽限期后强杀 |
| `partial-exit0` | 打印不完整 JSON/缺终态，exit 0（模拟 agy print-timeout） |
| `huge` | 输出超过缓冲上限的 stdout（可配置大小） |
| `utf8-chunks` | 分块 Buffer 写中文/emoji，含跨字节边界；可加 CRLF |
| `echo-cwd` / `echo-stdin-len` | 输出 `process.cwd()` / stdin 长度与 hash；用于验证 cwd/stdin |
| `dump-env-names` | 输出 `Object.keys(process.env)`（不输出值）；用于断言敏感变量不在子进程 env 中 |
| `slow-ok` | 延迟 N ms 后输出合法结果；用于并发/取消/迟到输出测试 |
| `codex-jsonl` | 模拟 `--json` JSONL 噪事件 + 写 `--output-last-message` 文件（文件路径由 fake 从 argv 解析） |
| `agy-envelope-ok` / `agy-envelope-bad-status` / `agy-envelope-truncated` | 模拟 agy JSON 信封 `SUCCESS`/非 `SUCCESS`/截断 |

### 5.4 样例数据

- worker report 样例字段：`type/report/brief/evidence/changes/checks/notRun`；至少准备一份“全部字段都有”和一份“只有必填（evidence+brief+type）”的合法样例。
- verifier review 样例：`type/review/worker/report/verdict/evidence/verification/residualRisk`；pass 档至少一条 `confirmed`；changes 档可含 `refuted` 与 `unverified`。
- post 样例：`type/post/text/to`（`to` 为空表示只发不唤醒；`to:['coordinator']` 合法唤醒）。
- 坏样例：截断 JSON、单引号 JSON、尾随逗号、未知字段、缺必填、枚举错误、超长 `evidence`、两个候选对象、仅空白。
- 超时/大输出样例由 fake 模式生成，避免把大文件提交入库。
- 所有样例中不得出现真实 token/账号/内网地址；需要“敏感标记”断言时用 `FAKE_SECRET_SHOULD_NOT_LEAK`。

### 5.5 测试实现建议

- 单元测试对 runner/适配器注入 fake spawn 与假时钟/短超时（避免真实等待）；契约测试才用真实子进程跑 fake `.cmd`/shell 包装器（Windows 进程树终止、`.cmd` 启动、UTF-8 分块必须用真实子进程验证）。
- 超时/取消类契约测试的超时值设小（例如 300–800ms），宽限期设小但保留余量；测试结束前确认子进程已退出（pid 探测），避免 CI 残留。
- 集成测试沿用现有 `test/runtime*.test.js` 的内存 host/ctx 风格，新增 fake CLI executor/provider 记录调用（传入字段、prompt、cwd、signal、是否调用 `childId`/`sendMessage` 等），并对 `stdout` 文本做关键内容断言而非全文快照（保持可维护）。
- 环境清洗断言用 `dump-env-names` 的变量名列表，不断言无关系统变量（不同 Windows 版本环境差异大）。

---

## 6. 手工 E2E 操作剧本与证据记录

> 仅在实现完成、两个 CLI 已由用户本机安装并登录、真实 DSH 0.4.x 宿主可运行时执行。命令为建议，具体以仓库 `TESTING.md` 的本地安装/预览流程与 CLI 安装后 `--help` 为准。

### 6.1 准备

1. 记录被测 commit、版本、OS、Node、DSH 版本：`git rev-parse HEAD`、`node --version`、`dsh --version`（或等价方式）。
2. 只读记录 CLI 版本与 help 摘要（不记录认证内容）：
   ```sh
   codex --version
   codex exec --help
   agy --version
   agy --help
   ```
   如某 CLI 未安装或未登录：把对应 E2E 记为 **blocked**，继续执行其余可用项并如实记录；不要尝试绕过登录。
3. 按 `TESTING.md` 准备本地插件安装/预览环境；修改设置前记录原配置（或使用隔离 profile）。
4. 创建一次性临时 Git 仓库作为工作区（例如 `N:\pi-tmp\cli-e2e-<timestamp>\repo`，遵循环境临时目录约定）：
   ```sh
   git init
   git config user.email "test@example.invalid"
   git config user.name "cli-e2e"
   # 写入一个无害文件并提交基线
   git add README.md && git commit -m "chore: baseline for cli e2e"
   ```
   后续如无特别说明，新会话工作目录指向该临时仓库。

### 6.2 最小闭环（T-E2E-02 / 03）

1. 设置页：角色默认/成员路由选择执行方式 `codex`（再重复 `agy`）；确认 provider/model/reasoningEffort 字段隐藏；权限保持默认 `workspace-write`；保存并重新打开确认持久化。
2. 在会话中 `/swarm` 启动极小任务，或用协调者 `swarm_assign` 派一个 worker（route `{executor:'codex'}` / `{executor:'agy'}`），brief 写明：只改 owns 文件（如在临时仓库新建 `notes/<name>.md` 并写一行内容）、运行一条只读检查（如 `git status --short`）、汇报 changes/checks/notRun；可同时配一个 DSH verifier（先隔离验证 CLI worker 路径）。
3. 观察并记录：成员状态 `waiting → working → waiting`；候选/板面显示执行器；报告帖号与 verdict；文件是否真实写入、是否按协议提交；CLI 进程正常退出；协调者/验收者被唤醒。
4. 让 verifier 核验并 `pass`（或先让 CLI verifier 按 T-E2E-04/05 复核），协调者 `swarm_finish`，记录板面最终状态与收队结果。
5. 重复另一 CLI；如果 agy 仍不可用，记录 blocked 与已做项。

### 6.3 失败与边界剧本

- **取消（T-E2E-08）**：派一个耗时的 CLI worker（如让它等待/做长时间任务），用 `/swarm stop` 或移除成员取消；用 `tasklist`/`ps` 确认无残留 CLI 子进程；确认无迟到报告。
- **read-only（T-E2E-06）**：设置 `read-only`；派需要写文件的 worker；预期仓库无改动、worker 失败或如实报告受阻、成员 paused 或报告如实记录，不出现“假成功”。
- **danger（T-E2E-07）**：在隔离临时仓库/目录中显式开启 danger（UI 二次确认），做极小任务确认参数生效；之后改回 `workspace-write`；不在真实用户目录做越界写入测试。
- **重启（T-E2E-12）**：让 CLI worker 运行中输入一个较长任务，宿主重启后检查板面：CLI 成员 paused + 明确原因、无重复报告；DSH 成员按原有行为恢复。
- **未登录（T-E2E-09）**：仅在安全的隔离用户配置/临时 HOME 下验证；严禁删除/修改用户真实登录目录；确认报错与暂停、不自动登录。

### 6.4 证据记录模板（写入 PR / 验收单）

```text
被测版本与 commit：@tigaly/dsh-whale-pod <version> @ <commit>
环境：<OS 版本> / Node <version> / DSH <version> / 真实 Edge（UI 用例）
CLI：codex <version>（<安装方式，无路径敏感信息问题则写路径>）；
     agy <version>（同上）；登录状态：<已登录/未登录/未确认>（只记录状态）
自动化：npm test -> <tests/pass/fail/skipped 摘要>；npm run check -> exit 0；
        guard-shortcuts --require-diff -> exit 0；check-metadata -> exit 0；
        browser-check -> <结果/是否跳过>
E2E 记录：
  T-E2E-02：板/轮次 id，brief #，report #，review #，verdict，最终状态；
            修改文件清单；CLI 退出码；耗时；异常/跳过项
  T-E2E-03：……
  T-E2E-08：取消方式、确认进程树已终止的方法与结果、是否有迟到报告
未运行/阻塞项及原因：……
残留风险：……
```

> 讨论板/PR 中只写上述摘要与证据位置，不粘贴完整原始日志、完整 env、认证路径或任何 token；本地完整日志另存且不上传。

---

## 7. 进入 / 退出标准与阻塞条件

### 7.1 进入标准（开始验收某次实现）

- 被测 PR/分支包含 CLI 模式的 P1–P4 实现（或按阶段验收其中已声明的部分），并且新增了本计划对应的自动化用例。
- `npm test` 与 `npm run check` 在干净检出上可运行（`npm ci --ignore-scripts` 后可复现）。
- P1 契约（字段名、权限取值与默认、错误文案、输出 JSON schema）已冻结并写入方案/PR 描述。
- 真实 E2E 的进入条件：真实 DSH 0.4.x 宿主 + 用户已安装并登录 `codex` 与 `agy` + 有真实 CLI 版本的 `--help` 记录；否则 E2E 标 blocked，不得进入“发布验收通过”。

### 7.2 退出标准（Exit criteria）

**自动化（实现完成后必须全绿，缺一不可）**：

- 所有 **P0** 自动化用例通过；P1 用例通过或记录明确原因（不得静默跳过）。
- `npm test` 全绿（计入新增的 CLI 用例；现有用例数不减少、既有断言未被削弱/删除）。
- `npm run check` exit 0；`node tools/guard-shortcuts.mjs --require-diff` exit 0；`node tools/check-metadata.mjs` exit 0。
- 改动涉及 UI/Remote 时，真实 Edge 检查（`node tools/browser-check.mjs` 或 `TESTING.md` 指定方式）通过并记录开关。
- 回归：T-REG-06/07/08（DSH 全流程、旧板回放、宿主降级）通过。

**人工（真实环境，发布前必须完成并记录）**：

- T-E2E-01 环境预检有记录；T-E2E-02（Codex）与 T-E2E-03（agy）最小闭环在**真实登录的真实 CLI**上通过；T-E2E-08 取消/超时与 T-E2E-12 重启行为有记录。
- T-E2E-04/05/06/07/11 中未执行的项必须逐条写明原因与残留风险，并由维护者明确接受；若 `agy` 或其权限/登录在实际环境不可用，该 CLI 的 E2E 保持 blocked，不得宣称“两个 CLI 均已验证”。
- 跨平台：Windows 为主要验收环境；POSIX 结果（若有）单独记录，不替代 Windows 结论。
- 验收证据（版本/commit/命令/结果/板号/跳过项/残留风险）写入 PR 或验收单，并与讨论板一致。

**不可接受的“通过”**：用 fake CLI/单元测试结果冒充真实 E2E；伪造登录或凭据；把 blocked 写成 pass；删除/放宽既有断言使其变绿；把真实日志或 token 贴进 PR。

### 7.3 阻塞条件

出现以下任一情况，对应范围必须标为 **blocked** 并记录，而不是跳过：

1. 本机没有 `codex` 或 `agy` 可执行文件，或 PATH/wrapper 无法解析；
2. CLI 未登录/认证失效，且用户未完成登录；
3. 宿主缺少 `ctx.subagents.registerProvider()` 或外部 one-shot 契约与方案不符，尚未解决；
4. 真实 DSH 0.4.x 宿主 / 真实 Edge 环境不可用（UI 用例）；
5. agy 的权限/非交互参数未校准，无法确认默认 `workspace-write` 不携带危险参数或无法工作；
6. 被测实现尚未合入（当前状态）。

### 7.4 残留风险登记（合并前需复核）

每次验收至少在 PR/验收单记录：未验证的 CLI 版本差异、未覆盖的平台、未跑的 E2E、权限映射的待校准项、宿主小版本差异、已知但接受的限制（如无冷恢复、无 isolated）、以及本计划中因环境原因无法执行的用例。

---

## 8. 与 CI / 发布检查的关系

### 8.1 PR 本地 / CI 默认检查

- PR 提交前在源码检出根目录运行：
  ```sh
  npm ci --ignore-scripts
  npm test
  npm run check
  node tools/guard-shortcuts.mjs --require-diff
  node tools/check-metadata.mjs
  node tools/browser-check.mjs        # UI/Remote 改动时；具体开关按 TESTING.md
  ```
- CI 默认运行的是 **fake CLI 驱动的单元/契约/集成测试**（不联网、无需登录、无模型费用）；真实浏览器场景沿仓库现有 opt-in 约定。
- 修改 Remote/wire/typert 时跑同步命令与 contract/client/remote 测试（见 `docs/ARCHITECTURE.zh.md` §9）。
- 文档-only 改动（如本规划文档）只需 `npm run check` 与文档检查，不要求新增测试；不要为此修改源码或测试。

### 8.2 真实 CLI 与 CI

- 真实 `codex` / `agy` 调用**不能**作为默认 CI 门槛：依赖本机安装与用户登录、会产生额度/费用、结果有随机性，且登录凭据不应进入 CI。
- 若未来增加真实 CLI 测试，必须 **opt-in**（例如显式环境变量开启、在维护者/发布自托管环境运行），默认 `skip`，并在测试名称/输出中明确区分 `fake` 与 `real`；不在 PR CI 中请求或保存用户 token。
- 登录态测试只作为人工验收项（T-E2E-01/09），不做自动化。

### 8.3 发布检查建议

- 合并/发布前由维护者在真实环境执行 §7.2 的人工 E2E 并附证据；`npm run release:check`（包含 guard-shortcuts、check-metadata、browser-check、release-check）按仓库既有流程执行；版本、CHANGELOG、`TESTING.md`/README 状态同步更新（实现后方可把“规划中”改为“已支持”，并写清已知限制）。
- 若 CLI 文档随 npm 包发布，需同步 `package.json files[]` 与 `npm pack --dry-run --ignore-scripts --json` 核对；若仅保留在 GitHub 文档，PR 中说明即可。
- 发布门槛建议：P0 自动化全绿 + 两个 CLI 的最小闭环 E2E 证据 + 取消/重启/权限至少各一项真实证据；任一 CLI 未完成 E2E 时，发布说明不得声称其已验证，并把限制写入 README/CHANGELOG。

---

## 9. 当前状态与未执行项

| 项 | 当前状态（2026-12-31） |
| --- | --- |
| CLI 模式实现 | **未实现**（仓库 1.0.3 无 CLI executor / 配置 / 测试） |
| 本计划的自动化用例 | **不存在**；需随实现新增（T-CFG / T-CLI-RUN / T-OUT / T-RT / T-UI-OPT / T-REG） |
| 真实 CLI 安装 | 早期探测（#5/#6/#13）：`codex`、`agy` 均未安装；编写本文档时本机 PATH 已可见 `codex-cli 0.180.0`（`D:\tools\npm-global\codex.cmd`，仅只读 `--version` / `exec --help`），`agy` 仍不在 PATH；安装任务状态以讨论板最新报告为准 |
| 登录态 | **未验证**（未执行任何登录/认证检查；插件不应自动化登录） |
| 真实 CLI 调用 / E2E | **未执行**（T-E2E-01…12 全部 blocked；未做真实 prompt、未验证真实输出/权限/取消） |
| 原型验证 | 仅讨论板 #9/#10/#13 的只读调查与架构推断；未在代码中验证外部 provider 签名与 Windows 行为 |
| 本测试方案自身 | 规划文档；`npm run check` 类型的 docs-only 检查由本次 PR 执行并记录；不代表任何 CLI 功能已验证 |

**结论**：本计划是给贡献者实现 CLI 模式后的验收依据。实现前请先阅读 [方案文档](./CLI-MODE-PLAN.zh.md) 的待决定问题与未验证清单；实现后按 §7 的进入/退出标准逐项取证，任何因环境/登录/未实现导致的不可执行项都如实标记 **blocked / not_run**，不得以假设或 fake 结果替代。
