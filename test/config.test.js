import assert from 'node:assert/strict'
import test from 'node:test'
import { openBoard, plan } from '../src/board.js'
import { LIMITS, looksLikeQuestion, normalizeConfig, resolveAutoAssignment } from '../src/config.js'

const worker = (name = 'alice', extra = {}) => ({ name, brief: `Task for ${name}`, provider: 'test', model: 'base', ...extra })
const rule = (id = 'api', extra = {}) => ({ id, name: id, enabled: true, match: 'any', keywords: ['api'], workers: [worker()], ...extra })

test('defaults, stable generated ids, trimming, keyword dedupe and optional fields normalize', () => {
  // normalizeConfig 缺省时 narrator 关闭（保护直接构造 runtime 的旧测试）；
  // 真实运行由 index.js Config schema 默认 true 开启。
  assert.deepEqual(normalizeConfig(), { quietMs: 30_000, autoAssign: true, narrator: false, blockedModels: [], maxWorkersPerRound: 8, rules: [] })
  const source = rule('  rule-1  ', { name: '  API work  ', keywords: [' API ', 'api', ' Docs '],
    workers: [worker('alice', { reasoningEffort: ' high ', group: ' devs ', cwd: ' D:\\work ', unknown: true })], unknown: true })
  const first = normalizeConfig({ quietMs: 0, autoAssign: true, rules: [source] })
  assert.equal(first.quietMs, 0)
  assert.equal(first.rules[0].id, 'rule-1')
  assert.equal(first.rules[0].name, 'API work')
  assert.deepEqual(first.rules[0].keywords, ['API', 'Docs'])
  assert.deepEqual(first.rules[0].workers[0], { name: 'alice', brief: 'Task for alice', provider: 'test', model: 'base',
    reasoningEffort: 'high', group: 'devs', cwd: 'D:\\work' })
  const generated = normalizeConfig({ rules: [{ ...rule('temporary'), id: undefined }] })
  assert.match(generated.rules[0].id, /^[0-9a-f-]{36}$/)
  assert.equal(normalizeConfig(generated).rules[0].id, generated.rules[0].id)
  assert.deepEqual(normalizeConfig({ quietMs: 1, autoAssign: false, rules: [], extra: 'discard' }),
    { quietMs: 1, autoAssign: false, narrator: false, blockedModels: [], maxWorkersPerRound: 8, rules: [] })
  assert.equal(normalizeConfig({ narrator: true }).narrator, true)
  assert.equal(normalizeConfig({ narrator: false }).narrator, false)
  assert.throws(() => normalizeConfig({ narrator: 'yes' }), /narrator must be a boolean/)
})

test('blockedModels trims both route segments, preserves model slashes and stays case-sensitive', () => {
  const config = normalizeConfig({ blockedModels: [
    '  gateway / moma/kimi-k3.1-pro  ',
    'test/base',
    'TEST/BASE',
  ] })
  assert.deepEqual(config.blockedModels, ['gateway/moma/kimi-k3.1-pro', 'test/base', 'TEST/BASE'])
  assert.doesNotThrow(() => normalizeConfig({ blockedModels: ['test/base'], rules: [rule('case', {
    workers: [worker('case-worker', { provider: 'TEST', model: 'BASE' })],
  })] }))
  assert.throws(() => normalizeConfig({ blockedModels: ['test/base'], rules: [rule()] }), {
    message: 'Invalid swarm configuration: rules[0].workers[0]: Model test/base is blocked for this Whale Pod. Remove it from blockedModels or pick another model.',
  })
  assert.throws(() => normalizeConfig({ blockedModels: ['gateway/moma/kimi-k3.1-pro'], rules: [rule('nested', {
    workers: [worker('nested-worker', { provider: 'gateway', model: 'moma/kimi-k3.1-pro' })],
  })] }), /Model gateway\/moma\/kimi-k3\.1-pro is blocked/)
})

