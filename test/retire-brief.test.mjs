// 1.0.3（评审 P2-3b）：retire() 为退员验收员生成的替补 brief 必须保留原 plan() 注入的可执行
// 验收项与 verification/residualRisk 约束。否则替补验收员只拿到一句「接管」，手里没有任何
// 可执行验收标准，只能凭自由文本自由发挥或直接放水签收。
import assert from 'node:assert/strict'
import test from 'node:test'
import { EVENT, byName, openBoard, plan, projection, report, retire, revise } from '../src/board.js'

const root = { id: 'root-a', model: { current: () => ({ provider: 'test', model: 'base' }) } }

function journal() {
  let seq = 0
  let state = projection.init({ id: root.id }, 0)
  const board = openBoard(root, 'Replacement verifier handoff')
  function append(delta) {
    const event = { seq: seq++, type: EVENT, ignorable: true, data: {
      version: 1, rootId: root.id, boardId: board.id, ...delta } }
    state = projection.apply(state, event)
    return state.board
  }
  append({ open: board })
  return { get board() { return state.board }, append }
}

const acceptanceA = { command: 'node tools/a.mjs', expect: 'gap: 17' }
const acceptanceB = { command: 'node tools/b.mjs', expect: '"ok": true' }

test('retire(): 替补 brief 带上接手 worker 的 acceptance 命令与 verification/residualRisk 约束', () => {
  const j = journal()
  j.append(plan(j.board, { workers: [
    { name: 'fix-1', brief: 'Check package 1', acceptance: [acceptanceA] },
    { name: 'fix-2', brief: 'Check package 2', acceptance: [acceptanceB] },
  ] }))
  // 先交付 fix-1 的报告，确保退员时既生成替补 brief，也保留待审提醒。
  const fix1 = byName(j.board, 'fix-1')
  j.append({ update: [{ id: fix1.id, cursor: fix1.briefNo }] })
  j.append(report(j.board, byName(j.board, 'fix-1'), 'delivered', fix1.briefNo))
  const before = j.board
  const postsBefore = before.posts.length
  const originalPosts = before.posts.map(post => ({ no: post.no, text: post.text }))
  const verifier = byName(j.board, 'verifier')

  const delta = retire(before, verifier)
  const fact = delta.posts[0].fact
  assert.equal(fact.type, 'retire')
  const replacement = delta.add[0]
  assert.equal(replacement.role, 'verifier')
  assert.equal(replacement.name, fact.nextReviewer)
  assert.deepEqual(fact.workers, before.members.filter(m => m.role === 'worker').map(m => m.id))
  assert.equal(fact.voidedReport, undefined, '退的是验收员，不是带悬空报告的 worker')

  const brief = replacement.brief
  // 既有公开语义保留：仍以接管范围开头，仍点名接管对象。
  assert.ok(brief.startsWith('Take over independent verification for @fix-1, @fix-2.'),
    'brief 仍保留接管的公开开头')
  // 原 plan() 注入的可执行验收项按 worker 逐条带回来，格式与 plan() 的验收者简报一致。
  assert.match(brief, /Run exactly these declared acceptance commands and compare their actual output/)
  assert.match(brief, /@fix-1: `node tools\/a\.mjs` → `gap: 17`/)
  assert.match(brief, /@fix-2: `node tools\/b\.mjs` → `"ok": true`/)
  assert.match(brief, /If one cannot run, say why instead of inventing a substitute check/)
  // 关键约束：逐条 verification + pass 必须至少一条 confirmed + residual risk。
  assert.match(brief, /verification array \(claim, method, observed, outcome\)/)
  assert.match(brief, /a pass needs at least one confirmed entry/)
  assert.match(brief, /residual risk you did not cover/)
  assert.match(brief, /not by redoing the work/)
  assert.doesNotMatch(brief, /exercise the stated acceptance criteria/, '旧的完整重做文案不得回流')

  // brief 帖子与 member.brief 一致，替补验收员实际收到的就是这份标准。
  const briefPost = delta.posts.find(post => post.fact?.type === 'brief')
  assert.equal(briefPost.kind, 'brief')
  assert.equal(briefPost.text, brief)
  assert.equal(briefPost.fact.brief, brief)
  assert.equal(briefPost.fact.memberId, replacement.id)
  assert.deepEqual(briefPost.to, [replacement.name])
  // 待审报告提醒保持不变，同样发给替补。
  const reminder = delta.posts.find(post => post.kind === 'post')
  assert.ok(reminder, 'pending report 提醒仍会发出')
  assert.match(reminder.text, new RegExp(`Review @fix-1 report #\\d+\\.`))
  assert.deepEqual(reminder.to, [replacement.name])

  // 原有帖号与文本不变：退员通知紧随其后，brief 再下一条，没有额外插帖。
  const after = j.append(delta)
  assert.equal(after.posts.length, postsBefore + delta.posts.length)
  for (const original of originalPosts) {
    assert.equal(after.posts[original.no - 1].text, original.text, `既有帖 #${original.no} 不得被改写`)
  }
  assert.equal(delta.posts[0].kind, 'notice')
  assert.equal(after.posts[postsBefore].text, 'Retired @verifier')
  const applied = byName(after, replacement.name)
  assert.equal(applied.brief, brief, '回放后替补成员的 brief 保留完整内容')
  assert.equal(applied.displayName, verifier.displayName)
  assert.equal(applied.routeOrigin, verifier.routeOrigin)

  // 接手 worker 的 acceptance 原样保留，且 reviewer 指向替补。
  assert.deepEqual(byName(after, 'fix-1').acceptance, [acceptanceA])
  assert.equal(byName(after, 'fix-1').reviewer, replacement.name)
  assert.equal(byName(after, 'fix-2').reviewer, replacement.name)
})

test('retire(): 替补拿到的是 worker 当前（revise 之后）的验收项，不是首版旧命令', () => {
  const j = journal()
  j.append(plan(j.board, { workers: [{ name: 'fix-1', brief: 'First pass', acceptance: [acceptanceA] }] }))
  j.append(revise(j.board, 'coordinator', byName(j.board, 'fix-1'), 'Second pass', undefined, {
    acceptance: [{ command: 'node tools/b.mjs', expect: 'gap: 0' }],
  }))
  assert.deepEqual(byName(j.board, 'fix-1').acceptance, [{ command: 'node tools/b.mjs', expect: 'gap: 0' }])

  const delta = retire(j.board, byName(j.board, 'verifier'))
  const brief = delta.add[0].brief
  assert.match(brief, /@fix-1: `node tools\/b\.mjs` → `gap: 0`/, '带的是当前生效的验收项')
  assert.doesNotMatch(brief, /node tools\/a\.mjs/, '已被改判作废的旧命令不得再交给替补')
})

test('retire(): worker 没有声明 acceptance 时替补 brief 保持原文不变', () => {
  const j = journal()
  j.append(plan(j.board, { workers: [{ name: 'fix-1', brief: 'Check package 0' }] }))
  const delta = retire(j.board, byName(j.board, 'verifier'))
  const replacement = delta.add[0]
  assert.equal(replacement.brief, 'Take over independent verification for @fix-1.',
    '没有可执行验收项时保持既有公开 brief 文本（与 verifier-brief.test.mjs 锁定的契约一致）')
  assert.equal(delta.posts.find(post => post.fact?.type === 'brief').text, replacement.brief)
  assert.equal(delta.posts.length, 2, '退员通知 + 替补 brief，不多插帖子')
})
