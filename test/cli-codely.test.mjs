import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { buildCodelyInvocation, createCodelyExecutor, parseCodelyEnvelope, probeCodely } from '../src/cli-codely.js'
import { assertCatalogSelection, listCliModels, parseCliCatalog } from '../src/cli-catalog.js'
import { normalizeMemberRoute, parseCliResult } from '../src/cli-mock.js'
import { normalizeConfig } from '../src/config.js'

const request = { role: 'worker', prompt: 'read the sample', allowCodelyToolPolicy: true }
const env = { WHALE_CODELY_BIN: process.execPath }
const report = { type: 'report', brief: 4, evidence: 'Checked the sample' }
const finalText = JSON.stringify(report)
const output = JSON.stringify({ response: finalText, stats: {} })
const efforts = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max']
const catalog = 'private header\n○ ignore\n\x1b[32mAvailable Models (5):\x1b[0m\r\n\n' +
  ' ○ codely-air\n ● \x1b[33mcodely-core\x1b[0m (current)\n ○ codely-air\n ○ --invalid\n ○ https://private\n○ unrelated'

function temporary(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'whale codely 中文-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  return cwd
}

function simulated(script, options = {}) {
  return createCodelyExecutor({ env, timeoutMs: 4000, spawnImpl(bin, args, opts) {
    return spawn(bin, ['-e', script, output], opts)
  }, ...options })
}

test('Codely probe requires an executable file, honors a broken override and hides missing paths', async t => {
  const dir = temporary(t)
  const bin = join(dir, process.platform === 'win32' ? 'codely.exe' : 'codely')
  writeFileSync(bin, '', { mode: 0o700 })
  assert.deepEqual(probeCodely({ PATH: dir }), { path: bin, id: 'codely', available: true, mock: false, reason: '' })
  for (const override of [dir, bin + '-missing']) {
    const source = { PATH: dir, WHALE_CODELY_BIN: override }
    assert.equal(probeCodely(source).available, false)
    await assert.rejects(createCodelyExecutor({ env: source }).invoke(request),
      error => error.message.includes('WHALE_CODELY_BIN') && !error.message.includes(dir))
  }
})

test('Codely requires its own confirmation, pins strict paths and only lets workers request file edits', () => {
  for (const policy of [{ allowCodelyToolPolicy: false, allowUnsandboxedGrok: true }, { permission: 'danger-full-access' },
    { permission: 'off' }, { allowCodelyToolPolicy: 'yes' }]) {
    assert.throws(() => buildCodelyInvocation({ ...request, ...policy }), /permission|allowCodelyToolPolicy/)
  }
  for (const permission of ['read-only', 'workspace-write', undefined]) {
    for (const role of ['worker', 'verifier', 'auditor']) {
      const edit = role === 'worker' && permission !== 'read-only'
      const { args } = buildCodelyInvocation({ ...request, role, permission })
      assert.deepEqual(args.slice(0, 9), ['--output-format', 'json', '--sandbox', '--path-policy', 'strict',
        '--collaboration-mode', edit ? 'default' : 'ask', '--approval-mode', edit ? 'auto_edit' : 'default'])
      for (const flag of ['--no-upm', '--no-agents', '--no-auto-edit-memory', '--no-telemetry', '--disable-next-speaker-check']) {
        assert.ok(args.includes(flag))
      }
      const excluded = args[args.indexOf('--exclude-tools') + 1].split(',')
      for (const tool of ['read_session_history', 'compact_history_read', 'web_fetch', 'task', 'run_shell_command', 'job_create']) {
        assert.ok(excluded.includes(tool))
      }
      assert.equal(excluded.includes('write_file'), !edit)
      assert.equal(excluded.includes('replace'), !edit)
      for (const flag of ['--prompt', '-p', '--yolo', '--continue', '--resume', '-C', '--model', '--effort',
        '--reasoning_effort', 'exec', '--ephemeral', '--output-last-message']) assert.ok(!args.includes(flag))
    }
  }
})