test('blockedModels rejects malformed entries and enforces the 64-entry boundary', () => {
  for (const value of ['moma', 'moma/', '/kimi', '   ', ' / ', null]) {
    assert.throws(() => normalizeConfig({ blockedModels: ['test/base', 'test/fast', value] }), {
      message: 'Invalid swarm configuration: blockedModels[2] must be "provider/model".',
    })
  }
  const entries = Array.from({ length: LIMITS.blockedModels }, (_, index) => `test/model-${index}`)
  assert.deepEqual(normalizeConfig({ blockedModels: entries }).blockedModels, entries)
  assert.throws(() => normalizeConfig({ blockedModels: [...entries, 'test/overflow'] }), /blockedModels exceeds 64 entries/)
})

test('maxWorkersPerRound accepts only integers from 1 through 32', () => {
  assert.equal(normalizeConfig().maxWorkersPerRound, 8)
  for (const value of [1, 32]) assert.equal(normalizeConfig({ maxWorkersPerRound: value }).maxWorkersPerRound, value)
  for (const value of [0, 33, 1.5, Number.NaN, '8']) {
    assert.throws(() => normalizeConfig({ maxWorkersPerRound: value }), /maxWorkersPerRound must be an integer from 1 to 32/)
  }
})

test('any/all matching is case-insensitive and merges matching workers in rule order', () => {
  const config = { rules: [
    rule('api', { name: 'API', keywords: ['API', 'backend'], workers: [worker('api-worker', { model: 'fast', reasoningEffort: 'max' })] }),
    rule('docs', { name: 'Docs', match: 'all', keywords: ['WRITE', 'docs'], workers: [worker('doc-worker')] }),
    rule('disabled', { name: 'Disabled', enabled: false, keywords: ['api'], workers: [worker('off-worker')] }),
    rule('other', { name: 'Other', keywords: ['database'], workers: [worker('db-worker')] }),
  ] }
  const result = resolveAutoAssignment(config, 'Please WRITE the API docs')
  assert.equal(result.mode, 'auto')
  assert.deepEqual(result.rules.map(item => item.id), ['api', 'docs'])
  assert.deepEqual(result.workers.map(item => item.name), ['api-worker', 'doc-worker'])
  assert.deepEqual(result.workers[0].route, { provider: 'test', model: 'fast', reasoningEffort: 'max' })
  assert.equal(resolveAutoAssignment(config, 'write docs').mode, 'auto')
  assert.equal(resolveAutoAssignment(config, 'write guide').mode, 'followup')
  assert.equal(resolveAutoAssignment({ ...config, autoAssign: false }, 'API').mode, 'followup')
})

// 真机回归：`UE` 是 confluence/queue/value 的子串，`test` 是 latest 的子串。
// 子串匹配让「你没提交git和发 confluence 吗？」命中了前端规则，自动开出 5 个 max effort worker。
test('短拉丁关键词按词边界匹配，不再命中更长的英文单词', () => {
  const config = { rules: [rule('fe', { keywords: ['前端', 'UI', 'UE', 'UX', 'CSS'], workers: [worker('fe-worker')] })] }
  for (const text of ['你没提交git和发 confluence 吗？', 'the value is in the queue', 'issue tracker', 'build 通过了吗']) {
    assert.equal(resolveAutoAssignment(config, text).mode, 'followup', `${text} must not match a design keyword`)
  }
  // 真正的词仍要命中：两侧是空白/标点/中文都算边界。
  for (const text of ['改一下 UI', 'UE 需要重做', 'UI/UE 都不对', 'CSS 配色', '前端页面']) {
    assert.equal(resolveAutoAssignment(config, text).mode, 'auto', `${text} must still match`)
  }
  // 4 个字母的 test 同样不能命中 latest。
  const testing = { rules: [rule('t', { keywords: ['test'], workers: [worker('tester-x')] })] }
  assert.equal(resolveAutoAssignment(testing, 'latest build').mode, 'followup')
  assert.equal(resolveAutoAssignment(testing, 'run the test').mode, 'auto')
  // 长词保持子串语义：frontend-ui 仍命中 frontend。
  const fe = { rules: [rule('fe2', { keywords: ['frontend'], workers: [worker('fe-worker-2')] })] }
  assert.equal(resolveAutoAssignment(fe, 'frontend-ui 的间距').mode, 'auto')
})

