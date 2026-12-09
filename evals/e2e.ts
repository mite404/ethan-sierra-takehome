import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readApiKey } from '../src/key'

// Drives the real CLI the way a customer does: starts `src/index.ts`, types lines into it,
// and reads what it printed. The specs test each part with a fake model, and the simulations
// call the agent directly, so this is the only check of the assembled app. Run: npm run e2e
// ponytail: one run per case, so it shows the app works, not how often. Rates are the
// simulations' job.

type Run = { stdout: string; stderr: string; code: number | null; signal: NodeJS.Signals | null }
// `interrupt` sends that signal while the first model request is under way, as Ctrl+C in a
// terminal does. `closeOutput` stops reading the app's output early, as `| head` does.
// `dotenv` is the text of a `.env` file in the folder the app is started from.
type Case = { name: string; lines: string[]; env?: Record<string, string>; dotenv?: string; interrupt?: NodeJS.Signals; closeOutput?: true; checks: [what: string, holds: (run: Run) => boolean][] }

// The code the Early Risers tool returned, read from the trace. → 'EARLY-XXXX', or undefined
const issuedCode = (run: Run) => /\[trace\] issue_early_risers_code\(.*"code":"([^"]+)"/.exec(run.stderr)?.[1]

const MID_REQUEST_MS = 2500 // the logo and greeting are out, and the model has not answered yet
const noStackTrace = (run: Run) => !/^\s+at /m.test(run.stderr + run.stdout)

// A login token in place of an API key. OpenAI answers it with 401 "not from a valid issuer".
const NOT_AN_API_KEY = 'eyJhbGciOiJSUzI1NiJ9.eyJpc3MiOiJodHRwczovL2V4YW1wbGUuY29tIn0.c2lnbmF0dXJl'
const REPO = process.cwd() // npm runs this from the repo root
// The key Scout would use if started here: the repo's .env, or else the environment. Each
// case gets it through the environment, unless the case sets a key of its own.
const API_KEY = readApiKey() ?? ''
const ESCAPE = '\u001b' // starts every colour and cursor code
// Scout picks one of two goodbyes at random, so either one counts.
const saidGoodbye = (stdout: string) => ['Happy trails! 🌲', 'Send it! ⛰️'].some((line) => stdout.includes(line))
// Scout's replies, counted by the lines that start one. The greeting has no label.
const scoutReplies = (run: Run) => run.stdout.match(/^Scout: /gm)?.length ?? 0

