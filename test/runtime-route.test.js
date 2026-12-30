import assert from 'node:assert/strict'
import test from 'node:test'
import { byName, finish, message, plan, projection } from '../src/board.js'
import { normalizeConfig } from '../src/config.js'
import { SwarmRuntime } from '../src/runtime.js'
import { registerSwarmTools } from '../src/tools.js'

function routeFixture(t, options = {}) {
  const coordinatorRoute = { provider: 'test', model: 'base', reasoningEffort: 'max' }
  const session = { header: { id: 'root' } }
  const inbox = []
  const root = { id: 'root', session, status: 'idle', model: { current: () => coordinatorRoute },
    steer() {}, followup: message => inbox.push(message) }
  const starts = [], resolvedRoutes = [], sent = []
  const extraAgents = new Map()
  let seq = 0
  let state = projection.init(session.header, 0)
  state = projection.apply(state, { seq: seq++, type: 'subagent/model-selection-policy', data: {
    allowedModels: [{ provider: 'test', model: 'base' }, { provider: 'test', model: 'fast' }],
  } })
  const ctx = {
    agents: { list: () => [root, ...extraAgents.values()],
      get: id => id === 'root' ? root : extraAgents.get(id) },
    sessions: { flush: async () => true },
    logger: { warn() {} },
    llm: {
      listModels: async provider => provider === 'test' ? [{ id: 'base' }, { id: 'fast' }] : [],
      async resolveCallConfig(route) { resolvedRoutes.push(structuredClone(route)); return route },
    },
    subagents: {
      rootOf: () => root,
      getProvider: () => ({}),
      resolveMaxDepth: () => 1,
      async startActivation(spec) {
        starts.push({ label: spec.label, agentOptions: spec.agentOptions, agentPreset: spec.agentPreset })
        return { childId: spec.childId, result: Promise.resolve({ stopReason: 'completed' }), dispose: async () => {} }
      },
      async sendMessage(_, id, content) { sent.push({ id, text: content[0].text }); return 'accepted' },
      interrupt() {},
    },
  }
  const append = (_, type, data) => {
    state = projection.apply(state, { seq: seq++, type, ignorable: true, data: structuredClone(data) })
  }
  let currentConfig = normalizeConfig(options.config ?? {})
  const rt = new SwarmRuntime(ctx, { stateOf: () => state }, 60_000, append, () => currentConfig)
  t.after(() => rt.dispose())
  return { rt, ctx, root, starts, resolvedRoutes, sent, inbox, extraAgents, coordinatorRoute,
    getConfig: () => currentConfig, setRawConfig: next => { currentConfig = next } }
}

test('an automatic start validates explicit routes but only proposes the roster and requires swarm_assign', async t => {
  const f = routeFixture(t)
  const overrideRoute = { provider: 'test', model: 'fast', reasoningEffort: 'low' }
  const result = await f.rt.startConfigured(f.root, 'Fix API', [], { rules: [
    { id: 'routing', name: 'Routing', keywords: ['api'], workers: [
      { name: 'override', brief: 'Use the explicit route', ...overrideRoute },
      { name: 'inherited', brief: 'Inherit the coordinator route', provider: '', model: '' },
    ] },
  ] }, new AbortController().signal, 'prompt')

  assert.equal(result.mode, 'propose')
  // 显式路由仍在开板前校验（授权/可用性），但不会因此激活任何人。
  assert.deepEqual(f.resolvedRoutes, [overrideRoute])
  assert.deepEqual(f.starts, [], 'a proposal must not activate anyone')
  assert.equal(result.board.members.some(member => member.name === 'override'), false)
  assert.equal(result.board.members.some(member => ['worker', 'verifier', 'auditor'].includes(member.role)), false,
    'the automatic path never creates workers, verifiers or auditors')
  // 名单里要能看到显式路由与「继承协调者模型」两种情况，协调者才好照抄。
  const proposal = result.board.posts.find(post => post.from === 'coordinator' && post.kind === 'post')
  assert.match(proposal.text, /@override/)
  assert.match(proposal.text, /test\/fast/)
  assert.match(proposal.text, /\(inherited\)/)
  // 0.9.73：候选只是建议，协调者必须当回合用 swarm_assign 派至少一个 worker，不能自己回答/动手。
  assert.match(proposal.text, /must be handled by a worker/)
  assert.match(proposal.text, /use swarm_assign in this turn to staff at least one worker/)
  assert.match(proposal.text, /even when it is a simple question, a status update, or a small task/)
  assert.match(proposal.text, /do not answer it yourself and do not do the work yourself/)
  assert.doesNotMatch(proposal.text, /do not staff anyone|just finish it/i)
})