// 0.9.73：自动路径与显式 /swarm 同一条匹配路径，问句不再降级；问句与陈述句一样按关键词匹配。
test('问句与普通任务同一路径，关键词命中时规则正常匹配', () => {
  const config = { rules: [rule('fe', { name: '前端', keywords: ['前端', '设置页'], workers: [worker('fe-worker')] })] }
  const question = '能让 M4 审视下研发控制台的前端内容吗'
  const explicit = '能不能把设置页重做一下？'
  const statement = '把前端页面的间距统一一下'

  // 旧路径（问句降级）已经移除：以「吗」结尾的问句仍正常命中规则。
  const fromQuestion = resolveAutoAssignment(config, question)
  assert.equal(fromQuestion.mode, 'auto', 'a 吗-question must match the rule instead of being downgraded')
  assert.deepEqual(fromQuestion.workers.map(item => item.name), ['fe-worker'], 'the question must carry the rule workers')
  assert.deepEqual(fromQuestion.rules.map(item => item.id), ['fe'], 'the question must report the matched rule')
  assert.deepEqual(fromQuestion.workers[0].route, { provider: 'test', model: 'base' }, 'the matched worker keeps its configured route')

  // 以问号结尾的显式问句同样命中。
  const fromExplicit = resolveAutoAssignment(config, explicit)
  assert.equal(fromExplicit.mode, 'auto', 'a ?-question must match the rule')
  assert.deepEqual(fromExplicit.workers.map(item => item.name), ['fe-worker'], 'the ?-question must carry the rule workers')
  assert.deepEqual(fromExplicit.rules.map(item => item.id), ['fe'], 'the ?-question must report the matched rule')

  // 陈述句与问句同一路径。
  const fromStatement = resolveAutoAssignment(config, statement)
  assert.equal(fromStatement.mode, 'auto', 'a statement must keep matching the rule')
  assert.deepEqual(fromStatement.workers.map(item => item.name), ['fe-worker'], 'the statement must carry the rule workers')

  // 旧调用方即使仍传 downgradeQuestions 选项，问句也不再被降级（问句与普通任务同一路径）。
  assert.equal(resolveAutoAssignment(config, question, { downgradeQuestions: true }).mode, 'auto',
    'legacy downgradeQuestions option must not downgrade a 吗-question')
  assert.equal(resolveAutoAssignment(config, explicit, { downgradeQuestions: true }).mode, 'auto',
    'legacy downgradeQuestions option must not downgrade a ?-question')

  // 不带规则关键词的问句同样没有命中，与普通陈述句一致，不因「是问句」被特殊降级。
  const unmatchedQuestion = resolveAutoAssignment(config, '今天天气怎么样？')
  assert.equal(unmatchedQuestion.mode, 'followup', 'a question without rule keywords is unmatched')
  assert.deepEqual(unmatchedQuestion.workers, [], 'an unmatched question proposes no workers')
  assert.deepEqual(unmatchedQuestion.rules, [], 'an unmatched question matches no rules')
  const unmatchedStatement = resolveAutoAssignment(config, '今天天气不错')
  assert.equal(unmatchedStatement.mode, 'followup', 'an unmatched statement takes the same path as an unmatched question')

  // autoAssign=false 时即使关键词命中也不自动匹配（协调者-only 路径）。
  const disabled = resolveAutoAssignment({ ...config, autoAssign: false }, question)
  assert.equal(disabled.mode, 'followup', 'autoAssign=false must not match rules even for a question')
  assert.deepEqual(disabled.workers, [], 'autoAssign=false must return no workers')

  assert.equal(looksLikeQuestion('这样行吗'), true)
  assert.equal(looksLikeQuestion('Is this done?'), true)
  assert.equal(looksLikeQuestion('修一下前端'), false)
})

