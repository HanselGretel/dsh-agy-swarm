import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export function codelyFixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'whale codely 中文-'))
  const script = join(dir, 'sample.cjs')
  copyFileSync(new URL('./codely.cjs', import.meta.url), script)
  const previous = process.env.WHALE_CODELY_BIN
  t.after(() => {
    if (previous === undefined) delete process.env.WHALE_CODELY_BIN
    else process.env.WHALE_CODELY_BIN = previous
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  })
  if (process.platform === 'win32') {
    process.env.WHALE_CODELY_BIN = join(dir, 'codely.cmd')
    writeFileSync(process.env.WHALE_CODELY_BIN, '@echo off\r\nnode "%~dp0sample.cjs" %*\r\n')
  } else {
    chmodSync(script, 0o700)
    process.env.WHALE_CODELY_BIN = script
  }
  for (const name of ['one', 'two']) mkdirSync(join(dir, name))
  const log = join(dir, 'calls')
  const calls = () => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(row => JSON.parse(row)) : []
  return { dir, calls, hold: key => writeFileSync(join(dir, key), ''), release: key => rmSync(join(dir, key)) }
}
