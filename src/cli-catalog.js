import { stripVTControlCharacters } from 'node:util'
import { probeCodex } from './cli-codex.js'
import { probeCodely, runCodely } from './cli-codely.js'
import { probeGrok } from './cli-grok.js'
import { CLI_EFFORTS, isCliModelId } from './cli-models.js'
import { runCli, sanitizeCliEnv } from './cli-runner.js'

export const CLI_PROBES = Object.freeze({ codex: probeCodex, grok: probeGrok, codely: probeCodely })

// Never forward CLI stdout, account details, model instructions or stderr to the panel.
export function parseCliCatalog(executor, stdout) {
  const models = new Map()
  if (executor === 'codex') {
    for (const row of JSON.parse(stdout).models) {
      if (row?.visibility !== 'list' || !isCliModelId(row.slug)) continue
      const supported = new Set((row.supported_reasoning_levels ?? []).map(level => level?.effort))
      const efforts = CLI_EFFORTS.codex.filter(id => supported.has(id))
      models.set(row.slug, { id: row.slug, efforts })
    }
  } else if (executor === 'grok') {
    // Grok lists ids and its current default, but no per-model effort matrix.
    const lines = stripVTControlCharacters(stdout).split(/\r?\n/)
    const start = lines.findIndex(line => /^Available models:\s*$/i.test(line.trim()))
    if (start >= 0) for (const line of lines.slice(start + 1)) {
      const id = /^\s*[-*]\s+(\S+)(?:\s+\(default\))?\s*$/.exec(line)?.[1]
      if (isCliModelId(id) && id !== 'default') models.set(id, { id })
    }
  } else if (executor === 'codely') {
    // A counted, contiguous block. Ignore banners and account information
    // before it and stop before any unrelated output or instructions.
    const lines = stripVTControlCharacters(stdout).split(/\r?\n/).map(line => line.trim()).filter(Boolean)
    const header = /^Available Models \((\d+)\):$/
    const start = lines.findIndex(line => header.test(line))
    const count = Number(header.exec(lines[start])?.[1])
    if (count > 0 && count <= lines.length - start - 1) {
      for (const line of lines.slice(start + 1, start + 1 + count)) {
        const match = /^[○●]\s+(\S+)(?:\s+\(current\))?$/.exec(line)
        if (!match) throw new Error('Invalid Codely model list.')
        const id = match[1]
        if (isCliModelId(id) && !id.includes('://')) models.set(id, { id })
      }
    }
  }
  if (!models.size) throw new Error('No selectable CLI models.')
  const entries = [...models.values()]
  const efforts = executor !== 'codex' ? [...CLI_EFFORTS[executor]]
    : CLI_EFFORTS.codex.filter(id => entries.some(model => model.efforts.includes(id)))
  return { executor, models: entries, efforts }
}

export function assertCatalogSelection({ cliModel, cliReasoningEffort }, catalog) {
  const model = cliModel && catalog.models.find(row => row.id === cliModel)
  if (cliModel && !model) throw new Error(`Model "${cliModel}" is unavailable in the local ${catalog.executor} catalog.`)
  if (cliReasoningEffort && !(model?.efforts ?? catalog.efforts).includes(cliReasoningEffort)) {
    throw new Error(`Effort "${cliReasoningEffort}" is unavailable for ${cliModel || catalog.executor}.`)
  }
}

export async function listCliModels(executor, signal, { env = process.env, run = runCli, cwd } = {}) {
  if (typeof executor !== 'string' || !Object.hasOwn(CLI_PROBES, executor)) throw new Error('Expected a codex, grok or codely executor.')
  const codex = executor === 'codex'
  const probe = CLI_PROBES[executor](env)
  if (!probe.available) throw new Error(probe.reason)
  if (executor === 'codely') {
    // This command is mutually exclusive with --sandbox and receives no task.
    const result = await runCodely(probe.path, ['--cmd', '/model list'], { signal, timeoutMs: 15000, cwd, env, run })
    if (!result.ok) throw new Error(result.stderr)
    return parseCliCatalog(executor, result.stdout)
  }
  try {
    const args = codex ? ['debug', 'models'] : ['--no-auto-update', 'models']
    const result = await run(probe.path, args, {
      signal, timeoutMs: 15000,
      env: sanitizeCliEnv(env, codex ? { CODEX_HOME: env.CODEX_HOME } : { GROK_HOME: env.GROK_HOME }),
    })
    signal?.throwIfAborted()
    if (result.ok && !result.stdoutTruncated) return parseCliCatalog(executor, result.stdout)
  } catch {
    signal?.throwIfAborted()
  }
  throw new Error('Could not list ' + executor + ' models. Check the local CLI version and login.')
}