test('configuration rejects duplicate ids, rule names and worker aliases globally', () => {
  assert.throws(() => normalizeConfig({ rules: [rule('same'), rule('same', { workers: [worker('other')] })] }), /duplicate rule id/)
  assert.throws(() => normalizeConfig({ rules: [rule('a', { name: 'Same' }), rule('b', { name: ' same ', workers: [worker('other')] })] }), /duplicate rule name/)
  assert.throws(() => normalizeConfig({ rules: [rule('a'), rule('b')] }), /duplicate worker name/)
  assert.throws(() => normalizeConfig({ rules: [rule('a', { workers: [worker('alice', { group: 'shared' })] }),
    rule('b', { workers: [worker('shared')] })] }), /group collides/)
})

test('configuration rejects empty briefs, invalid aliases/routes and incomplete rules', () => {
  for (const name of ['coordinator', 'lead', 'verifier-2', 'Alice', '-bad', 'a'.repeat(33)]) {
    assert.throws(() => normalizeConfig({ rules: [rule('a', { workers: [worker(name)] })] }), /Invalid swarm configuration/)
  }
  assert.throws(() => normalizeConfig({ rules: [rule('a', { workers: [worker('alice', { brief: '  ' })] })] }), /brief requires text/)
  for (const route of [{ provider: '' }, { model: '' }]) {
    assert.throws(() => normalizeConfig({ rules: [rule('a', { workers: [worker('alice', route)] })] }),
      /provider and model must either both be set or both be empty to inherit the coordinator/)
  }
  assert.doesNotThrow(() => normalizeConfig({ rules: [rule('a', {
    workers: [worker('alice', { provider: '', model: '' })],
  })] }))
  assert.throws(() => normalizeConfig({ rules: [rule('a', { match: 'some' })] }), /match must be any or all/)
  assert.throws(() => normalizeConfig({ rules: [rule('a', { keywords: [] })] }), /at least one keyword/)
  assert.throws(() => normalizeConfig({ rules: [rule('a', { keywords: [' '] })] }), /keywords\[0\] requires text/)
  assert.throws(() => normalizeConfig({ rules: [rule('a', { workers: [] })] }), /at least one worker/)
})

test('configuration enforces scalar, collection and serialized-size limits', () => {
  assert.throws(() => normalizeConfig({ quietMs: -1 }), /quietMs/)
  assert.throws(() => normalizeConfig({ quietMs: 1.5 }), /quietMs/)
  assert.throws(() => normalizeConfig({ quietMs: LIMITS.quietMs + 1 }), /quietMs/)
  assert.throws(() => normalizeConfig({ autoAssign: 'yes' }), /autoAssign/)
  assert.throws(() => normalizeConfig({ rules: Array(LIMITS.rules + 1).fill(null) }), /rules exceeds/)
  assert.throws(() => normalizeConfig({ rules: [rule('a', { keywords: Array.from({ length: LIMITS.keywords + 1 }, (_, i) => String(i)) })] }), /keywords exceeds/)
  assert.throws(() => normalizeConfig({ rules: [rule('a', { workers: Array.from({ length: LIMITS.workersPerRule + 1 }, (_, i) => worker('w' + i)) })] }), /workers exceeds/)
  assert.throws(() => normalizeConfig({ rules: [rule('a', { workers: [worker('alice', { brief: 'x'.repeat(LIMITS.brief + 1) })] })] }), /brief exceeds/)
  const rules = Array.from({ length: 4 }, (_, r) => rule('r' + r, {
    workers: Array.from({ length: 32 }, (_, w) => worker(`w-${r}-${w}`, { brief: 'x'.repeat(3000) })),
  }))
  assert.throws(() => normalizeConfig({ rules }), /serialized config exceeds/)
})