test('Codely CLI accepts six efforts, either override separately and no DSH fields or option injection', () => {
  const argv = value => buildCodelyInvocation({ ...request, ...value }).args
  const initial = argv({})
  for (const cliReasoningEffort of efforts) {
    const route = { executor: 'codely', cliModel: 'vendor/model-1.2', cliReasoningEffort }
    assert.deepEqual(normalizeMemberRoute(route), route)
    assert.deepEqual(argv(route), [...initial, '--model', route.cliModel, '--reasoning_effort', cliReasoningEffort])
  }
  assert.deepEqual(argv({ cliReasoningEffort: 'max' }), [...initial, '--reasoning_effort', 'max'])
  assert.deepEqual(argv({ cliModel: 'air', cliReasoningEffort: ' ' }), [...initial, '--model', 'air'])
  for (const fields of [{ provider: 'test' }, { model: 'm' }, { reasoningEffort: 'low' }, { cliModel: '--foo' },
    { cliModel: 'a'.repeat(257) }, { cliModel: 'https://remote' }, { cliReasoningEffort: 'none' },
    { cliReasoningEffort: 'ultra' }, { cliReasoningEffort: 'persistent' }]) {
    const route = { executor: 'codely', ...fields }
    assert.throws(() => normalizeConfig({ verifierRoute: route }))
    assert.throws(() => normalizeMemberRoute(route))
  }
})

test('Codely writes one long UTF-8 stdin, closes it and never returns raw output or inherited secrets', async t => {
  const cwd = temporary(t)
  const prompt = ('🧪 中文 @reader\n"/cmd" --model \' $HOME \n').repeat(4400)
  let spawnOptions
  const executor = createCodelyExecutor({
    env: { ...env, CODELY_CLI_HOME: cwd, CODELY_SANDBOX: 'off', DSH_PRIVATE: 'private', CODEX_HOME: 'private',
      OPENAI_API_KEY: 'private', NODE_OPTIONS: 'private', HTTPS_PROXY: 'private' },
    spawnImpl(bin, args, options) {
      spawnOptions = { args, ...options }
      return spawn(bin, ['-e', "const response = require('fs').readFileSync(0,'utf8'); console.error('private'); console.log(JSON.stringify({ response, stats: { private: true } }))"], options)
    },
  })
  const result = await executor.invoke({ ...request, prompt, cwd })
  assert.equal(spawnOptions.cwd, cwd)
  assert.equal(spawnOptions.shell, undefined)
  assert.deepEqual(spawnOptions.env, { CODELY_CLI_HOME: cwd, NO_BROWSER: '1' })
  assert.doesNotMatch(spawnOptions.args.join(' '), /reader|中文|HOME|private/)
  assert.equal(result.ok, true)
  assert.equal(result.finalText, prompt)
  assert.equal(result.mock, false)
  assert.equal(result.executor, 'codely')
  assert.doesNotMatch(JSON.stringify(result), /private/)
  assert.equal('stdout' in result, false)
})

test('only a complete successful document has a final answer, bounded by UTF-8 bytes', () => {
  const limit = '😀'.repeat(65536)
  assert.equal(parseCodelyEnvelope(JSON.stringify({ response: limit, stats: {} })).finalText, limit)
  assert.deepEqual(parseCodelyEnvelope(output), { finalText })
  for (const invalid of [output + output, output.slice(1), 'diagnostic ' + output, finalText, '', 'null', '{}',
    '{"response":"first",' + output.slice(1),
    ...[{ response: limit + '!', stats: {} }, { response: finalText }, { response: ' ', stats: {} },
      { response: finalText, stats: [], error: true }, { response: report, stats: {} },
      ...['error', 'status', 'is_error', 'type', 'stopReason'].map(key => ({ response: finalText, stats: {}, [key]: 'failed' })),
    ].map(value => JSON.stringify(value))]) {
    assert.throws(() => parseCodelyEnvelope(invalid), /invalid/)
  }
  const fence = '\x60\x60\x60json\n' + finalText + '\n\x60\x60\x60'
  assert.throws(() => parseCliResult('{"brief":5,' + finalText.slice(1), { strict: true }))
  for (const value of [finalText, fence]) assert.deepEqual(parseCliResult(value, { strict: true }), report)
  for (const value of [fence + finalText, '[' + finalText + ']', 'echo ' + fence, finalText + finalText]) {
    assert.throws(() => parseCliResult(value, { strict: true }))
  }
})

test('process failures, truncated output, sandbox failure and tool echoes cannot forge a report', async () => {
  for (const script of [
    'console.log(process.argv[1]); process.exitCode = 9',
    'console.error(process.argv[1]); console.log(JSON.stringify({type:"tool",output:process.argv[1]}))',
    'console.log(process.argv[1]); console.error("sandbox backend unavailable private")',
    'console.log(process.argv[1] + " ".repeat(16*1024*1024))',
    'console.log("private"); console.error("private")',
    'console.log(JSON.stringify({response:"private",error:true,stats:{}}))',
  ]) {
    const result = await simulated(script).invoke(request)
    assert.equal(result.ok, false)
    assert.equal(result.finalText, '')
    assert.doesNotMatch(JSON.stringify(result), /private|Checked the sample/)
  }
  await assert.rejects(simulated('', { spawnImpl() { throw new Error('private') } }).invoke(request),
    error => /launch/.test(error.message) && !error.message.includes('private'))
})

