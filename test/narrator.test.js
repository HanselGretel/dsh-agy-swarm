// 0.9.70 阶段 2 的纯函数与声明层测试：解读助理的只读 preset、增量播报语义与协议保留名。
// 运行时行为（自动加入、finish 不被阻塞、启动失败暂停）在 test/runtime.test.js；
// 工具可见性与 guard 在 test/tool-visibility.test.js；客户端渲染在 test/client.test.mjs。
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { parse } from 'yaml'
import { narratorMember, openBoard, projection } from '../src/board.js'
import { canResume, pendingForMember } from '../src/delivery.js'
import { boardAt } from '../src/facts.js'
import { isValidAlias } from '../src/alias.js'

const root = { id: 'root-a', model: { current: () => ({ provider: 'test', model: 'base' }) } }

test('narratorMember 走 memberSchema：role=narrator、固定名 assistant、无验收义务', () => {
  const member = narratorMember()
  assert.equal(member.name, 'assistant')
  assert.equal(member.role, 'narrator')
  assert.equal(member.displayName, '解读助理')
  assert.equal(member.state, 'waiting')
  assert.equal(member.cursor, 0)
  assert.equal(member.report, 0)
  assert.equal(member.verdict, 'pending')
  assert.equal('reviewer' in member, false)
  assert.equal('briefNo' in member, false)
  // 整个成员能过 wire view（zod 校验），旧字段不被剥掉
  const parsed = projection.wire.viewSchema.safeParse({ ...openBoard(root, 'x'), members: [member] })
  assert.equal(parsed.success, true)
})

test('assistant 是保留别名：不能被派成执行者', () => {
  assert.equal(isValidAlias('assistant'), false)
  assert.equal(isValidAlias('interpreter'), true)
})

// 0.9.72：配置了 narratorRoute 时解读助理成员带显式路由；留空保持无路由。
test('narratorMember 可携带配置的显式路由，留空时保持旧形状', () => {
  const routed = narratorMember({ provider: 'test', model: 'fast', reasoningEffort: 'high' })
  assert.deepEqual(routed.route, { provider: 'test', model: 'fast', reasoningEffort: 'high' })
  assert.equal(routed.routeOrigin, 'explicit')
  assert.equal(routed.role, 'narrator')
  assert.equal(routed.name, 'assistant')
  const parsed = projection.wire.viewSchema.safeParse({ ...openBoard(root, 'x'), members: [routed] })
  assert.equal(parsed.success, true, '带路由的 narrator 成员仍通过 wire schema')
  const plain = narratorMember()
  assert.equal('route' in plain, false)
  assert.equal('routeOrigin' in plain, false)
})

test('pendingForMember 对 narrator：触发帖语义与合批消费', () => {
  const narrator = { name: 'assistant', role: 'narrator', state: 'waiting', cursor: 0 }
  const post = (no, kind, to = [], text = kind) => ({ no, at: '', from: 'x', to, kind, text })
  const board = members => ({ id: 'b', phase: 'active', title: 't', objective: 'o',
    members: [narrator, ...members], posts: [
      post(1, 'goal', ['coordinator']),
      post(2, 'post', [], '闲聊'),
      post(3, 'brief', ['worker-1']),
      post(4, 'post', [], '中间普通帖'),
      post(5, 'report', ['verifier']),
      post(6, 'post', [], '末尾普通帖'),
    ] })

  // 只有普通帖（cursor 之前无触发帖）：不唤醒
  const onlyChatter = { ...board([]), posts: board([]).posts.filter(p => p.kind !== 'goal') }
  onlyChatter.posts = [post(1, 'post', [], 'a'), post(2, 'post', [], 'b')]
  assert.deepEqual(pendingForMember(onlyChatter, narrator), [])

  // report 触发：cursor 之后直到最后一个触发帖的全部帖子（含中间普通帖），goal 也在首批里
  const pending = pendingForMember(board([]), narrator)
  assert.deepEqual(pending.map(p => p.no), [1, 2, 3, 4, 5], '批次包含 goal、普通帖并止于最后一个触发帖')
  // 末尾普通帖不在批次里：它晚于最后一个触发帖
  assert.equal(pending.some(p => p.no === 6), false)

  // cursor 推进到末帖后：没有新触发帖就为空
  const caughtUp = { ...narrator, cursor: 5 }
  assert.deepEqual(pendingForMember(board([]), caughtUp), [])
  const caughtUpAll = { ...narrator, cursor: 6 }
  assert.deepEqual(pendingForMember(board([]), caughtUpAll), [])

  // 显式 @assistant 是触发帖
  const mention = { ...board([]), posts: [post(1, 'goal', ['coordinator']), post(2, 'post', ['assistant'], '@assistant 讲讲')] }
  assert.deepEqual(pendingForMember(mention, narrator).map(p => p.no), [1, 2])

  // 退休提示（notice + Retired @）是触发帖
  const retire = { ...board([]), posts: [post(1, 'goal', ['coordinator']),
    { no: 2, at: '', from: 'coordinator', to: [], kind: 'notice', text: 'Retired @worker-1' }] }
  assert.deepEqual(pendingForMember(retire, narrator).map(p => p.no), [1, 2])

  // monitor 与 killed 语义保持原样
  assert.deepEqual(pendingForMember(board([]), { ...narrator, state: 'killed' }), [])
})