test('optional selection metadata survives round trips without changing keyword matching', () => {
  const config = normalizeConfig({ rules: [rule('guided', { taskTypes: [' frontend ', 'frontend', 'backend'],
    workers: [worker('frontend', { role: ' frontend ' })] })] })
  assert.deepEqual(config.rules[0].taskTypes, ['frontend', 'backend'])
  assert.equal(config.rules[0].workers[0].role, 'frontend')
  const cleaned = normalizeConfig(JSON.parse(JSON.stringify(config)))
  assert.deepEqual(cleaned, config)
  assert.deepEqual(resolveAutoAssignment(config, 'API').workers.map(worker => worker.name), ['frontend'])
  assert.equal(resolveAutoAssignment(config, 'frontend task only').mode, 'followup')
  const withoutMetadata = { ...config, rules: config.rules.map(rule => {
    const { taskTypes, ...rest } = rule
    return { ...rest, workers: rule.workers.map(worker => { const { role, ...workerRest } = worker; return workerRest }) }
  }) }
  assert.deepEqual(resolveAutoAssignment(withoutMetadata, 'API').workers.map(worker => worker.name), ['frontend'])
  assert.throws(() => normalizeConfig({ rules: [rule('bad', { taskTypes: 'frontend' })] }), /taskTypes must be an array/)
  assert.throws(() => normalizeConfig({ rules: [rule('bad', { taskTypes: [' '] })] }), /taskTypes\[0\] requires text/)
  assert.throws(() => normalizeConfig({ rules: [rule('bad', { taskTypes: ['x'.repeat(LIMITS.taskType + 1)] })] }), /taskTypes\[0\] exceeds/)
  assert.throws(() => normalizeConfig({ rules: [rule('bad', { workers: [worker('alice', { role: 1 })] })] }), /workers\[0\]\.role must be a string/)
  assert.throws(() => normalizeConfig({ rules: [rule('bad', { workers: [worker('alice', { role: 'x'.repeat(LIMITS.role + 1) })] })] }), /role exceeds/)
})

test('displayName is display-only, may be non-ASCII, and never replaces the alias', async () => {
  const { normalizeConfig } = await import('../src/config.js')
  const config = normalizeConfig({
    rules: [{
      id: 'rule-display', name: '显示名', match: 'any', keywords: ['展示'],
      workers: [
        { name: 'frontend', displayName: '  前端实现  ', brief: 'impl', provider: 'gateway', model: 'moma/kimi-k3.1-pro' },
        { name: 'docs', displayName: '文档\u0000发布', brief: 'docs', provider: 'gateway', model: 'moma/kimi-k3.1-pro' },
      ],
    }],
  })
  const [first, second] = config.rules[0].workers
  assert.equal(first.name, 'frontend', '协议标识仍是 ASCII alias')
  assert.equal(first.displayName, '前端实现')
  assert.equal(second.displayName, '文档 发布', '控制字符被替换为空格')
  // 只有显示名、没有合法 alias 时仍然被拒绝：显示名不能当标识用
  assert.throws(() => normalizeConfig({ rules: [{ id: 'r', name: 'n', keywords: ['k'], workers: [{ name: '小鲸', brief: 'b', provider: 'gateway', model: 'moma/kimi-k3.1-pro' }] }] }), /name|alias/i)
  // 超长显示名被拒绝
  assert.throws(() => normalizeConfig({ rules: [{ id: 'r2', name: 'n', keywords: ['k'], workers: [{ name: 'ok', displayName: 'x'.repeat(25), brief: 'b', provider: 'gateway', model: 'moma/kimi-k3.1-pro' }] }] }), /displayName/i)
})

test('auto assignment carries displayName into the board plan (0.7.1 root-cause fix)', () => {
  const config = normalizeConfig({
    rules: [{
      id: 'rule-names', name: 'names', match: 'any', keywords: ['展示'],
      workers: [
        { name: 'frontend', displayName: '前端实现', brief: 'impl', provider: 'gateway', model: 'moma/kimi-k3.1-pro' },
        { name: 'docs', brief: 'docs', provider: 'gateway', model: 'moma/kimi-k3.1-pro' },
      ],
    }],
  })
  const assignment = resolveAutoAssignment(config, '看看展示效果')
  assert.equal(assignment.mode, 'auto')
  // 显示名必须随自动建队进入 plan()，否则规则建队的成员永远只剩 @别名。
  assert.equal(assignment.workers[0].displayName, '前端实现')
  assert.equal('displayName' in assignment.workers[1], false, '没有显示名的成员不会伪造一个空字段')
})