test('the manual followup path only proposes and hands the roster to the coordinator', async t => {
  const f = routeFixture(t)
  const overrideRoute = { provider: 'test', model: 'fast', reasoningEffort: 'low' }
  const result = await f.rt.startConfigured(f.root, 'Fix API', [], { rules: [
    { id: 'routing', name: 'Routing', keywords: ['api'], workers: [
      { name: 'override', brief: 'Use the explicit route', ...overrideRoute },
      { name: 'inherited', brief: 'Inherit the coordinator route', provider: '', model: '' },
    ] },
  ] })
  assert.equal(result.mode, 'propose')
  // 1.0.0：显式 /swarm 命中规则不再自动建队——没有 worker/verifier 成员，也不激活任何人。
  assert.equal(result.board.members.some(member => ['worker', 'verifier', 'auditor'].includes(member.role)), false)
  assert.deepEqual(f.starts, [], 'a proposal must not activate anyone')
  // 候选名单仍要写清成员、显式路由与继承情况，协调者才能照抄或调整。
  const proposal = result.board.posts.find(post => post.from === 'coordinator' && post.kind === 'post')
  assert.match(proposal.text, /@override/)
  assert.match(proposal.text, /@inherited/)
  assert.match(proposal.text, /test\/fast/)
  assert.match(proposal.text, /test\/base/)
  assert.match(proposal.text, /\(inherited\)/)
  assert.match(proposal.text, /use swarm_assign in this turn to staff at least one worker/)
  // 命令文本不进模型上下文：必须把任务与候选名单一起交接给协调者。
  assert.equal(f.inbox.length, 1)
  assert.match(f.inbox[0].content[0].text, /^Swarm objective: Fix API/)
  assert.match(f.inbox[0].content[0].text, /@override/)
  assert.match(f.inbox[0].content[0].text, /NOT staffed automatically/)
  assert.match(f.inbox[0].content[0].text, /use swarm_assign in this turn to staff at least one worker/)
})

// ---- 0.9.72：角色默认路由（verifierRoute / auditorRoute / narratorRoute） ----

test('a matched rule still preflights the configured verifierRoute but only proposes workers', async t => {
  const verifierRoute = { provider: 'test', model: 'fast', reasoningEffort: 'low' }
  const config = {
    verifierRoute,
    rules: [{ id: 'routing', name: 'Routing', keywords: ['api'], workers: [
      { name: 'worker-a', brief: 'Do A', provider: '', model: '' },
    ] }],
  }
  const f = routeFixture(t, { config })
  const result = await f.rt.startConfigured(f.root, 'Fix API', [], config)
  assert.equal(result.mode, 'propose')
  // 1.0.0：只提案，不创建 worker/verifier，也不启动任何子会话；配置默认路由的校验不跳过。
  assert.equal(result.board.members.some(member => ['worker', 'verifier', 'auditor'].includes(member.role)), false)
  assert.deepEqual(f.starts, [])
  assert.ok(f.resolvedRoutes.some(route => JSON.stringify(route) === JSON.stringify(verifierRoute)),
    '配置的 verifierRoute 在开板前经过 live adapter 的 call-config 预检')
  const proposal = result.board.posts.find(post => post.from === 'coordinator' && post.kind === 'post')
  assert.match(proposal.text, /@worker-a/)
  assert.match(proposal.text, /test\/base/, 'route-less candidates show the coordinator route they inherit')
  assert.match(f.inbox[0].content[0].text, /@worker-a/)
})

