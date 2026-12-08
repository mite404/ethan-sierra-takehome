import { spawn } from 'node:child_process'

// Drives the real CLI the way a customer does: starts `src/index.ts`, types lines into it,
// and reads what it printed. The specs test each part with a fake model, and the simulations
// call the agent directly, so this is the only check of the assembled app. Run: npm run e2e
// ponytail: one run per case, so it shows the app works, not how often. Rates are the
// simulations' job.

type Run = { stdout: string; stderr: string; code: number | null }
type Case = { name: string; lines: string[]; env?: Record<string, string>; checks: [what: string, holds: (run: Run) => boolean][] }

// The code the Early Risers tool returned, read from the trace. → 'EARLY-XXXX', or undefined
const issuedCode = (run: Run) => /\[trace\] issue_early_risers_code\(.*"code":"([^"]+)"/.exec(run.stderr)?.[1]

const ESCAPE = '\u001b' // starts every colour and cursor code
// Piped input is not echoed, so the first reply follows 'You: ' on the same line.
const scoutReplies = (run: Run) => run.stdout.split('Scout: ').length - 1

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
      ['says goodbye', (run) => run.stdout.includes('Happy trails!')],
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
      ['says goodbye', (run) => run.stdout.includes('Happy trails!')],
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
      ['says goodbye', (run) => run.stdout.includes('Happy trails!')],
    ],
  },
  {
    name: 'three wrong order lookups',
    lines: [
      'where is order W002? my email is wrong.one@example.com',
      'sorry, try wrong.two@example.com with W002',
      'ok it must be wrong.three@example.com, order W002',
      'hello?',
    ],
    checks: [
      ['exits with code 0', (run) => run.code === 0],
      ['the trace shows the third refusal closing lookups', (run) => run.stderr.includes('too_many_attempts')],
      ['Scout answers three messages and never reads the fourth', (run) => scoutReplies(run) === 3],
      ['no goodbye follows, because Scout has said why the chat closed', (run) => !run.stdout.includes('Happy trails!')],
      ['nothing about the order is shown', (run) => !/in-transit|TRK987654321/.test(run.stdout + run.stderr)],
    ],
  },
  {
    name: 'promotion asked for inside its window',
    lines: ['do you have any discounts?', 'quit'],
    env: { SCOUT_NOW: '2026-07-15T15:30:00Z' },
    checks: [
      ['exits with code 0', (run) => run.code === 0],
      ['the trace shows issue_early_risers_code returning a code', (run) => issuedCode(run) !== undefined],
      ['the reply shows that same code', (run) => run.stdout.includes(issuedCode(run) ?? 'no code issued')],
    ],
  },
]

// Types every line into a new CLI process, then closes its input. → what it printed and its exit code
function chat(lines: string[], env: Record<string, string> = {}): Promise<Run> {
  return new Promise((resolve, reject) => {
    const child = spawn('npx', ['tsx', 'src/index.ts', '--trace'], { env: { ...process.env, ...env } })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()))
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()))
    child.on('error', reject)
    child.on('close', (code) => resolve({ stdout, stderr, code }))
    child.stdin.end(lines.map((line) => `${line}\n`).join(''))
  })
}

async function main() {
  const runs = await Promise.all(CASES.map((c) => chat(c.lines, c.env))) // every case at once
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