test('device login split across chunks stops both streams promptly, with no codes or URLs', async () => {
  for (const stream of ['stderr', 'stdout']) {
    const script = 'const s = process.' + stream + '; s.write("Device auth"); setTimeout(() => s.write("orization private https://private"), 30); setInterval(()=>{}, 5000)'
    const result = await simulated(script).invoke(request)
    assert.equal(result.ok, false)
    assert.equal(result.timedOut, false)
    assert.match(result.stderr, /Sign in/)
    assert.doesNotMatch(JSON.stringify(result), /private|https:/)
  }
})

test('Codely distinguishes timeouts, pre-cancel, live abort and early stdin closure', async () => {
  const pending = 'setInterval(()=>{},5000)'
  const timeout = await simulated(pending, { timeoutMs: 50 }).invoke(request)
  assert.equal(timeout.timedOut, true)
  assert.equal(timeout.ok, false)
  let started = false
  const pre = simulated('', { spawnImpl() { started = true } })
  await assert.rejects(pre.invoke(request, AbortSignal.abort()), { name: 'AbortError' })
  assert.equal(started, false)
  const controller = new AbortController()
  const run = simulated(pending).invoke(request, controller.signal)
  controller.abort()
  await assert.rejects(run, { name: 'AbortError' })
  const early = await simulated("process.stdin.destroy(); process.exit(1)").invoke({ ...request, prompt: 'x'.repeat(2 ** 20) })
  assert.equal(early.ok, false)
  assert.equal(early.timedOut, false)
})

test('Codely catalog accepts only counted ANSI model rows, removes duplicates and never guesses from logs', () => {
  const result = parseCliCatalog('codely', catalog)
  assert.deepEqual(result, { executor: 'codely', efforts, models: [{ id: 'codely-air' }, { id: 'codely-core' }] })
  assertCatalogSelection({ cliModel: 'codely-core', cliReasoningEffort: 'max' }, result)
  assert.throws(() => assertCatalogSelection({ cliModel: 'gone' }, result), /unavailable/)
  for (const text of ['○ outside', 'Available Models (2):\n○ truncated', 'Available Models (1):\nprivate',
    'Available Models (1):\n○ --option', 'Available Models (1):\n○ https://private']) {
    assert.throws(() => parseCliCatalog('codely', text))
  }
})

test('model discovery has a fixed command, bounded duration and independent sanitized environment', async () => {
  const calls = []
  const source = { ...env, CODELY_CLI_HOME: 'home', CODELY_TOKEN: 'private' }
  const run = async (bin, args, opts) => {
    calls.push({ bin, args, opts })
    return { ok: true, stdout: catalog, stderr: 'private' }
  }
  const result = await listCliModels('codely', undefined, { cwd: 'project', env: source, run })
  assert.deepEqual(result.efforts, efforts)
  assert.equal(calls.length, 1)
  const { bin, args, opts } = calls[0]
  assert.equal(bin, process.execPath)
  assert.deepEqual(args, ['--cmd', '/model list'])
  assert.equal(opts.cwd, 'project')
  assert.equal(opts.timeoutMs, 15000)
  assert.equal(opts.stdin, undefined)
  assert.deepEqual(opts.env, { CODELY_CLI_HOME: 'home', NO_BROWSER: '1' })
  await assert.rejects(listCliModels('codely', undefined, { env, run: async (_, args, opts) => {
    assert.equal(opts.stopOnOutput('stderr', Buffer.from('Verification ')), false)
    assert.equal(opts.stopOnOutput('stderr', Buffer.from('URL: https://private')), true)
    return { ok: true, stdout: catalog }
  } }), error => error.message.includes('Sign in') && !error.message.includes('private'))
})

test('a valid report can discuss device authorization without being mistaken for a login prompt', async () => {
  const result = await simulated('console.log(JSON.stringify({response:"Inspect device login UI",stats:{}}))').invoke(request)
  assert.equal(result.ok, true)
  assert.equal(result.finalText, 'Inspect device login UI')
})
