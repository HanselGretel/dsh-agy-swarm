// 1.0.3（评审 P2-9a）：resolveAutoAssignment() 原先丢掉规则 worker 的 role，导致 runtime 里
// 「const routes ... assignment.workers.some(worker => worker.role === 'auditor')」恒为 false：
// 规则里的 auditor 候选不会触发 auditorRoute 的路由预检（未授权/不可用的配置路由要到开板后
// 才暴露）。本文件用真实 SwarmRuntime.startConfigured 与内存 fixture 验证：
// ① role 随候选名单带出；② 有 auditor 候选时 auditorRoute 进入预检；③ 无 auditor 候选时不预检；
// ④ 未授权的 auditorRoute 在开板前被拒、不留活动板。
import assert from 'node:assert/strict'
import test from 'node:test'
import { projection } from '../src/board.js'
import { normalizeConfig, resolveAutoAssignment } from '../src/config.js'
import { SwarmRuntime } from '../src/runtime.js'

function routeFixture(t, options = {}) {
  const coordinatorRoute = { provider: 'test', model: 'base', reasoningEffort: 'max' }
  const session = { header: { id: 'root' } }
  const inbox = []
  const root = { id: 'root', session, status: 'idle', model: { current: () => coordinatorRoute },
    steer() {}, followup: message => inbox.push(message) }
  const starts = [], resolvedRoutes = []
  let seq = 0
  let state = projection.init(session.header, 0)
  state = projection.apply(state, { seq: seq++, type: 'subagent/model-selection-policy', data: {
    allowedModels: [{ provider: 'test', model: 'base' }, { provider: 'test', model: 'fast' }],
  } })
  const ctx = {
    agents: { list: () => [root], get: id => id === 'root' ? root : undefined },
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
        starts.push(spec.label)
        return { childId: spec.childId, result: Promise.resolve({ stopReason: 'completed' }), dispose: async () => {} }
      },
      async sendMessage() { return 'accepted' },
      interrupt() {},
    },
  }
  const append = (_, type, data) => {
    state = projection.apply(state, { seq: seq++, type, ignorable: true, data: structuredClone(data) })
  }
  const currentConfig = normalizeConfig(options.config ?? {})
  const rt = new SwarmRuntime(ctx, { stateOf: () => state }, 60_000, append, () => currentConfig)
  t.after(() => rt.dispose())
  return { rt, root, starts, resolvedRoutes, inbox }
}

const auditorRoute = { provider: 'test', model: 'fast', reasoningEffort: 'low' }
const ruleWith = workers => [{ id: 'release', name: 'Release', keywords: ['发布'], workers }]

// 规则候选本身不显式带 route：唯一的预检来源只能是配置的 auditorRoute。
const auditorCandidate = { name: 'audit-a', role: 'auditor', brief: '审计发布结果', provider: '', model: '' }
const plainCandidate = { name: 'impl-a', brief: '实现发布改动', provider: '', model: '' }

test('resolveAutoAssignment keeps role for rule candidates before any runtime preflight', () => {
  const config = normalizeConfig({ auditorRoute, rules: ruleWith([auditorCandidate, plainCandidate]) })
  const assignment = resolveAutoAssignment(config, '准备发布')
  assert.equal(assignment.mode, 'auto')
  assert.equal(assignment.workers.find(worker => worker.name === 'audit-a').role, 'auditor')
  assert.equal('role' in assignment.workers.find(worker => worker.name === 'impl-a'), false)
})

test('startConfigured preflights auditorRoute when a matched rule proposes a role: auditor worker', async t => {
  const config = { auditorRoute, rules: ruleWith([auditorCandidate]) }
  const f = routeFixture(t, { config })
  const result = await f.rt.startConfigured(f.root, '准备发布', [], config)
  assert.equal(result.mode, 'propose')
  assert.ok(f.resolvedRoutes.some(route => JSON.stringify(route) === JSON.stringify(auditorRoute)),
    '规则 auditor 候选让配置的 auditorRoute 在开板前进入路由预检')
  assert.equal(result.board.members.some(member => member.role === 'auditor'), false, '规则命中只提案、不自动建队')
  assert.deepEqual(f.starts, [], '预检不激活任何子会话')
  const proposal = result.board.posts.find(post => post.from === 'coordinator' && post.kind === 'post')
  assert.match(proposal.text, /@audit-a/, '候选名单里仍能看到 auditor 候选')
})

test('startConfigured does not preflight auditorRoute without an auditor candidate (control)', async t => {
  const config = { auditorRoute, rules: ruleWith([plainCandidate]) }
  const f = routeFixture(t, { config })
  const result = await f.rt.startConfigured(f.root, '准备发布', [], config)
  assert.equal(result.mode, 'propose')
  assert.equal(f.resolvedRoutes.some(route => JSON.stringify(route) === JSON.stringify(auditorRoute)), false,
    '没有 auditor 候选时 auditorRoute 不进入预检（证明上面的预检确实由 role 驱动）')
})

test('an unauthorized auditorRoute rejects a rule-proposed auditor before opening a board', async t => {
  const unauthorized = { provider: 'test', model: 'foreign' }
  const config = { auditorRoute: unauthorized, rules: ruleWith([auditorCandidate]) }
  const f = routeFixture(t, { config })
  await assert.rejects(f.rt.startConfigured(f.root, '准备发布', [], config), /test\/foreign/,
    '规则 auditor 候选必须让未授权的 auditorRoute 被宿主允许列表拦下')
  assert.equal(f.rt.board(f.root), null, '未授权的 auditorRoute 在开板前就被拒绝，不留活动板/失败公告板')
  assert.deepEqual(f.starts, [], '未授权的路由不会被用来启动任何子会话')
})