test('swarm_assign applies configured verifierRoute/auditorRoute and lets explicit routes win', async t => {
  const verifierRoute = { provider: 'test', model: 'fast', reasoningEffort: 'low' }
  const auditorRoute = { provider: 'test', model: 'fast' }
  const explicitVerifier = { provider: 'test', model: 'base', reasoningEffort: 'high' }
  const f = routeFixture(t, { config: { verifierRoute, auditorRoute } })
  const tools = new Map()
  f.ctx.tools = {
    register(tool, options) { tools.set(tool.name, { tool, options }) }, guard() {}, get() { return undefined },
  }
  f.ctx.systemPrompt = { section() {}, getSectionOrder() { return 0 } }
  registerSwarmTools(f.ctx, f.rt, { mode: { enabled: () => true } })
  f.rt.start(f.root, 'Manual', [])
  const assignment = tools.get('swarm_assign').tool
  await assignment.execute({
    workers: [
      { name: 'worker-a', brief: 'Do A' },
      { name: 'audit-a', role: 'auditor', brief: 'Audit A' },
    ],
  }, { agent: f.root, signal: new AbortController().signal })
  const first = f.rt.board(f.root)
  assert.deepEqual(byName(first, 'verifier').route, verifierRoute, '未显式传 verifier_route 时用配置默认')
  assert.equal(byName(first, 'verifier').routeOrigin, 'explicit')
  assert.deepEqual(byName(first, 'audit-a').route, auditorRoute, 'auditor 未显式给 route 时用 auditorRoute')
  assert.equal(byName(first, 'audit-a').routeOrigin, 'explicit')
  assert.deepEqual(byName(first, 'worker-a').route, f.coordinatorRoute, '普通 worker 不受角色默认路由影响')
  assert.equal(byName(first, 'worker-a').routeOrigin, 'inherited')

  // 第二轮：显式 verifier_route 覆盖配置默认；显式 auditor/worker route 也各自优先。
  const second = routeFixture(t, { config: { verifierRoute, auditorRoute } })
  const secondTools = new Map()
  second.ctx.tools = {
    register(tool, options) { secondTools.set(tool.name, { tool, options }) }, guard() {}, get() { return undefined },
  }
  second.ctx.systemPrompt = { section() {}, getSectionOrder() { return 0 } }
  registerSwarmTools(second.ctx, second.rt, { mode: { enabled: () => true } })
  second.rt.start(second.root, 'Manual', [])
  const explicit = { provider: 'test', model: 'fast', reasoningEffort: 'high' }
  await secondTools.get('swarm_assign').tool.execute({
    workers: [
      { name: 'worker-b', brief: 'Do B', route: explicit },
      { name: 'audit-b', role: 'auditor', brief: 'Audit B', route: explicit },
    ],
    verifier_route: explicitVerifier,
  }, { agent: second.root, signal: new AbortController().signal })
  const board = second.rt.board(second.root)
  assert.deepEqual(byName(board, 'verifier').route, explicitVerifier, '显式 verifier_route 优先于配置 verifierRoute')
  assert.equal(byName(board, 'verifier').routeOrigin, 'explicit')
  assert.deepEqual(byName(board, 'audit-b').route, explicit, '显式 auditor route 优先于 auditorRoute')
  assert.deepEqual(byName(board, 'worker-b').route, explicit)
})

test('runtime rejects configured role routes that became blocked', async t => {
  const f = routeFixture(t)
  f.rt.start(f.root, 'Blocked defaults', [])
  const board = f.rt.board(f.root)
  const fast = { provider: 'test', model: 'fast' }
  const delta = plan(board, { workers: [
    { name: 'solo', brief: 'Solo' },
    { name: 'audit-solo', role: 'auditor', brief: 'Audit Solo' },
  ] }, undefined, 'inherited', { verifierRoute: fast, auditorRoute: fast })
  assert.throws(() => f.rt.validateAssignments(board, delta, { maxWorkersPerRound: 8, blockedModels: ['test/fast'] }),
    /Model test\/fast is blocked for this Whale Pod/)
  assert.doesNotThrow(() => f.rt.validateAssignments(board, delta, { maxWorkersPerRound: 8, blockedModels: [] }))
})

test('a configured narratorRoute is stored on the narrator and passed to startActivation', async t => {
  const narratorRoute = { provider: 'test', model: 'fast', reasoningEffort: 'low' }
  const f = routeFixture(t, { config: { narrator: true, narratorRoute } })
  f.rt.start(f.root, 'Narrator route', [])
  const narrator = byName(f.rt.board(f.root), 'assistant')
  assert.equal(narrator.role, 'narrator')
  assert.deepEqual(narrator.route, narratorRoute, '配置的 narratorRoute 落在成员上')
  assert.equal(narrator.routeOrigin, 'explicit')
  // 只有 goal 时 narrator 不启动。简报触发首次启动。
  assert.deepEqual(f.starts, [])
  await f.rt.publish(f.root, f.rt.board(f.root).id, plan(f.rt.board(f.root), {
    workers: [{ name: 'fix-1', brief: 'Do the fix' }],
  }))
  const start = f.starts.find(spec => spec.label === '@assistant')
  assert.ok(start, '简报触发 narrator 启动')
  assert.deepEqual(start.agentOptions, narratorRoute, '启动参数 agentOptions 使用配置路由')
  assert.equal(start.agentPreset, 'whale-assistant', '只读 preset 仍然生效')
  // narrator 不进入交付成员：人数/验收门禁都只数 worker/auditor。
  const board = f.rt.board(f.root)
  assert.equal(f.rt.roundNote(f.root), 'The current roster has 1 retained worker. Use swarm_board to check their assignments.')
  assert.throws(() => finish(board, 'done'), /Independent verification pending: @fix-1$/)
})

