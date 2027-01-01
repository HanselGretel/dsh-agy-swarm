#!/usr/bin/env node
// Standalone protocol fixture copied to a temporary directory by runtime-cli.
const fs = require('node:fs')
const path = require('node:path')
const argv = process.argv.slice(2)
const prompt = fs.readFileSync(0, 'utf8')
const cwd = path.basename(process.cwd())
const control = name => fs.existsSync(path.join(__dirname, name))
const catalog = argv.includes('--cmd')
const target = /Review only worker "([^"]+)" \(no @\), report (\d+)\./.exec(prompt)
const identity = /You are @(\S+) \((\w+)\)/.exec(prompt)
const name = identity?.[1]
fs.appendFileSync(path.join(__dirname, 'calls'), JSON.stringify({ argv, prompt, cwd, name, catalog, pid: process.pid }) + '\n')

function respond() {
  if (catalog) {
    if (control('offline')) return console.error('private diagnostic')
    return console.log('Available Models (1):\n● sample (current)')
  }
  const failure = control('error')
  if (failure) {
    console.error('private diagnostic')
    process.exitCode = 1
  }
  const redo = target && control('redo')
  if (redo) fs.unlinkSync(path.join(__dirname, 'redo'))
  const result = target ? {
    type: 'review', worker: target[1], report: Number(target[2]), verdict: redo ? 'changes' : 'pass',
    evidence: redo ? 'Fix the sample' : 'Confirmed the sample',
    verification: [{ claim: 'sample', method: 'inspect', observed: 'checked the file', outcome: redo ? 'refuted' : 'confirmed' }],
    residualRisk: 'Only this sample was tested.',
  } : { type: 'report', brief: Number(/briefNo: (\d+)/.exec(prompt)?.[1]), evidence: 'Sample from ' + name }
  if (control('wrong')) Object.assign(result, { worker: 'private', report: 999 })
  if (control('stale')) result.brief = 10001
  if (control('unconfirmed')) result.verification[0].outcome = 'unverified'
  if (control('invalid')) result['private unknown field'] = 'private data'
  const response = JSON.stringify(result)
  console.log(JSON.stringify({ response: control('ambiguous') ? response + response : response, stats: {} }))
}

const blocked = catalog ? 'hold-catalog' : target ? 'hold-review' : 'hold-task'
if (control(blocked)) {
  const timer = setInterval(() => {
    if (control(blocked)) return
    clearInterval(timer)
    respond()
  }, 10)
} else respond()
