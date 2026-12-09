import { existsSync, readFileSync } from 'node:fs'
import { createInterface, type Interface } from 'node:readline'
import { parseEnv, stripVTControlCharacters, styleText } from 'node:util'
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

const MISSING_KEY = 'Scout cannot start: OPENAI_API_KEY is not set. Put it in a .env file in this folder and run again.'

// The speakers' labels are styled only in a terminal that allows colour, so piped output
// holds no escape codes.
const inColour = process.stdout.isTTY && !process.env.NO_COLOR
const labelled = (line: string) => (inColour ? styleLabel(line) : line)

const ERASE_LINE = '\r\x1b[2K' // back to the start of the line, then clear it

const DOT_EVERY_MS = 350
let dots: NodeJS.Timeout | undefined // redraws the status line while it is shown
let status: string | null = null // the status on screen, kept so it can be drawn again
let waiting = 0 // lines entered and not yet answered: typed ahead, or pasted several at once

// In a terminal the customer can type while Scout is thinking, so their input line is drawn
// under the status line and stays live:
//   thinking...
//   You: and sk
// `keyboard` is set only when a person is typing. Piped input has no input line.
let keyboard: Interface | undefined
// A dumb terminal cannot move the cursor, so it gets the status line alone, as piped input does.
const CAN_MOVE_CURSOR = process.stdin.isTTY && process.stdout.isTTY && process.env.TERM !== 'dumb'
let inputBelow = false // is the input line on screen, under the status line?

// Draws the prompt and whatever the customer has typed so far, starting on the cursor's line.
// ponytail: readline redraws from the row it last drew the prompt on, kept in `prevRows`,
// which its docs do not list. It is reset because the status was erased and the cursor
// moved since. If Node renames it, half-typed text wider than the terminal draws a row off.
function drawPrompt(typing: Interface) {
  Object.assign(typing, { prevRows: 0 })
  typing.prompt(true) // true keeps what was typed
}

// Erases `rowsUp` rows above the cursor and everything below them.
const eraseFrom = (rowsUp: number) => process.stdout.write(`\x1b[${rowsUp}A\r\x1b[J`)

// Takes the status off the screen, with the input line under it, and leaves the cursor where
// the status began. What the customer had typed is kept and drawn again with the next prompt.
function eraseStatus() {
  if (!keyboard || !inputBelow) return void process.stdout.write(ERASE_LINE)
  eraseFrom(keyboard.getCursorPos().rows + 1)
  inputBelow = false
}

// One frame of the status line: 'thinking..' and how many typed-ahead messages are waiting.
function drawStatus(line: string) {
  if (!keyboard) return void process.stdout.write(ERASE_LINE + line)
  if (!inputBelow) {
    process.stdout.write(`${line}\n`)
    drawPrompt(keyboard)
    inputBelow = true
    return
  }
  // Save the cursor, rewrite the line above the input, and put the cursor back, so typing is never disturbed.
  process.stdout.write(`\x1b7\x1b[${keyboard.getCursorPos().rows + 1}A${ERASE_LINE}${line}\x1b8`)
}

// How many typed-ahead messages are waiting, by count: none, one, more. 'N' is the count.
const WAITING_NOTE = ['', ' (N message waiting)', ' (N messages waiting)']

// A line entered while Scout is busy was typed ahead. Readline has just echoed it, so it is
// taken off the screen, and it is written out as 'You: ...' when its turn comes.
// ponytail: its rows are counted by characters. Emoji or CJK text wider than the terminal
// can leave a stray row; measure the display width if that shows up.
function hideTypedAhead(typing: Interface, line: string) {
  const below = Number(inputBelow) // 1 when the line was typed under a status line, 0 when it was pasted
  const width = below * stripVTControlCharacters(typing.getPrompt()).length + line.length // a pasted line has no prompt
  eraseFrom(Math.floor(width / (process.stdout.columns || Infinity)) + 1 + below)
  inputBelow = false
  if (status !== null) showStatus(status) // drawn again, now counting the waiting line
}

// Draws the status line in dim italics, or erases it. Its dots fill in from left to right
// and start over: 'thinking.', 'thinking..', 'thinking...'.
// Piped output gets nothing, so a saved transcript holds no escape codes (ADR 32).
function showStatus(text: string | null) {
  if (!process.stdout.isTTY) return
  clearInterval(dots)
  status = text
  if (text === null) return eraseStatus()

  const words = text.replace(/\.+$/, '') // 'thinking...' → 'thinking'
  let count = 0
  const draw = () => {
    count = (count % 3) + 1 // 1, 2, 3, 1, ...
    drawStatus(styleText(['dim', 'italic'], words + '.'.repeat(count) + WAITING_NOTE[Math.min(waiting, 2)].replace('N', String(waiting))))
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

// The key in a .env file in the start folder, if there is one. It is read before the
// environment because CoderPad exports its own OPENAI_API_KEY, which OpenAI refuses (ADR 79).
function keyFromDotEnv(): string | undefined {
  if (!existsSync('.env')) return undefined
  // file text -> { NAME: value } -> key or undefined. These Node types call the result a
  // plain object, so the cast names its real shape.
  return (parseEnv(readFileSync('.env', 'utf8')) as NodeJS.Dict<string>).OPENAI_API_KEY
}

async function main() {
  const apiKey = keyFromDotEnv() || process.env.OPENAI_API_KEY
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

  const piped = !process.stdin.isTTY
  const typing = createInterface({ input: process.stdin, output: process.stdout })
  if (CAN_MOVE_CURSOR) keyboard = typing
  let thinking = false // true from the moment a line is taken until the next prompt
  typing.on('line', (line) => {
    const ahead = thinking || waiting > 0
    waiting++
    if (ahead && keyboard) hideTypedAhead(typing, line)
  })
  const typedLines = typing[Symbol.asyncIterator]() // one typed line at a time, done on Ctrl+D
  // A keyboard shows its own prompt and echoes what is typed. Input piped from a file or a
  // script does neither, and it ends while Scout is still answering, so each piped line is
  // written out after its prompt. A saved transcript then reads like the chat did.
  // Ctrl+C or Ctrl+D while Scout is thinking means the customer wants to leave, so the app
  // says goodbye at once and does not wait for the model.
  // ponytail: this exit skips the trace line of issued codes. Move the goodbye into runChat
  // behind a cancel signal if that line matters on this path.
  typing.once('close', () => {
    if (!thinking) return
    showStatus(null)
    console.log(GOODBYE)
    process.exit(0)
  })
  // prompt → the next line typed at the keyboard, or null on Ctrl+C or Ctrl+D
  const typedLine = async (prompt: string) => {
    thinking = false
    typing.setPrompt(labelled(prompt))
    drawPrompt(typing) // with anything typed while Scout was answering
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
    typing.close()
  }
}

// A failure that reaches here ends the app with its reason, such as
// "OpenAI 401: Incorrect API key provided: sk-****WXYZ."
main().catch((error: unknown) => stop(`Scout stopped: ${error instanceof Error ? error.message : String(error)}`))