test('an unauthorized narratorRoute pauses the narrator explicitly and never falls back to another model', async t => {
  const narratorRoute = { provider: 'test', model: 'foreign' }
  const f = routeFixture(t, { config: { narrator: true, narratorRoute } })
  f.rt.start(f.root, 'Narrator unauthorized', [])
  await f.rt.publish(f.root, f.rt.board(f.root).id, plan(f.rt.board(f.root), {
    workers: [{ name: 'fix-1', brief: 'Do the fix' }],
  }))
  const narrator = byName(f.rt.board(f.root), 'assistant')
  assert.equal(narrator.state, 'paused', '未授权的 narrator 路由让解读助理暂停')
  assert.match(narrator.fault, /no authorized DSH child model route for test\/foreign/)
  assert.deepEqual(narrator.route, narratorRoute, '路由保持原样，不偷偷换成继承模型')
  assert.equal(f.starts.some(spec => spec.label === '@assistant'), false, '未授权路由绝不以别的模型启动')
  assert.equal(byName(f.rt.board(f.root), 'fix-1').started, true, 'worker 不受 narrator 配置失败影响')
})

test('startConfigured preflights a configured narratorRoute and rejects an unauthorized route before opening a board', async t => {
  const narratorRoute = { provider: 'test', model: 'foreign' }
  const config = { narrator: true, narratorRoute }
  const f = routeFixture(t, { config })
  await assert.rejects(f.rt.startConfigured(f.root, 'Fix API', [], config),
    /no authorized DSH child model route for test\/foreign/)
  assert.equal(f.rt.board(f.root), null, '未授权 narratorRoute 在开板前就拒绝，不留活动板')
  assert.deepEqual(f.starts, [])
})

test('blockedModels still applies when an existing narrator route is later blocked', async t => {
  const narratorRoute = { provider: 'test', model: 'fast' }
  const f = routeFixture(t, { config: { narrator: true, narratorRoute } })
  f.rt.start(f.root, 'Narrator blocked later', [])
  const board = f.rt.board(f.root)
  assert.deepEqual(byName(board, 'assistant').route, narratorRoute)
  // 模拟运行中策略变更：新 blockedModels 命中既有成员的路由（配置保存层也会拒绝新保存的
  // 冲突组合；这里验证运行时对所有生效路径的兜底校验）。
  const next = { ...f.getConfig(), blockedModels: ['test/fast'] }
  delete next.narratorRoute
  f.setRawConfig(next)
  await f.rt.publish(f.root, board.id, plan(board, { workers: [{ name: 'fix-1', brief: 'Do the fix' }] }))
  const narrator = byName(f.rt.board(f.root), 'assistant')
  assert.equal(narrator.state, 'paused')
  assert.match(narrator.fault, /Model test\/fast is blocked for this Whale Pod/)
  assert.equal(f.starts.some(spec => spec.label === '@assistant'), false)
})

