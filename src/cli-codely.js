import { resolve } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { stripVTControlCharacters } from 'node:util'
import { cliSelection } from './cli-models.js'
import { DEFAULT_CLI_PERMISSION, parseCliDocument } from './cli-mock.js'
import { resolveCliBinary, runCli, sanitizeCliEnv } from './cli-runner.js'

export function probeCodely(env = process.env) {
  const path = resolveCliBinary('codely', { env, override: env.WHALE_CODELY_BIN })
  return { id: 'codely', available: Boolean(path), mock: false, path,
    reason: path ? '' : 'Codely CLI was not found. Install codely on PATH or set WHALE_CODELY_BIN.' }
}

// --sandbox is a request to the installed CLI. Its tool policy and strict
// paths are useful even where OS-level isolation has not been established.
export function assertCodelyPolicy(permission = DEFAULT_CLI_PERMISSION, allowCodelyToolPolicy) {
  if (!['read-only', 'workspace-write'].includes(permission)) {
    throw new Error('Codely CLI requires read-only or workspace-write permission.')
  }
  if (allowCodelyToolPolicy !== true) {
    throw new Error('Codely CLI isolation is unverified. Confirm the risk for trusted projects in access settings (allowCodelyToolPolicy).')
  }
}

const excluded = [
  'run_shell_command', 'create_goal', 'get_goal', 'update_goal', 'job_create', 'job_update', 'job_get', 'job_list',
  'compact_history_read', 'compact_history_search', 'read_session_history', 'web_fetch', 'web_search',
  'analyze_multimedia', 'jev_ask', 'task', 'task_output', 'task_stop', 'cron_create', 'cron_delete', 'cron_list',
]

export function buildCodelyInvocation(request) {
  assertCodelyPolicy(request.permission, request.allowCodelyToolPolicy)
  const edit = (request.permission ?? DEFAULT_CLI_PERMISSION) === 'workspace-write' && request.role === 'worker'
  // release.80 reads piped stdin only when the question is empty. Even a
  // constant -p would replace the entire task. Never put it in argv.
  const args = [
    '--output-format', 'json', '--sandbox', '--path-policy', 'strict',
    '--collaboration-mode', edit ? 'default' : 'ask', '--approval-mode', edit ? 'auto_edit' : 'default',
    '--no-upm', '--no-agents', '--no-auto-edit-memory', '--no-telemetry', '--disable-next-speaker-check',
    '--no-experimental-skills', '--no-experimental-ptc', '--extensions=', '--allowed-mcp-server-names',
    '--exclude-tools', (edit ? excluded : [...excluded, 'write_file', 'replace']).join(','),
  ]
  const { cliModel, cliReasoningEffort } = cliSelection('codely', request)
  if (cliModel) args.push('--model', cliModel)
  if (cliReasoningEffort) args.push('--reasoning_effort', cliReasoningEffort)
  return { args, cwd: resolve(request.cwd || '.'), stdin: request.prompt }
}

const login = 'Sign in to Codely CLI in a local terminal, then retry.'
const sandbox = 'Codely CLI could not enforce the requested sandbox. Check the local sandbox backend.'
const authPattern = /device[ -](?:authori[sz]ation|login|code|flow)|verification (?:url|uri|code)|user code\s*:|please (?:sign in|log in)|设备授权|验证码|请先登录/i
const sandboxPattern = /sandbox_apply|missing macos seatbelt|missing sandbox command|failed to determine command for sandbox|sandbox[^\n]{0,80}(?:failed|unavailable|disabled|unsupported|not available|not supported|denied)|(?:failed|unable) to (?:start|apply|launch) (?:the )?sandbox/i

// Tasks and discovery may both wait for a device login. Check the streams
// separately across chunk boundaries and expose only fixed diagnostics.
export async function runCodely(bin, args, { env, run = runCli, ...options }) {
  const streams = {
    stdout: { decoder: new StringDecoder(), tail: '' },
    stderr: { decoder: new StringDecoder(), tail: '' },
  }
  let failure
  const stopOnOutput = (name, chunk) => {
    const stream = streams[name]
    const text = stripVTControlCharacters(stream.tail + stream.decoder.write(chunk))
    stream.tail = text.slice(-512)
    // Don't confuse a report about e.g. device login UI with an auth prompt.
    if (name === 'stdout' && !stream.started && text.trim()) {
      stream.started = true
      stream.json = text.trimStart().startsWith('{')
    }
    if (!stream.json && authPattern.test(text)) failure = login
    else if (name === 'stderr' && sandboxPattern.test(text)) failure = sandbox
    return Boolean(failure)
  }
  try {
    const result = await run(bin, args, { ...options, stopOnOutput,
      env: sanitizeCliEnv(env, { CODELY_CLI_HOME: env.CODELY_CLI_HOME, NO_BROWSER: '1' }) })
    options.signal?.throwIfAborted()
    const { exitCode, timedOut, durationMs, signal, stdoutTruncated, stderrTruncated } = result
    const ok = result.ok && !result.aborted && !timedOut && !failure && !stdoutTruncated && !stderrTruncated
    return { ok, exitCode, timedOut, durationMs, signal, stdoutTruncated, stderrTruncated,
      stderr: failure || (ok ? '' : 'Check Codely CLI, login and sandbox settings.'),
      stdout: ok ? result.stdout : '' }
  } catch {
    options.signal?.throwIfAborted()
    throw new Error('Could not launch Codely CLI. Check the executable and working directory.')
  }
}

export function parseCodelyEnvelope(stdout) {
  let value
  try { value = parseCliDocument(stdout) } catch { /* Never expose a JSON parser excerpt. */ }
  // Only the single, observed non-interactive success shape. In particular,
  // no error/status keys, tool transcript, stream events or extra documents.
  if (!value || typeof value.response !== 'string' || !value.response.trim()
    || Buffer.byteLength(value.response) > 256 * 1024 || Object.keys(value).length !== 2
    || !value.stats || typeof value.stats !== 'object' || Array.isArray(value.stats)) {
    throw new Error('Missing, invalid or oversized Codely CLI final answer.')
  }
  return { finalText: value.response }
}

export function createCodelyExecutor(options = {}) {
  return {
    id: 'codely', kind: 'cli-codely', mock: false,
    async invoke(request, signal) {
      signal?.throwIfAborted()
      const env = options.env ?? process.env
      const probe = probeCodely(env)
      if (!probe.available) throw new Error(probe.reason)
      const { args, cwd, stdin } = buildCodelyInvocation(request)
      const { stdout, ...result } = await runCodely(probe.path, args, {
        cwd, stdin, env, signal, timeoutMs: options.timeoutMs ?? request.timeoutMs,
        spawnImpl: options.spawnImpl, killImpl: options.killImpl,
      })
      const base = { ...result, executor: 'codely', mock: false, finalText: '' }
      if (!result.ok) return base
      try { return { ...base, ...parseCodelyEnvelope(stdout) } }
      catch (error) { return { ...base, ok: false, stderr: error.message } }
    },
  }
}
