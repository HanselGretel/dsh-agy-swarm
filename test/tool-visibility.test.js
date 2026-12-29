import assert from 'node:assert/strict'
import test from 'node:test'
import { registerSwarmTools } from '../src/tools.js'

function toolHarness(channel) {
  const root = { id: 'root', session: { header: {} }, model: { current: () => undefined } }
  const worker = { id: 'worker', session: { header: { origin: 'subagent' } } }
  const narrator = { id: 'narrator', session: { header: { origin: 'subagent' } } }
  const agents = new Map([[root.id, root], [worker.id, worker], [narrator.id, narrator]])
  const entries = new Map()
  let active = false, enabled = false, include, section, pending, guard, worktreeTool = false, workerFields = {}, directCatalog, directQueries = 0, directScope
  const board = { id: 'round', phase: 'active', title: 'Test', objective: 'Test', posts: [], members: [] }
  const located = agent => active ? { root, board, member: { role: agent === root ? 'coordinator' : 'worker', state: 'waiting', name: agent === narrator ? 'assistant' : agent.id,
    ...(agent === worker ? workerFields : {}), ...(agent === narrator ? { role: 'narrator' } : {}) } } : undefined
  const ctx = {
    agents, tools: {
      guard(callback) { guard = callback },
      get(name) { return name === 'enter_worktree' && worktreeTool ? {} : undefined },
      // 宿主 ToolsService.getAll(agent) 返回该 Agent 所在 root 直接暴露给模型的条目：原生 root 是
      // 具体工具，PTC root 只有程序入口 run_code。测试用它模拟两种 root 下的 guard 行为。
      getAll(agent) {
        directQueries += 1
        directScope = agent
        if (typeof directCatalog === 'function') return directCatalog(agent)
        if (directCatalog !== undefined) return directCatalog
        return [...entries.values()].map(entry => entry.tool)
      },
      register(tool, { when }) { entries.set(tool.name, { tool, when }) },
    },
    systemPrompt: { section(contribution) { section = contribution }, getSectionOrder() { return 10 } },
  }
  if (channel === 'alpha') ctx.tools.include = registry => { include = registry }
  const rt = { locate: located, roundNote: () => '', current: (_, id) => active && board.id === id ? board : undefined,
    async validateRoute() {}, async resolveDefaultRoute() { return { origin: 'inherited' } }, validateAssignments() {}, async publish() {},
    require(agent, roles) {
      const found = located(agent)
      if (!found || !roles.includes(found.member.role)) throw Error('Role unavailable')
      return found
    } }
  registerSwarmTools(ctx, rt, { mode: { enabled: () => enabled }, auto: { waitForStart: agent => agent === root && pending } })
  return { root, worker, narrator, board, activate: () => { active = true }, enable: () => { enabled = true },
    staffWorker: (fields = {}) => { board.members.push({ id: 'w-live', name: 'live-worker', role: 'worker', state: 'waiting', ...fields }) },
    waiting: promise => { pending = promise }, prompt: agent => section.text({ agent }),
    setWorktreeTool: value => { worktreeTool = value }, isolateWorker: () => { workerFields = { isolated: true, checkout: null } },
    setDirectTools: value => { directCatalog = value }, directQueries: () => directQueries, directScope: () => directScope,
    guard: (name, agent) => guard?.({ name, agent }),
    tool: (name, agent) => include ? include.get(name, agent) : entries.get(name)?.when({ agent }) && entries.get(name).tool,
    catalog: () => include ? include.getAll().map(t => t.name) : [...entries.keys()],
  }
}

for (const channel of ['rc', 'alpha']) {
  test(channel + ' offers bootstrap tools only in enabled root sessions and dispatches to the committed round', async () => {
    const f = toolHarness(channel)
    assert.equal(f.catalog().length, 7)
    assert.ok(!f.tool('swarm_board', f.root))
    f.enable()
    assert.ok(f.tool('swarm_assign', f.root))
    assert.ok(!f.tool('swarm_finish', f.root))
    assert.ok(!f.tool('swarm_assign', f.worker))
    assert.match(f.prompt(f.root), /read swarm_board first/)
    assert.match(f.prompt(f.root), /Every direct user message — a question, a short confirmation, or a simple task included — is a Whale Pod task/)
    assert.match(f.prompt(f.root), /use swarm_assign now to staff worker\(s\) for it/)
    assert.match(f.prompt(f.root), /Do not repeat the user message, do not answer it yourself/)
    let release
    f.waiting(new Promise(resolve => { release = resolve }))
    const request = f.tool('swarm_board', f.root).execute({}, { agent: f.root, signal: new AbortController().signal })
    f.activate()
    release({ board: f.board })
    assert.match(await request, /Test/)
    assert.ok(f.tool('swarm_report', f.worker))
    assert.ok(!f.tool('swarm_finish', f.worker))
    f.waiting(Promise.resolve({ board: { id: 'old' } }))
    await assert.rejects(f.tool('swarm_board', f.root).execute({}, { agent: f.root, signal: new AbortController().signal }), /round changed/)
  })
}