// 0.9.72：角色默认模型/推理强度配置。旧配置缺这三个字段时规范化结果必须完全不变；
// 只有显式设置了路由才会出现在 normalized config 里。
test('role default routes normalize, trim and omit unset forms without touching old configs', () => {
  const legacy = normalizeConfig({ rules: [rule()] })
  for (const field of ['narratorRoute', 'verifierRoute', 'auditorRoute']) {
    assert.equal(field in legacy, false, '旧配置不应被默认路由字段污染')
    assert.equal(field in normalizeConfig(), false)
  }
  const config = normalizeConfig({
    narratorRoute: { provider: ' test ', model: ' fast ', reasoningEffort: ' high ' },
    verifierRoute: { provider: 'test', model: 'base', reasoningEffort: '   ' },
    auditorRoute: { provider: 'test', model: 'base', reasoningEffort: 'low' },
  })
  assert.deepEqual(config.narratorRoute, { provider: 'test', model: 'fast', reasoningEffort: 'high' })
  assert.deepEqual(config.verifierRoute, { provider: 'test', model: 'base' }, '空白 effort 视为未设置')
  assert.deepEqual(config.auditorRoute, { provider: 'test', model: 'base', reasoningEffort: 'low' })
  assert.deepEqual(normalizeConfig(JSON.parse(JSON.stringify(config))), config, '规范化结果可无损往返')

  for (const value of [undefined, null, '', {}, { provider: '', model: '' },
    { provider: '  ', model: '\t', reasoningEffort: '  ' }]) {
    const normalized = normalizeConfig({ narratorRoute: value, verifierRoute: value, auditorRoute: value })
    for (const field of ['narratorRoute', 'verifierRoute', 'auditorRoute']) {
      assert.equal(field in normalized, false, `${field} 未设置/空值必须从 normalized config 省略`)
    }
  }
})

test('role default routes require provider+model pairs, explicit effort dependency and limits', () => {
  for (const [field, value] of [
    ['narratorRoute', { provider: 'test' }],
    ['verifierRoute', { model: 'fast' }],
    ['auditorRoute', { provider: 'test', model: '' }],
  ]) {
    assert.throws(() => normalizeConfig({ [field]: value }),
      new RegExp(`${field}: provider and model must either both be set or both be empty`))
  }
  assert.throws(() => normalizeConfig({ narratorRoute: { reasoningEffort: 'high' } }),
    /narratorRoute\.reasoningEffort requires an explicit provider and model/)
  assert.doesNotThrow(() => normalizeConfig({ verifierRoute: { provider: 'test', model: 'fast', reasoningEffort: 'high' } }),
    '完整路由不应抛错')
  assert.throws(() => normalizeConfig({ auditorRoute: { provider: 'test', model: 'fast', reasoningEffort: 7 } }),
    /auditorRoute\.reasoningEffort must be a string/)
  for (const bad of [42, true, ['test', 'fast'], 'yes']) {
    assert.throws(() => normalizeConfig({ narratorRoute: bad }),
      /narratorRoute must be an object with provider, model and optional reasoningEffort/)
  }
  for (const field of ['narratorRoute', 'verifierRoute', 'auditorRoute']) {
    assert.throws(() => normalizeConfig({ [field]: { provider: 'p'.repeat(LIMITS.provider + 1), model: 'm' } }),
      new RegExp(`${field}\\.provider exceeds ${LIMITS.provider} characters`))
    assert.throws(() => normalizeConfig({ [field]: { provider: 'p', model: 'm'.repeat(LIMITS.model + 1) } }),
      new RegExp(`${field}\\.model exceeds ${LIMITS.model} characters`))
    assert.throws(() => normalizeConfig({ [field]: { provider: 'p', model: 'm',
      reasoningEffort: 'e'.repeat(LIMITS.reasoningEffort + 1) } }),
      new RegExp(`${field}\\.reasoningEffort exceeds ${LIMITS.reasoningEffort} characters`))
  }
})

