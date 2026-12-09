import type { createAgent } from './agent'
import type { Session } from './session'

// Fixed text, printed by code and never written by the model. The promo is left out on
// purpose: Scout does not bring it up unasked.
const GREETING = "Scout here, from Sierra Outfitters. 🏔️ Ask me about an order or our gear. Type 'quit' when you're done."
const GOODBYES = ['Happy trails! 🌲', 'Send it! ⛰️']
const PROMPT = 'You: '
const THINKING = 'thinking...' // the status during a model call. A tool call shows the tool's own phrase.
// Plain on purpose, and never holds the cause: that goes to the log.
const RETRY_OFFER = 'Scout: Sorry, I lost my connection for a moment. Would you like me to retry? (y/n)'
// A longer line is refused before any model call: a 200,000-character line took 53 seconds to answer.
const MAX_MESSAGE_LENGTH = 2000
// At most this many messages reach the model in any stretch of this long. More are asked to wait.
const MAX_MESSAGES = 10
const WINDOW_MS = 30_000
const SLOW_DOWN = 'Scout: My forearms are absolutely pumped! 🥵... Give me a moment to recuperate, then send that again.'
// After a calm reply: that mood allows no emoji and no exclamation mark, and a line printed by code keeps to it.
const CALM_GOODBYE = 'Take care.'
const CALM_SLOW_DOWN = 'Scout: I need a moment to catch up. Please send that again shortly.'
const TOO_LONG = 'Scout: That one is too long for me to read. Could you send it again in 2,000 characters or fewer?'

// A rejected API key fails the same way on every message, so the chat cannot carry on.
const keyWasRejected = (error: unknown) => error instanceof Error && 'status' in error && error.status === 401

// (typed line, the message a retry was just offered for) → the message to send, or null for
// none. Right after an offer, 'y' means the offered message and 'n' means nothing. Anything
// else, and every line when no offer is open, is a message of its own.
function messageToSend(line: string, offered: string | null): string | null {
  if (offered === null) return line
  const answer = line.toLowerCase()
  if (answer === 'n' || answer === 'no') return null
  return answer === 'y' || answer === 'yes' ? offered : line
}

// (message, when each message of the last 30 seconds was sent, was Scout's latest reply calm?)
// → the fixed line that refuses it, or null when it may go to Scout
function refusalFor(message: string, recent: number[], calm: boolean): string | null {
  if (message.length > MAX_MESSAGE_LENGTH) return TOO_LONG
  if (recent.length < MAX_MESSAGES) return null
  return calm ? CALM_SLOW_DOWN : SLOW_DOWN
}

// (the mood of Scout's latest reply, whether the chat was calm before it) → is the chat calm now?
// The apology response has no mood, and leaves things as they were.
const calmAfter = (mood: string | null, was: boolean): boolean => (mood === null ? was : mood === 'calm_direct')

/**
 * Picks the line Scout leaves on. Each of the two goodbyes gets half of the draws.
 * @param random The draw, from 0 up to and not including 1. The real dice unless a test passes its own.
 */
export const goodbye = (random: () => number = Math.random): string => GOODBYES[Math.floor(random() * GOODBYES.length)]

// (is the chat calm?, the draw) → the line Scout leaves on
const farewell = (calm: boolean, random?: () => number): string => (calm ? CALM_GOODBYE : goodbye(random))