test('aborting one tool releases its own wait without cancelling shared automatic startup', async () => {
  const f = toolHarness('rc')
  f.enable()
  const pending = Promise.withResolvers()
  f.waiting(pending.promise)
  const first = new AbortController()
  const invoke = signal => f.tool('swarm_board', f.root).execute({}, { agent: f.root, signal })
  const cancelled = invoke(first.signal)
  const other = invoke(new AbortController().signal)
  first.abort()
  await assert.rejects(cancelled, { name: 'AbortError' })
  f.activate()
  pending.resolve({ board: f.board })
  assert.match(await other, /Test/)
})

test('isolated assignment without cwd explains session cwd recovery when the worktree tool exists', async () => {
  const f = toolHarness('rc')
  f.enable()
  f.activate()
  f.setWorktreeTool(true)
  const result = await f.tool('swarm_assign', f.root).execute({
    workers: [{ name: 'isolated', brief: 'Test isolated assignment.', isolated: true }],
  }, { agent: f.root, signal: new AbortController().signal })
  assert.match(result, /Isolated worktrees are based on the session cwd/)
  assert.match(result, /reassign with cwd=<checkout path>/)
})

test('isolated assignment without the worktree tool keeps the existing error', async () => {
  const f = toolHarness('rc')
  f.enable()
  f.activate()
  await assert.rejects(f.tool('swarm_assign', f.root).execute({
    workers: [{ name: 'isolated', brief: 'Test isolated assignment.', isolated: true }],
  }, { agent: f.root, signal: new AbortController().signal }), {
    message: 'Enable DSH’s worktree bundle or assign an existing isolated checkout with cwd.',
  })
})

test('isolated checkout guard explains the session cwd cause and recovery', () => {
  const f = toolHarness('rc')
  f.activate()
  f.isolateWorker()
  const message = f.guard('swarm_report', f.worker)
  assert.match(message, /Isolated worktrees are based on the session cwd/)
  assert.match(message, /report this to @coordinator and request reassignment with cwd=<checkout path>/)
})

// 0.9.70 解读助理：只读双门。第一道门——工具可见性：只有 swarm_board 可见，一切写工具不可见。
for (const channel of ['rc', 'alpha']) {
  test(channel + ': narrator only sees swarm_board and every write tool is invisible', () => {
    const f = toolHarness(channel)
    f.activate()
    assert.ok(f.tool('swarm_board', f.narrator), 'narrator can read the board')
    for (const name of ['swarm_post', 'swarm_assign', 'swarm_report', 'swarm_review', 'swarm_manage', 'swarm_finish']) {
      assert.ok(!f.tool(name, f.narrator), name + ' must be invisible to the narrator')
    }
    assert.ok(f.tool('swarm_post', f.worker), 'a worker still sees swarm_post')
  })
}

test('guard rejects every narrator tool call except swarm_board, including native tools', () => {
  const f = toolHarness('rc')
  f.activate()
  assert.equal(f.guard('swarm_board', f.narrator), undefined, 'swarm_board 放行')
  for (const name of ['swarm_post', 'bash', 'read', 'write', 'send_message', 'subagent', 'wait_agent', 'run_code']) {
    const message = f.guard(name, f.narrator)
    assert.ok(typeof message === 'string' && /read-only Whale Pod narrator/.test(message),
      name + ' must be denied for the narrator with the read-only reason')
  }
  // 其他角色不受这道门影响
  assert.equal(f.guard('bash', f.worker), undefined)
  assert.match(f.guard('send_message', f.worker), /Whale Pod board for delegation/)
})

test('narrator system prompt spells out the read-only contract', () => {
  const f = toolHarness('rc')
  f.activate()
  const prompt = f.prompt(f.narrator)
  assert.match(prompt, /You are @assistant, the Whale Pod narrator/)
  assert.match(prompt, /swarm_board is the only tool you have/)
  assert.match(prompt, /引用帖子编号|Quote post numbers/)
  assert.match(prompt, /讨论板上未记录，无法判断/)
  assert.match(prompt, /never[\s\S]*infer[\s\S]*from a "pass" verdict/)
  assert.match(prompt, /do not call any tool other than swarm_board/)
})

