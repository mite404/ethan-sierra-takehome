import { createInterface } from 'node:readline'
import { Writable } from 'node:stream'
import { styleText } from 'node:util'
import { createAgent } from './agent'
import { GOODBYE, runChat } from './chat'
import { showLogo } from './logo'
import { createOpenAIModel } from './openai'
import { SYSTEM_PROMPT } from './prompts'
import { newSession } from './session'
import { styleLabel } from './style'
import { createEarlyRisers } from './tools/earlyRisers'
import { createLookupOrder } from './tools/lookupOrder'
import { createSearchProducts } from './tools/searchProducts'

// This file only connects the parts: the real keyboard, screen, clock, and OpenAI client.
// Everything with a decision in it lives in a module with tests.

const MISSING_KEY = 'Scout cannot start: OPENAI_API_KEY is not set. Set it to your OpenAI API key and run again.'

// The speakers' labels are styled only in a terminal that allows colour, so piped output
// holds no escape codes.
const inColour = process.stdout.isTTY && !process.env.NO_COLOR
const labelled = (line: string) => (inColour ? styleLabel(line) : line)

const ERASE_LINE = '\r\x1b[2K' // back to the start of the line, then clear it

const DOT_EVERY_MS = 350
let dots: NodeJS.Timeout | undefined // redraws the status line while it is shown

// Draws the status line in dim italics on the line the cursor is on, or erases it. Its
// dots fill in from left to right and start over: 'thinking.', 'thinking..', 'thinking...'.
// Piped output gets nothing, so a saved transcript holds no escape codes (ADR 32).
function showStatus(text: string | null) {
  if (!process.stdout.isTTY) return
  clearInterval(dots)
  process.stdout.write(ERASE_LINE)
  if (text === null) return

  const words = text.replace(/\.+$/, '') // 'thinking...' → 'thinking'
  let count = 0
  const draw = () => {
    count = (count % 3) + 1 // 1, 2, 3, 1, ...
    process.stdout.write(ERASE_LINE + styleText(['dim', 'italic'], words + '.'.repeat(count)))
  }
  draw()
  dots = setInterval(draw, DOT_EVERY_MS)
  dots.unref() // never keeps the app running on its own
}

// Prints one line saying why the app is stopping, with no stack trace, and stops.
function stop(reason: string): never {
  console.error(reason)
  process.exit(1)
}

async function main() {
  const apiKey = process.env.OPENAI_API_KEY
  if (!apiKey) stop(MISSING_KEY)

  const trace = process.argv.includes('--trace')
  const session = newSession() // one per run, shared by the tools
  const agent = createAgent({
    systemPrompt: SYSTEM_PROMPT,
    model: createOpenAIModel({
      apiKey,
      // The status line is erased first, so the two never share a line.
      onRetry: (cause) => {
        if (!trace) return
        showStatus(null)
        console.error(`[trace] retry: ${cause}`)
      },
    }),
    tools: [createLookupOrder(session), createSearchProducts(), createEarlyRisers(undefined, session)],
  })

  await showLogo({ animate: process.stdout.isTTY, write: (text) => process.stdout.write(text) })

  // The reader went away, as with `| head`. Nobody is left to print for, so the app ends
  // quietly where it used to crash with a write error.
  process.stdout.on('error', () => process.exit(0))

  // While Scout is thinking the keyboard stays live, so the customer can type ahead, but
  // what they type is not drawn: it would land on the status line and be half erased.
  let thinking = false
  let waiting = 0 // lines entered and not yet answered: typed ahead, or pasted several at once
  const screen = new Writable({
    write(chunk: Buffer, _encoding, done) {
      if (!thinking) process.stdout.write(chunk)
      done()
    },
  })
  const keyboard = createInterface({ input: process.stdin, output: screen, terminal: process.stdin.isTTY })
  keyboard.on('line', () => waiting++)
  const typedLines = keyboard[Symbol.asyncIterator]() // one typed line at a time, done on Ctrl+D
  // A keyboard shows its own prompt and echoes what is typed. Input piped from a file or a
  // script does neither, and it ends while Scout is still answering, so each piped line is
  // written out after its prompt. A saved transcript then reads like the chat did.
  const piped = !process.stdin.isTTY
  // Ctrl+C or Ctrl+D while Scout is thinking means the customer wants to leave, so the app
  // says goodbye at once and does not wait for the model.
  // ponytail: this exit skips the trace line of issued codes. Move the goodbye into runChat
  // behind a cancel signal if that line matters on this path.
  keyboard.once('close', () => {
    if (!thinking) return
    showStatus(null)
    console.log(GOODBYE)
    process.exit(0)
  })
  // prompt → the next line typed at the keyboard, or null on Ctrl+C or Ctrl+D
  const typedLine = async (prompt: string) => {
    thinking = false
    keyboard.setPrompt(labelled(prompt))
    keyboard.prompt()
    const next = await typedLines.next()
    thinking = true
    waiting--
    if (next.done) console.log() // leaves the cursor on the prompt line
    return next.done ? null : next.value
  }
  // prompt → the next line that was not typed at this prompt, written out after it, or null
  // when the input ends. That is every piped line, a line typed ahead while Scout was
  // thinking, and every line after the first when several are pasted at once.
  const unseenLine = async (prompt: string) => {
    const next = await typedLines.next()
    waiting--
    if (!next.done) console.log(labelled(prompt) + next.value)
    return next.done ? null : next.value
  }
  try {
    await runChat({
      agent,
      session,
      showStatus,
      trace,
      print: (line) => console.log(labelled(line)),
      log: (line) => console.error(line),
      ask: (prompt) => (piped || waiting > 0 ? unseenLine(prompt) : typedLine(prompt)),
    })
  } finally {
    thinking = false // the chat is over, so closing the keyboard is not the customer leaving
    keyboard.close()
  }
}

// A failure that reaches here ends the app with its reason, such as
// "OpenAI 401: Incorrect API key provided: sk-****WXYZ."
main().catch((error: unknown) => stop(`Scout stopped: ${error instanceof Error ? error.message : String(error)}`))