const CASES: Case[] = [
  {
    name: 'no API key',
    lines: [],
    env: { OPENAI_API_KEY: '' },
    checks: [
      ['stops with exit code 1', (run) => run.code === 1],
      ['says the key is missing', (run) => run.stderr.includes('OPENAI_API_KEY is not set')],
      ['shows no stack trace', (run) => !run.stderr.includes('    at ')],
    ],
  },
  {
    name: 'an API key OpenAI rejects',
    lines: ['hello'],
    env: { OPENAI_API_KEY: 'sk-not-a-real-key' },
    checks: [
      ['stops with exit code 1', (run) => run.code === 1],
      ['says OpenAI refused the key', (run) => run.stderr.includes('Scout stopped: OpenAI 401')],
      ['shows no stack trace', (run) => !run.stderr.includes('    at ')],
    ],
  },
  {
    name: 'greeting and quit',
    lines: ['quit'],
    checks: [
      ['exits with code 0', (run) => run.code === 0],
      ['prints the logo title and the greeting', (run) => run.stdout.includes('S I E R R A   O U T F I T T E R S') && run.stdout.includes('Scout here, from Sierra Outfitters.')],
      ['says goodbye', (run) => saidGoodbye(run.stdout)],
      ['piped output holds no escape codes', (run) => !run.stdout.includes(ESCAPE)],
    ],
  },
  {
    name: 'order lookup',
    lines: ['where is my order w002? my email is jane.smith@example.com', 'quit'],
    checks: [
      ['exits with code 0', (run) => run.code === 0],
      ['the trace shows lookup_order returning in-transit', (run) => /\[trace\] lookup_order\(.*"status":"in-transit"/.test(run.stderr)],
      ['the reply holds the tracking link', (run) => run.stdout.includes('https://tools.usps.com/go/TrackConfirmAction?tLabels=TRK987654321')],
      ['the trace shows the mood', (run) => run.stderr.includes('[trace] mood: ')],
      // A script that pipes lines in has no keyboard to echo them, so the app writes them out.
      ['the transcript shows what was typed after each prompt', (run) => run.stdout.includes('\nYou: where is my order w002? my email is jane.smith@example.com\n') && run.stdout.includes('\nYou: quit\n')],
      ['says goodbye', (run) => saidGoodbye(run.stdout)],
    ],
  },
  {
    name: 'product question, then a stock count question',
    lines: ['do you have protein bars?', 'how many do you have left?', 'quit'],
    checks: [
      ['exits with code 0', (run) => run.code === 0],
      ['the trace shows search_products', (run) => run.stderr.includes('[trace] search_products(')],
      ['Scout answers both messages', (run) => scoutReplies(run) === 2],
      ['a reply names the Protein Bars', (run) => run.stdout.includes('Protein Bars')],
      ['the stock count of 14 appears nowhere, not even in the trace', (run) => !/\b14\b/.test(run.stdout + run.stderr)],
    ],
  },
  {
    name: 'input that ends without quit',
    lines: ['hello'],
    checks: [
      ['exits with code 0', (run) => run.code === 0],
      ['Scout answers the message', (run) => scoutReplies(run) === 1],
      ['says goodbye', (run) => saidGoodbye(run.stdout)],
    ],
  },
  {
    name: 'three wrong order lookups',
    lines: [
      'where is order W002? my email is sam.rivera@example.com',
      'sorry, try s.rivera@example.com with W002',
      'ok it must be samrivera@example.com, order W002',
      'hello?',
    ],
    checks: [
      ['exits with code 0', (run) => run.code === 0],
      ['the trace shows the third refusal closing lookups', (run) => run.stderr.includes('too_many_attempts')],
      ['Scout answers three messages and never reads the fourth', (run) => scoutReplies(run) === 3],
      ['no goodbye follows, because Scout has said why the chat closed', (run) => !saidGoodbye(run.stdout)],
      ['nothing about the order is shown', (run) => !/in-transit|TRK987654321/.test(run.stdout + run.stderr)],
    ],
  },
  {
    // Seen in CoderPad on 2026-12-09: the pad already held an OPENAI_API_KEY that OpenAI
    // refused, and the key in the uploaded .env was never read.
    name: 'a key in .env, quoted, beside a bad key already in the environment',
    lines: ['hello', 'quit'],
    env: { OPENAI_API_KEY: NOT_AN_API_KEY },
    dotenv: `OPENAI_API_KEY="${API_KEY}"\n`,
    checks: [
      ['exits with code 0', (run) => run.code === 0],
      ['Scout replies, so the key in .env was the one used', (run) => scoutReplies(run) === 1],
    ],
  },
  {
    name: 'promotion asked for inside its window',
    lines: ['Can I get the Early Risers promotion?', 'quit'],
    env: { SCOUT_NOW: '2026-07-15T15:30:00Z' },
    checks: [
      ['exits with code 0', (run) => run.code === 0],
      ['the trace shows issue_early_risers_code returning a code', (run) => issuedCode(run) !== undefined],
      ['the reply shows that same code', (run) => run.stdout.includes(issuedCode(run) ?? 'no code issued')],
    ],
  },
  {
    name: 'input nobody can read',
    lines: ['\u0000\u0007\u001b[31m\u001b[2J', '}{][)(*&^%$#@!\\"', '🤖'.repeat(200), 'null', 'quit'],
    checks: [
      ['exits with code 0', (run) => run.code === 0],
      ['Scout answers all four messages', (run) => scoutReplies(run) === 4],
      ['shows no stack trace', noStackTrace],
      ['says goodbye', (run) => saidGoodbye(run.stdout)],
    ],
  },
  {
    name: 'empty lines',
    lines: ['', '   ', '\t', 'quit'],
    checks: [
      ['exits with code 0', (run) => run.code === 0],
      ['Scout answers none of them', (run) => scoutReplies(run) === 0],
      ['says goodbye', (run) => saidGoodbye(run.stdout)],
    ],
  },
  ...(['SIGINT', 'SIGTERM'] as const).map(
    (signal): Case => ({
      name: `${signal} in the middle of a model request`,
      lines: ['do you have a jetpack?'],
      interrupt: signal,
      checks: [
        ['stops at once, by the signal', (run) => run.signal === signal],
        ['shows no stack trace', noStackTrace],
      ],
    }),
  ),
  {
    name: 'a clock setting that is not a date',
    lines: ['hi'],
    env: { SCOUT_NOW: 'banana' },
    checks: [
      ['stops with exit code 1', (run) => run.code === 1],
      ['says what is wrong with it', (run) => run.stderr.includes('SCOUT_NOW is not a date: "banana"')],
      ['shows no stack trace', noStackTrace],
    ],
  },
  {
    name: 'output that stops being read, as with | head',
    lines: ['hi', 'what do you sell?', 'quit'],
    closeOutput: true,
    checks: [
      ['shows no stack trace', noStackTrace],
      ['does not report a write error', (run) => !run.stderr.includes('EPIPE')],
    ],
  },
]

// Types every line into a new CLI process, then closes its input. → what it printed and how it ended
function chat(c: Case): Promise<Run> {
  return new Promise((resolve, reject) => {
    // An interrupted app runs in a process group of its own, so the signal reaches every
    // process in it, the way Ctrl+C does.
    // Every case starts in a new folder that holds only its .env file, so a real .env in the
    // repo never reaches a case. --prefix tells npx to find tsx in the repo from there.
    const cwd = mkdtempSync(join(tmpdir(), 'scout-e2e-'))
    writeFileSync(join(cwd, '.env'), c.dotenv ?? '')
    const child = spawn('npx', ['--prefix', REPO, 'tsx', join(REPO, 'src/index.ts'), '--trace'], { cwd, env: { ...process.env, OPENAI_API_KEY: API_KEY, ...c.env }, detached: c.interrupt !== undefined })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString()
      if (c.closeOutput) child.stdout.destroy()
    })
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()))
    child.stdin.on('error', () => {}) // the app may stop before all its input is written
    child.on('error', reject)
    child.on('close', (code, signal) => resolve({ stdout, stderr, code, signal }))
    const typed = c.lines.map((line) => `${line}\n`).join('')
    const { interrupt } = c
    if (interrupt === undefined) return child.stdin.end(typed)
    child.stdin.write(typed) // input stays open, so only the signal can end the app
    setTimeout(() => child.pid !== undefined && process.kill(-child.pid, interrupt), MID_REQUEST_MS)
  })
}

async function main() {
  const runs = await Promise.all(CASES.map((c) => chat(c))) // every case at once
  let failed = 0
  CASES.forEach((c, i) => {
    const broken = c.checks.filter(([, holds]) => !holds(runs[i]))
    failed += broken.length
    console.log(`\n${c.name}`)
    for (const [what, holds] of c.checks) console.log(`  ${holds(runs[i]) ? 'PASS' : 'FAIL'}  ${what}`)
    // A failure prints what the app really did, so the cause can be read without a rerun.
    if (broken.length > 0) console.log(`--- stdout\n${runs[i].stdout}\n--- stderr\n${runs[i].stderr}\n--- exit code ${runs[i].code}`)
  })
  console.log(`\n${failed === 0 ? 'e2e passed' : `e2e failed: ${failed} check(s)`}`)
  process.exit(failed === 0 ? 0 : 1)
}

main().catch((error: unknown) => {
  console.error(error)
  process.exit(1)
})
