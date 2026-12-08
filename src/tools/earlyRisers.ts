import { randomInt } from 'node:crypto'
import { z } from 'zod'
import { EARLY_RISERS_PLAYS } from '../plays'
import { newSession, type Session } from '../session'
import { defineTool } from '../tool'

// The whole promotion. The window is start hour inclusive, end hour exclusive, in `timeZone`.
const PROMO = { codeWord: 'RISER', percentOff: 10, timeZone: 'America/Los_Angeles', startHour: 8, endHour: 10 }
type Promo = typeof PROMO

// Leaves out I, O, 0, and 1, which are easy to misread when typed at checkout.
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const CODE_SUFFIX_LENGTH = 4

// Date → the hour (0 to 23) and minute on a wall clock in the promotion's time zone
function wallClock(promo: Promo, now: Date) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: promo.timeZone, hourCycle: 'h23', hour: '2-digit', minute: '2-digit' }).formatToParts(now)
  const part = (type: string) => Number(parts.find((p) => p.type === type)?.value) // '08' → 8
  return { hour: part('hour'), minute: part('minute') }
}

// Pure: the same promo and instant always give the same answer. Nothing else decides the window.
function isOpen(promo: Promo, now: Date): boolean {
  const { hour } = wallClock(promo, now) // Date → hour in Pacific
  return hour >= promo.startHour && hour < promo.endHour
}

// (19, 5) → { time: '7:05', half: 'PM' }. One helper writes every time the customer sees.
function twelveHour(hour: number, minute = 0) {
  return { time: `${hour % 12 || 12}:${String(minute).padStart(2, '0')}`, half: hour < 12 ? 'AM' : 'PM' }
}

// Date → '7:59 AM'
function clockLabel(promo: Promo, now: Date): string {
  const { hour, minute } = wallClock(promo, now)
  const { time, half } = twelveHour(hour, minute)
  return `${time} ${half}`
}

// Promo → '8:00 to 10:00 AM Pacific Time'. AM or PM is written once when both ends share it,
// and the zone's name comes from `timeZone`, so changing PROMO changes this text with it.
function windowLabel(promo: Promo): string {
  const start = twelveHour(promo.startHour)
  const end = twelveHour(promo.endHour)
  const zone = new Intl.DateTimeFormat('en-US', { timeZone: promo.timeZone, timeZoneName: 'longGeneric' })
    .formatToParts()
    .find((p) => p.type === 'timeZoneName')?.value
  return `${start.time}${start.half === end.half ? '' : ` ${start.half}`} to ${end.time} ${end.half} ${zone}`
}

// → 'RISER10-K7QM'
// ponytail: random, so two sessions can draw the same code (1 in about a million). A real
// promotion would have the checkout system issue and record each code.
function newCode(promo: Promo): string {
  const suffix = Array.from({ length: CODE_SUFFIX_LENGTH }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('')
  return `${promo.codeWord}${promo.percentOff}-${suffix}`
}

// Sent to the model while the tool is held back. The wording is in docs/SYSTEM_PROMPT.md section 3.
const NOT_OFFERED_NOTE =
  'issue_early_risers_code is not offered yet, because the customer has not asked for the Early Risers Promotion by name. If they ask about discounts or promotions without naming one, say you cannot share promotions and offer to help with an order or gear. Do not name or describe any promotion. If they ask about anything else, answer that as usual.'

/**
 * Has the customer asked for the promotion by name? The brief issues a code only to a
 * customer who "explicitly requests an Early Risers promotion", so they must already know
 * of it. Any message that holds both words counts, in either order and however spaced or
 * capitalised: 'Early Risers', 'early-riser', 'EARLYRISERS', 'the risers early deal'.
 * @param customerSaid Every message the customer has typed this session. Asking once, in
 * any turn, counts for the rest of the chat.
 */
// ponytail: two substrings, so a misspelling such as 'erly rizers' is not spotted, and "I'm an
// early riser" counts though it asks for nothing. Add spellings here if real chats show a miss.
export function namesEarlyRisers(customerSaid: string[]): boolean {
  return customerSaid.some((said) => /early/i.test(said) && /riser/i.test(said))
}

// SCOUT_NOW, when set, stops the clock at that instant for a demo. Otherwise the real clock.
function defaultClock(): () => Date {
  const fixed = process.env.SCOUT_NOW
  if (fixed === undefined) return () => new Date()
  const instant = new Date(fixed) // string → Date
  if (Number.isNaN(instant.getTime())) throw new Error(`SCOUT_NOW is not a date: "${fixed}". Use a form like 2026-07-15T15:30:00Z.`)
  return () => instant
}

/**
 * Makes the `issue_early_risers_code` tool for one session. Call it once per session: the
 * tool holds the code that session was issued, so asking again returns the same one.
 * Each code it issues is also written to `session.issuedCodes`, with the verified email if
 * the customer has looked up an order. That email never goes into the tool's result.
 * @param now The clock. Tests pass a stopped one; left out, it is `SCOUT_NOW` or the real clock.
 * @param session The chat's shared state. Left out, the tool gets one of its own.
 * @throws If no clock is passed and `SCOUT_NOW` is set to something that is not a date.
 */
export function createEarlyRisers(now: () => Date = defaultClock(), session: Session = newSession()) {
  let issued: string | null = null // this session's code, kept after the window closes
  const window = windowLabel(PROMO) // Promo → '8:00 to 10:00 AM Pacific Time'

  return defineTool({
    name: 'issue_early_risers_code',
    description:
      `Issues the customer's ${PROMO.percentOff}% Early Risers discount code. It works only from ${window}; outside those hours it returns the hours and no code. Call it only after the customer asks for the Early Risers Promotion by name. Takes no arguments.`,
    status: 'checking the clock...',
    schema: z.strictObject({}),
    // The model is not handed the tool until the customer names the promotion, so no wording
    // of a prompt and no persuasion can issue a code for "any discounts?".
    notOfferedNote: NOT_OFFERED_NOTE,
    offeredWhen: namesEarlyRisers,
    run: () => {
      const instant = now() // one reading, so the window check and the label agree
      if (issued === null && isOpen(PROMO, instant)) {
        issued = newCode(PROMO)
        // The email is whoever is verified at this moment; a later order lookup does not fill it in.
        session.issuedCodes.push({ code: issued, issuedAt: instant.toISOString(), email: session.verifiedEmail })
      }

      const facts = { code: issued, percentOff: PROMO.percentOff, window, nowPacific: clockLabel(PROMO, instant) }
      return { facts, plays: [issued === null ? EARLY_RISERS_PLAYS.invite_back : EARLY_RISERS_PLAYS.celebrate_code] }
    },
  })
}