// 0.9.73 协调者守卫：鲸群轮次里没有 retained worker/auditor 时只放行协调/元工具，
// 其余（读文件、搜索、shell、写文件、委派等）一律拒绝并指引先用 swarm_assign 派工。
// 这里用原生 root（直接工具目录包含具体工具）；PTC root 只暴露 run_code 的情况见下方 1.0.2 回归。
test('coordinator guard: with no retained worker only coordination and meta tools are allowed (native root)', () => {
  const f = toolHarness('rc')
  f.activate()
  for (const name of ['swarm_board', 'swarm_assign', 'swarm_post', 'timeline_tasks', 'ask_user_question',
    'present', 'list_subagent_models', 'list_agents', 'get_goal', 'update_goal', 'create_goal']) {
    assert.equal(f.guard(name, f.root), undefined, name + ' must be allowed for the coordinator before staffing')
  }
  for (const name of ['read', 'grep', 'glob', 'web_search', 'bash', 'pwsh', 'niubash', 'write', 'edit',
    'apply_patch', 'cua_run_code', 'enter_worktree']) {
    const message = f.guard(name, f.root)
    assert.ok(typeof message === 'string' && /swarm_assign now to staff worker\(s\)/.test(message),
      name + ' must be denied for the unstaffed coordinator with swift-staffing guidance')
    assert.match(message, /Do not answer it yourself/)
  }
  // 原生 root 没有 PTC 程序入口：run_code 仍被拒绝；仅当直接目录只有 run_code 时放行（见 1.0.2 回归）。
  assert.match(f.guard('run_code', f.root), /swarm_assign now to staff worker\(s\)/)
  // 既有 bypass 保持原样：send_message/subagent 仍得到鲸群板委派提示。
  assert.match(f.guard('send_message', f.root), /Whale Pod board for delegation/)
  assert.match(f.guard('subagent', f.root), /Whale Pod board for delegation/)
})

test('coordinator guard: a killed worker does not count as retained staff', () => {
  const f = toolHarness('rc')
  f.activate()
  f.staffWorker({ state: 'killed' })
  assert.match(f.guard('read', f.root), /swarm_assign now to staff worker\(s\)/)
})

test('coordinator guard: with a retained worker, reads and shell stay available for landing but direct file edits are denied', () => {
  const f = toolHarness('rc')
  f.activate()
  f.staffWorker()
  for (const name of ['read', 'pwsh', 'bash', 'niubash', 'swarm_board', 'swarm_assign', 'timeline_tasks', 'present']) {
    assert.equal(f.guard(name, f.root), undefined, name + ' stays available to the staffed coordinator for reading/landing')
  }
  for (const name of ['write', 'edit', 'apply_patch']) {
    const message = f.guard(name, f.root)
    assert.ok(typeof message === 'string' && /do not modify files yourself/.test(message),
      name + ' must be denied for the coordinator even after workers exist')
    assert.match(message, /swarm_assign/)
  }
  // worker 照常：这道守卫只针对 coordinator，不改变 worker/verifier/auditor 的现有行为。
  assert.equal(f.guard('read', f.worker), undefined)
  assert.equal(f.guard('write', f.worker), undefined)
  assert.equal(f.guard('bash', f.worker), undefined)
  // 解读助理只读硬门保持不变。
  assert.match(f.guard('read', f.narrator), /read-only Whale Pod narrator/)
  assert.match(f.guard('write', f.narrator), /read-only Whale Pod narrator/)
})