test('canResume 允许 narrator：暂停或等待的解读助理可恢复', () => {
  const board = { phase: 'active' }
  assert.equal(canResume(board, { role: 'narrator', state: 'paused' }, []), true)
  assert.equal(canResume(board, { role: 'narrator', state: 'waiting' }, [{ no: 2 }]), true)
  assert.equal(canResume(board, { role: 'narrator', state: 'working' }, []), false)
})

test('boardAt 回放不丢 narrator：它没有编号简报也不会被过滤', () => {
  const base = openBoard(root, 'Replay the narrator')
  base.members.push(narratorMember())
  base.posts.push({ no: base.posts.length + 1, at: '', from: 'coordinator', to: ['assistant'], kind: 'post', text: 'hi' })
  const atFirst = boardAt(base, 2)
  const narrator = atFirst.members.find(member => member.role === 'narrator')
  assert.ok(narrator, '回放帧里仍有解读助理')
  assert.equal(narrator.name, 'assistant')
})

test('cordis.patch.yml 声明只读 whale-assistant preset：只挂 persona，不带任何工具插件', async () => {
  const raw = await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
  const rows = parse(raw)
  assert.ok(Array.isArray(rows) && rows.length >= 1)
  const insert = rows[0].insert
  assert.ok(Array.isArray(insert) && insert.length >= 2, '同一 insert 列表里有插件与 preset 两行')
  const plugin = insert.find(row => row.id === 'agy-swarm')
  assert.equal(plugin.name, '@tigaly/dsh-whale-pod')
  assert.equal(plugin.config.narrator, true, '补丁配置默认开启解读助理')

  const preset = insert.find(row => row.id === 'preset-whale-assistant')
  assert.ok(preset, 'preset 声明存在')
  assert.equal(preset.name, '@deepseek-ai/dsh-agent-preset')
  assert.equal(preset.config.id, 'whale-assistant')
  assert.equal(typeof preset.config.order, 'number')
  const plugins = preset.config.plugins
  assert.equal(plugins.length, 1, '只挂一个插件')
  assert.equal(plugins[0].id, 'persona')
  assert.equal(plugins[0].name, '@deepseek-ai/dsh-persona')
  assert.equal(plugins[0].config.complete, true, 'persona 覆盖完整系统提示')
  assert.equal(plugins[0].config.includeRuntimeContext, false, '不注入运行时上下文')
  assert.match(plugins[0].config.prefix, /只读解读助理|swarm_board/)
  assert.match(plugins[0].config.prefix, /讨论板上未记录，无法判断/)
  // 硬只读：preset 里绝不许出现任何文件/命令/委派类插件
  const forbidden = /bash|shell|fs|file|terminal|tool|subagent|delegate|worktree|mcp|web|search/i
  for (const entry of plugins) {
    assert.doesNotMatch(`${entry.id} ${entry.name}`, forbidden, `preset 不得携带工具插件：${entry.id}`)
  }
  // 声明的其它行都不是工具插件宿主
  for (const row of insert.filter(row => row !== preset && row !== plugin)) {
    assert.doesNotMatch(String(row.name), forbidden, `意外行：${row.id}`)
  }
})