test('role default routes are rejected when blocked and the error names the field path', () => {
  for (const field of ['narratorRoute', 'verifierRoute', 'auditorRoute']) {
    assert.throws(() => normalizeConfig({ blockedModels: ['test/base'], [field]: { provider: 'test', model: 'base' } }), {
      message: `Invalid swarm configuration: ${field}: Model test/base is blocked for this Whale Pod. Remove it from blockedModels or pick another model.`,
    })
    // 黑名单区分大小写：大小写不同不算命中。
    assert.deepEqual(normalizeConfig({ blockedModels: ['TEST/BASE'], [field]: { provider: 'test', model: 'base' } })[field],
      { provider: 'test', model: 'base' })
  }
})

// 1.0.3（评审 P2-9a）：resolveAutoAssignment() 映射规则 worker 时必须保留 role。
// 丢掉它会让 runtime 的 auditor 判定（`assignment.workers.some(w => w.role === 'auditor')`）
// 恒为 false：auditorRoute 不被预检，规则里的 auditor 候选到协调者手里也退回普通 worker。
test('rule candidates keep role: auditor survives resolveAutoAssignment and is planned as an auditor', () => {
  const config = normalizeConfig({
    auditorRoute: { provider: 'test', model: 'fast' },
    rules: [{
      id: 'release', name: '发布', keywords: ['发布'],
      workers: [
        { name: 'audit-a', role: 'auditor', brief: '审计发布结果', provider: 'test', model: 'fast' },
        { name: 'impl-a', brief: '实现发布改动' },
      ],
    }],
  })
  const assignment = resolveAutoAssignment(config, '准备发布')
  assert.equal(assignment.mode, 'auto')
  assert.deepEqual(assignment.workers.map(worker => worker.name), ['audit-a', 'impl-a'])
  assert.equal(assignment.workers[0].role, 'auditor', '规则 auditor 的 role 必须随候选名单带出')
  assert.equal('role' in assignment.workers[1], false, '未配置 role 的候选不伪造 role 字段')
  assert.equal(assignment.workers[0].brief, '审计发布结果')
  assert.deepEqual(assignment.workers[0].route, { provider: 'test', model: 'fast' })
  assert.equal(assignment.workers[0].displayName, undefined)

  // 候选原样交给 plan()：auditor 不配 verifier，也不被降级为普通 worker。
  const root = { id: 'root-r', model: { current: () => ({ provider: 'test', model: 'base' }) } }
  const delta = plan(openBoard(root, '发布'), { workers: assignment.workers }, undefined, 'inherited',
    { auditorRoute: config.auditorRoute })
  const auditor = delta.add.find(member => member.name === 'audit-a')
  const implWorker = delta.add.find(member => member.name === 'impl-a')
  assert.equal(auditor.role, 'auditor')
  assert.equal(auditor.reviewer, 'coordinator', 'auditor 不需要 verifier 签收')
  assert.deepEqual(auditor.route, { provider: 'test', model: 'fast' })
  assert.equal(implWorker.role, 'worker')
  assert.equal(implWorker.reviewer, 'verifier')
  // 规则映射但未声明 role 的旧配置保持候选形状不变（无 role 键）。
  const legacy = resolveAutoAssignment({ rules: [rule('legacy')] }, 'API')
  assert.equal(legacy.mode, 'auto')
  assert.equal('role' in legacy.workers[0], false)
  // 自定义角色标签（如 frontend / debugger）是配置里的 UI 分类，不是 board 成员角色：
  // 沿用既有行为不透传，否则协调者把候选交给 plan() 会被 "worker role must be worker or auditor" 拒绝。
  const labelled = resolveAutoAssignment({ rules: [rule('label', { workers: [worker('fe', { role: 'frontend' })] })] }, 'API')
  assert.equal(labelled.mode, 'auto')
  assert.equal('role' in labelled.workers[0], false)
  // 显式的 board 角色 worker 原样保留。
  const explicitWorker = resolveAutoAssignment({ rules: [rule('w', { workers: [worker('w1', { role: 'worker' })] })] }, 'API')
  assert.equal(explicitWorker.workers[0].role, 'worker')
})