// 1.0.2 PTC 空板死锁：PTC preset 下模型唯一能直接调用的是 run_code，swarm_assign 等只是程序内
// 绑定。宿主对每个嵌套调用仍以真实工具名重跑 tools/pre-execute、审批与 ctx.tools.guard（见
// @deepseek-ai/dsh-tool-registry-ptc 的 ptc.ts 与 README），所以空板协调者必须能进 outer run_code，
// 由内层调用的真实工具名继续接受同一份白名单守卫。
test('coordinator guard: PTC empty board allows outer run_code to reach swarm_assign and still denies inner work tools', async () => {
  const f = toolHarness('rc')
  f.enable()
  f.activate()
  f.setDirectTools([{ name: 'run_code' }])
  // 外层 run_code 放行，且 guard 真的询问了宿主该 Agent 的直接工具目录。
  assert.equal(f.guard('run_code', f.root), undefined, 'PTC outer run_code must pass the empty-board guard')
  assert.ok(f.directQueries() > 0, 'guard must consult ctx.tools.getAll(agent) before allowing run_code')
  assert.equal(f.directScope(), f.root, 'the catalog query must be scoped to the calling coordinator agent')
  // 模拟 run_code 程序内通过 tools.swarm_assign 等发起的嵌套调用：各自以真实工具名进入 guard。
  for (const name of ['swarm_assign', 'swarm_board', 'swarm_post', 'timeline_tasks', 'ask_user_question', 'present']) {
    assert.equal(f.guard(name, f.root), undefined, 'inner ' + name + ' must stay allowed for the coordinator')
  }
  // 内层具体工作工具仍被空板白名单拒绝，不因 outer run_code 放行而松开。
  for (const name of ['read', 'grep', 'glob', 'web_search', 'web_fetch', 'bash', 'pwsh', 'niubash', 'write', 'edit',
    'apply_patch', 'cua_run_code', 'enter_worktree']) {
    const message = f.guard(name, f.root)
    assert.ok(typeof message === 'string' && /swarm_assign now to staff worker\(s\)/.test(message),
      name + ' must remain denied inside a PTC program before staffing')
    assert.match(message, /Do not answer it yourself/)
  }
  // 内层 swarm_assign 真正执行可以创建首位 worker（不是只断言 guard 常量）。
  assert.equal(f.guard('swarm_assign', f.root), undefined)
  const assigned = await f.tool('swarm_assign', f.root).execute({
    workers: [{ name: 'onboard', brief: 'Read the repository and report the onboarding facts.' }],
    verify: 'self',
    no_repo_reason: 'unit test harness does not create files',
  }, { agent: f.root, signal: new AbortController().signal })
  assert.match(assigned, /Assigned @onboard/)
  // (c) 一旦有 worker，旧契约不变：read/shell 可落地，write/edit/apply_patch 仍拒；worker/narrator 不变。
  f.staffWorker()
  for (const name of ['read', 'pwsh', 'bash', 'niubash', 'swarm_board', 'swarm_assign', 'timeline_tasks', 'present', 'run_code']) {
    assert.equal(f.guard(name, f.root), undefined, name + ' stays available to the staffed coordinator')
  }
  for (const name of ['write', 'edit', 'apply_patch']) {
    const message = f.guard(name, f.root)
    assert.ok(typeof message === 'string' && /do not modify files yourself/.test(message),
      name + ' must still be denied for the coordinator after workers exist')
    assert.match(message, /swarm_assign/)
  }
  assert.equal(f.guard('read', f.worker), undefined)
  assert.equal(f.guard('write', f.worker), undefined)
  assert.match(f.guard('read', f.narrator), /read-only Whale Pod narrator/)
})

// (d) 非 PTC / 一般路径不放松：只有直接工具目录恰好只有 run_code 时才放行外层 run_code。
test('coordinator guard: run_code stays denied when the direct catalog is not the PTC program entry alone', () => {
  const f = toolHarness('rc')
  f.activate()
  // 原生 root：目录是本轮注册的具体工具（含 swarm_*），不是 PTC 程序入口。
  assert.match(f.guard('run_code', f.root), /swarm_assign now to staff worker\(s\)/)
  // 混合目录（除 run_code 外还有其他直接工具）不满足“仅 run_code”。
  for (const catalog of [
    [{ name: 'run_code' }, { name: 'swarm_assign' }],
    [{ name: 'run_code' }, { name: 'read' }],
    [{ name: 'run_code' }, { name: 'run_code' }],
    [],
    [{ name: 'other_program_tool' }],
  ]) {
    f.setDirectTools(catalog)
    const message = f.guard('run_code', f.root)
    assert.ok(typeof message === 'string' && /swarm_assign now to staff worker\(s\)/.test(message),
      'run_code must stay denied for catalog ' + catalog.map(item => item.name).join(','))
  }
  // 宿主目录查询失败时 fail closed，绝不因探测异常而放行。
  f.setDirectTools(() => { throw new Error('tool registry unavailable') })
  assert.match(f.guard('run_code', f.root), /swarm_assign now to staff worker\(s\)/)
  // 被杀掉的 worker 不算 retained：PTC 外层仍可尝试派工，但内层具体工具继续被拒。
  const p = toolHarness('rc')
  p.activate()
  p.setDirectTools([{ name: 'run_code' }])
  p.staffWorker({ state: 'killed' })
  assert.equal(p.guard('run_code', p.root), undefined, 'PTC outer run_code remains the bootstrap path when only a killed worker exists')
  assert.match(p.guard('read', p.root), /swarm_assign now to staff worker\(s\)/)
})