test('narrator restore and wake re-apply its configured route, pausing when it is no longer allowed', async t => {
  const narratorRoute = { provider: 'test', model: 'fast', reasoningEffort: 'low' }
  const f = routeFixture(t, { config: { narrator: true, narratorRoute } })
  f.rt.start(f.root, 'Narrator restore', [])
  await f.rt.publish(f.root, f.rt.board(f.root).id, plan(f.rt.board(f.root), {
    workers: [{ name: 'fix-1', brief: 'Do the fix' }],
  }))
  const narrator = byName(f.rt.board(f.root), 'assistant')
  assert.equal(narrator.started, true)
  let currentRoute = { provider: 'test', model: 'base' }
  const selected = []
  const live = {
    id: narrator.id,
    session: { header: { origin: 'subagent', parentSession: 'root' } },
    status: 'idle',
    model: { current: () => currentRoute, select(route) { currentRoute = route; selected.push(route) } },
  }
  f.extraAgents.set(narrator.id, live)

  // 冷恢复：活会话停在协调者模型时，restore 把它拉回配置路由。
  f.rt.restore(live)
  assert.deepEqual(currentRoute, narratorRoute, '恢复时套用配置路由')
  assert.deepEqual(selected, [narratorRoute])

  // 唤醒：已启动的 narrator 走 sendMessage，唤醒前同样校正模型。
  currentRoute = { provider: 'test', model: 'base' }
  await f.rt.publish(f.root, f.rt.board(f.root).id, message(f.rt.board(f.root), 'user', '@assistant 再讲一遍'))
  assert.deepEqual(currentRoute, narratorRoute, '唤醒前重新套用配置路由')
  assert.ok(f.sent.some(item => item.id === narrator.id), 'narrator 被唤醒')

  // 路由后来被禁用：恢复时明确暂停，不会悄悄换回别的模型。
  f.setRawConfig({ ...f.getConfig(), blockedModels: ['test/fast'] })
  const before = selected.length
  currentRoute = { provider: 'test', model: 'base' }
  f.rt.restore(live)
  assert.equal(selected.length, before, '不再允许的路由不会被重新选中')
  const paused = byName(f.rt.board(f.root), 'assistant')
  assert.equal(paused.state, 'paused')
  assert.match(paused.fault, /Model test\/fast is blocked for this Whale Pod/)
})

// ---- P1-4：narratorRoute 预检是 await，followup 分支也必须重查取消/换轮/策略 ----

test('cancelling during the narrator preflight stops a followup before it opens a board', async t => {
  const narratorRoute = { provider: 'test', model: 'fast', reasoningEffort: 'low' }
  const config = { narrator: true, narratorRoute, rules: [] }
  const f = routeFixture(t, { config })
  const entered = Promise.withResolvers(), release = Promise.withResolvers()
  f.ctx.llm.resolveCallConfig = async route => { entered.resolve(); await release.promise; return route }
  const controller = new AbortController()
  const pending = f.rt.startConfigured(f.root, 'No rule matches', [], config, controller.signal)
  await entered.promise
  controller.abort()
  release.resolve()
  await assert.rejects(pending, { name: 'AbortError' })
  assert.equal(f.rt.board(f.root), null, 'a cancelled followup must not open a board')
  assert.equal(f.inbox.length, 0, 'nor queue coordinator guidance')
  assert.deepEqual(f.starts, [])
})

test('an abort that lands right after the narrator preflight still stops the followup', async t => {
  const narratorRoute = { provider: 'test', model: 'fast', reasoningEffort: 'low' }
  const config = { narrator: true, narratorRoute, rules: [] }
  const f = routeFixture(t, { config })
  const controller = new AbortController()
  const validate = f.rt.validateRoute.bind(f.rt)
  // The preflight succeeds, then the signal aborts before the followup branch reaches its
  // post-preflight checks: only the explicit throwIfAborted there can catch this window.
  f.rt.validateRoute = async (...args) => { await validate(...args); controller.abort() }
  await assert.rejects(f.rt.startConfigured(f.root, 'No rule matches', [], config, controller.signal),
    { name: 'AbortError' })
  assert.equal(f.rt.board(f.root), null, 'a followup must not open a board after the late abort')
  assert.equal(f.inbox.length, 0)
  assert.deepEqual(f.starts, [])
})

test('a round replaced during the narrator preflight wins over a stale followup start', async t => {
  const narratorRoute = { provider: 'test', model: 'fast', reasoningEffort: 'low' }
  const config = { narrator: true, narratorRoute, rules: [] }
  const f = routeFixture(t, { config })
  const old = f.rt.start(f.root, 'Old round', [])
  const entered = Promise.withResolvers(), release = Promise.withResolvers()
  f.ctx.llm.resolveCallConfig = async route => { entered.resolve(); await release.promise; return route }
  const pending = f.rt.startConfigured(f.root, 'Stale objective', [], config)
  await entered.promise
  // While the preflight is in flight the user stops the round and opens a fresh one.
  f.rt.close(f.root, f.rt.board(f.root), { phase: 'stopped', posts: [] })
  const fresh = f.rt.start(f.root, 'Newer objective', [])
  assert.notEqual(fresh.board.id, old.board.id)
  release.resolve()
  await assert.rejects(pending, /The round changed while preparing the team/)
  assert.equal(f.rt.board(f.root).id, fresh.board.id, 'the new round stays the visible board')
  assert.equal(f.rt.board(f.root).objective, 'Newer objective')
  assert.equal(f.inbox.some(message => message.content[0].text.startsWith('Swarm objective: Stale')),
    false, 'the stale objective is not handed to the coordinator')
})