/**
 * Runs one chat from the greeting to the goodbye: asks for a line, hands it to Scout, prints
 * the reply, and repeats. It ends when the customer types `quit` or closes the input, or
 * when a tool closes the session. Then Scout's reply has said why, so no goodbye follows.
 * When a model call fails, the customer is offered a retry: `y` sends the same message
 * again, `n` drops it, and anything else is taken as a new message.
 * A message over 2,000 characters is refused in one fixed line and never reaches Scout.
 * So is an eleventh message inside 30 seconds, which is asked to wait.
 * @param options.session The chat's shared state. Only `closed` is read.
 * @param options.ask Shows the prompt and waits for one typed line. Resolves to null once
 * the input is closed, such as by Ctrl+D.
 * @param options.print Prints one line for the customer.
 * @param options.showStatus Shows one short line saying what Scout is doing while the
 * customer waits, replacing the one before it. Null erases it, which always happens
 * before anything is printed.
 * @param options.log Writes one line for whoever runs the app: the cause of a failed call,
 * and every trace line.
 * @param options.now The clock for counting messages, in milliseconds. The real clock unless
 * a test passes its own.
 * @param options.random The draw that picks the goodbye. The real dice unless a test passes its own.
 * @param options.trace Also logs what happened inside each turn: every tool call with its
 * result, every rejected reply with what the model was told, and the mood of the reply.
 * When the chat ends it logs every promo code the session issued.
 * @throws The failure of a model call whose API key was rejected.
 */
export async function runChat(options: {
  agent: ReturnType<typeof createAgent>
  session: Session
  ask: (prompt: string) => Promise<string | null>
  print: (line: string) => void
  showStatus: (text: string | null) => void
  log: (line: string) => void
  now?: () => number
  random?: () => number
  trace?: boolean
}): Promise<void> {
  const { now = Date.now } = options
  // One trace line. The status line is erased first, so the two never share a line.
  const trace = (line: string) => {
    if (!options.trace) return
    options.showStatus(null)
    options.log(`[trace] ${line}`)
  }
  options.print(GREETING)
  let calm = false // did Scout's latest reply use the calm mood?
  // message → was it answered? A failed call logs its cause and offers the customer a retry.
  const answered = async (message: string): Promise<boolean> => {
    try {
      // message → Scout's reply. Each step the loop reports becomes the status line.
      // The steps reported after the fact are for the trace, and leave the status line alone.
      const { mood, reply } = await options.agent.turn(message, (step) => {
        if (step.step === 'model') options.showStatus(THINKING)
        if (step.step === 'tool') options.showStatus(step.status)
        if (step.step === 'tool_result') trace(`${step.name}(${step.args}) -> ${step.result}`)
        if (step.step === 'rejected') trace(`rejected: ${step.reply} | told: ${step.told}`)
      })
      options.showStatus(null)
      calm = calmAfter(mood, calm)
      trace(`mood: ${mood ?? 'none (apology response)'}`)
      options.print(`Scout: ${reply}`)
      options.print('') // a blank line, so each side of the chat stands apart
      return true
    } catch (error) {
      options.showStatus(null)
      if (keyWasRejected(error)) throw error
      options.log(error instanceof Error ? error.message : String(error))
      options.print(RETRY_OFFER)
      options.print('')
      return false
    }
  }

  let offered: string | null = null // the message a retry was just offered for
  let sentAt: number[] = [] // when each message of the last 30 seconds went to Scout
  for (;;) {
    const typed = await options.ask(PROMPT) // one line, or null on Ctrl+D
    const message = typed?.trim() // '  quit  ' → 'quit'
    if (message === undefined || message.toLowerCase() === 'quit') break
    if (message === '') continue // nothing to answer

    const toSend: string | null = messageToSend(message, offered)
    const wasOffered: string | null = offered
    offered = null
    if (toSend === null) continue
    const time = now()
    sentAt = sentAt.filter((sent) => time - sent < WINDOW_MS) // drop what has left the window
    const refusal = refusalFor(toSend, sentAt, calm)
    if (refusal !== null) {
      options.print(refusal)
      options.print('')
      offered = wasOffered // a refused line answers nothing, so a "y" typed again still retries
      continue
    }
    sentAt.push(time)
    if (!(await answered(toSend))) offered = toSend
    if (options.session.closed) break
  }
  if (!options.session.closed) options.print(farewell(calm, options.random)) // a tool that closed the chat has had Scout say why
  trace(`issued codes: ${JSON.stringify(options.session.issuedCodes)}`)
}
