import assert from 'node:assert/strict'
import test from 'node:test'
import { registerSwarmTools } from '../src/tools.js'

function toolHarness(channel) {
  const root = { id: 'root', session: { header: {} }, model: { current: () => undefined } }
  const worker = { id: 'worker', session: { header: { origin: 'subagent' } } }
  const narrator = { id: 'narrator', session: { header: { origin: 'subagent' } } }
  const agents = new Map([[root.id, root], [worker.id, worker], [narrator.id, narrator]])
  const entries = new Map()
  let active = false, enabled = false, include, section, pending, guard, worktreeTool = false, workerFields = {}
  const board = { id: 'round', phase: 'active', title: 'Test', objective: 'Test', posts: [], members: [] }
  const located = agent => active ? { root, board, member: { role: agent === root ? 'coordinator' : 'worker', state: 'waiting', name: agent === narrator ? 'assistant' : agent.id,
    ...(agent === worker ? workerFields : {}), ...(agent === narrator ? { role: 'narrator' } : {}) } } : undefined
  const ctx = {
    agents, tools: {
      guard(callback) { guard = callback },
      get(name) { return name === 'enter_worktree' && worktreeTool ? {} : undefined },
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
    waiting: promise => { pending = promise }, prompt: agent => section.text({ agent }),
    setWorktreeTool: value => { worktreeTool = value }, isolateWorker: () => { workerFields = { isolated: true, checkout: null } },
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