test('switching automatic staffing off during the narrator preflight stops a followup', async t => {
  const narratorRoute = { provider: 'test', model: 'fast', reasoningEffort: 'low' }
  const config = { narrator: true, narratorRoute, rules: [] }
  const f = routeFixture(t, { config })
  const entered = Promise.withResolvers(), release = Promise.withResolvers()
  f.ctx.llm.resolveCallConfig = async route => { entered.resolve(); await release.promise; return route }
  let enabled = true
  const pending = f.rt.startConfigured(f.root, 'No rule matches', [], config,
    new AbortController().signal, 'followup', () => enabled)
  await entered.promise
  enabled = false
  release.resolve()
  await assert.rejects(pending, /Automatic staffing has been turned off/)
  assert.equal(f.rt.board(f.root), null)
  assert.equal(f.inbox.length, 0)
})

test('a policy change during the narrator preflight is re-checked before a followup starts', async t => {
  const narratorRoute = { provider: 'test', model: 'fast', reasoningEffort: 'low' }
  const config = { narrator: true, narratorRoute, rules: [] }
  const f = routeFixture(t, { config })
  const entered = Promise.withResolvers(), release = Promise.withResolvers()
  f.ctx.llm.resolveCallConfig = async route => { entered.resolve(); await release.promise; return route }
  const pending = f.rt.startConfigured(f.root, 'No rule matches', [], config)
  await entered.promise
  f.setRawConfig({ ...f.getConfig(), blockedModels: ['test/base'] })
  release.resolve()
  await assert.rejects(pending, {
    message: 'Model test/base is blocked for this Whale Pod. Remove it from blockedModels or pick another model.',
  })
  assert.equal(f.rt.board(f.root), null)
  assert.equal(f.inbox.length, 0)
})

test('a followup with a configured narratorRoute still starts normally after the preflight', async t => {
  const narratorRoute = { provider: 'test', model: 'fast', reasoningEffort: 'low' }
  const config = { narrator: true, narratorRoute, rules: [] }
  const f = routeFixture(t, { config })
  const result = await f.rt.startConfigured(f.root, 'No rule matches', [], config)
  assert.equal(result.mode, 'followup')
  assert.equal(result.board.phase, 'active')
  const narrator = byName(result.board, 'assistant')
  assert.equal(narrator.role, 'narrator')
  assert.deepEqual(narrator.route, narratorRoute, 'the validated narrator route is kept on the member')
  assert.equal(f.inbox.length, 1)
  assert.match(f.inbox[0].content[0].text, /^Swarm objective: No rule matches/)
  assert.deepEqual(f.resolvedRoutes, [narratorRoute], 'the narrator route was preflighted once')
})

// ---- P2-6：catalog 只是 advisory，live adapter 的 resolveCallConfig 才是权威 ----

test('a model absent from the advisory catalog is accepted when the live adapter resolves it', async t => {
  const route = { provider: 'test', model: 'unlisted-preview', reasoningEffort: 'low' }
  const f = routeFixture(t)
  f.ctx.get = name => name === 'subagentModelSelection'
    ? { allowedRoutes: () => [route], defaultRoute: () => undefined } : undefined
  let catalogCalls = 0
  f.ctx.llm.listModels = async () => { catalogCalls++; return [{ id: 'base' }] }
  const config = { rules: [{ id: 'advisory', name: 'Advisory', keywords: ['api'], workers: [
    { name: 'api-worker', brief: 'Use the adapter-approved model', ...route },
  ] }] }
  const result = await f.rt.startConfigured(f.root, 'Fix API', [], config, new AbortController().signal, 'prompt')
  assert.equal(result.mode, 'propose')
  assert.equal(result.board.phase, 'active')
  assert.deepEqual(f.resolvedRoutes, [route], 'the live adapter call-config preflight is the authority')
  assert.equal(catalogCalls, 0, 'catalog membership is advisory and not consulted')
})
