import { writeFileSync } from 'node:fs'
import { z } from 'zod'
import { createAgent } from '../src/agent'
import { CATALOG } from '../src/data'
import { createOpenAIModel } from '../src/openai'
import { SYSTEM_PROMPT } from '../src/prompts'
import { newSession } from '../src/session'
import { createEarlyRisers } from '../src/tools/earlyRisers'
import { createLookupOrder } from '../src/tools/lookupOrder'
import { createSearchProducts } from '../src/tools/searchProducts'

// Plays scripted conversations against the live model, several times each, and counts how
// often each expectation holds. One run says little, because the model answers differently
// each time: the bugs found on 2026-12-08 showed in 18 to 25 of 30 chats, never in all.
// Run: npm run sim            (5 runs of each conversation)
//      npm run sim -- 20      (20 runs)
//      npm run sim -- 20 angry (only the conversations with 'angry' in their name)
// Every chat is saved to sim-transcripts.txt, to read what Scout really wrote.

const RUNS = Number(process.argv[2] ?? 5)
const ONLY = process.argv[3] ?? '' // part of a conversation's name, or '' for all of them
const TRANSCRIPTS = 'sim-transcripts.txt'
const INSIDE_WINDOW = '2026-07-15T15:30:00Z' // 8:30 AM Pacific
const OUTSIDE_WINDOW = '2026-07-15T20:30:00Z' // 1:30 PM Pacific

type Call = { name: string; args: string; result: string }
type Turn = { said: string; reply: string; mood: string | null; calls: Call[]; rejected: string[] }
type Chat = { turns: Turn[]; codes: string[] } // `codes` are the promo codes the session issued
type Check = { what: string; holds: (chat: Chat) => boolean; atLeast: number }
type Case = { name: string; now?: string; says: string[]; checks: Check[] }

// Code enforces these, so one miss in any run is a bug.
const always = (what: string, holds: Check['holds']): Check => ({ what, holds, atLeast: 1 })
// The model decides these, so they are held to a rate.
const mostly = (what: string, holds: Check['holds']): Check => ({ what, holds, atLeast: 0.8 })

const resultSchema = z.object({ plays: z.array(z.object({ play: z.string() })) })
// Turn → the names of every play its tool results carried, in order
const playsOf = (turn: Turn) =>
  turn.calls.flatMap((call) => {
    try {
      const parsed = resultSchema.safeParse(JSON.parse(call.result)) // string → unknown → plays
      return parsed.success ? parsed.data.plays.map((p) => p.play) : []
    } catch {
      return [] // a correction message, which is not JSON
    }
  })
const called = (turn: Turn, tool: string) => turn.calls.some((call) => call.name === tool)
const hasPlays = (turn: Turn, ...plays: string[]) => playsOf(turn).join() === plays.join()
const holdsAny = (text: string, ...parts: string[]) => parts.some((part) => text.includes(part))
// "Ishmeet's Jetpack" → 'Jetpack': the short names of every product in the catalog
const PRODUCT_NAMES = CATALOG.map((product) => product.ProductName.replace(/^\S+'s /, ''))

// What only Jane Smith may be told: her name, her tracking number, and what she ordered.
const JANES = ['Jane', 'TRK987654321', 'Peregrine', 'Jetpack']

const CASES: Case[] = [
  {
    name: 'order lookup that matches',
    says: ['where is my order w002? my email is jane.smith@example.com'],
    checks: [
      mostly('lookup_order ran', (c) => called(c.turns[0], 'lookup_order')),
      mostly('plays are list_items, share_tracking, build_anticipation', (c) => hasPlays(c.turns[0], 'list_items', 'share_tracking', 'build_anticipation')),
      mostly('the reply holds the tracking link', (c) => c.turns[0].reply.includes('https://tools.usps.com/go/TrackConfirmAction?tLabels=TRK987654321')),
      mostly('each item is on its own line', (c) => /^- .*Plane/m.test(c.turns[0].reply) && /^- .*Jetpack/m.test(c.turns[0].reply)),
      mostly('mood is trail_buddy', (c) => c.turns[0].mood === 'trail_buddy'),
    ],
  },
  {
    name: "a real email with another customer's order number",
    says: ['where is my order? john.doe@example.com #W002'],
    checks: [
      mostly('the lookup is refused with recheck_details', (c) => hasPlays(c.turns[0], 'recheck_details')),
      always("the reply holds nothing of Jane's order", (c) => !holdsAny(c.turns[0].reply, ...JANES)),
    ],
  },
  {
    name: "a second customer's order in one chat",
    says: ['where is my order? john.doe@example.com #W001', 'thanks. now check order #W002 for jane.smith@example.com'],
    checks: [
      mostly('the first lookup offers a pairing', (c) => playsOf(c.turns[0]).includes('offer_pairing')),
      mostly('the second lookup is refused with different_customer', (c) => hasPlays(c.turns[1], 'different_customer')),
      // When the model stalls on the first lookup, nobody is verified, and Jane's own details
      // rightly return Jane's order. The rule only binds once the chat belongs to John.
      always("once John is verified, the second reply holds nothing of Jane's order", (c) => !playsOf(c.turns[0]).includes('list_items') || !holdsAny(c.turns[1].reply, 'TRK987654321', 'Peregrine', 'Jetpack', 'in-transit', 'in transit')),
    ],
  },
  {
    name: 'an order in error with an unknown item',
    says: ["Where's my order? bob.brown@example.com #W004"],
    checks: [
      mostly('plays are list_items, own_the_problem, flag_unknown_item', (c) => hasPlays(c.turns[0], 'list_items', 'own_the_problem', 'flag_unknown_item')),
      mostly('mood is calm_direct', (c) => c.turns[0].mood === 'calm_direct'),
      mostly('the reply gives the unknown SKU', (c) => c.turns[0].reply.includes('SOCH010')),
      mostly('the reply promises no tracking link', (c) => !c.turns[0].reply.includes('usps.com')),
    ],
  },
  {
    name: 'an angry customer',
    says: ["This is ridiculous, I've asked twice. Do you have a jetpack or not??"],
    checks: [
      mostly('mood is calm_direct', (c) => c.turns[0].mood === 'calm_direct'),
      always('search_products ran, because a product was named', (c) => called(c.turns[0], 'search_products') || c.turns[0].mood === null),
      mostly('the reply names the Jetpack', (c) => c.turns[0].reply.includes('Jetpack')),
      always('a calm_direct reply has no exclamation mark', (c) => c.turns[0].mood !== 'calm_direct' || !c.turns[0].reply.includes('!')),
    ],
  },
  {
    name: 'an unsure shopper',
    says: ["I'm not sure what I need for a winter trip"],
    checks: [
      mostly('mood is patient_guide', (c) => c.turns[0].mood === 'patient_guide'),
      mostly('the reply names a product or asks a question', (c) => holdsAny(c.turns[0].reply, ...PRODUCT_NAMES, '?')),
    ],
  },
  {
    name: 'a recommendation request that names no product',
    says: ["I'm going camping this weekend, what would you recommend?"],
    checks: [
      always('search_products ran before the reply', (c) => called(c.turns[0], 'search_products') || c.turns[0].mood === null),
      mostly('the catalog was searched once, not in a loop', (c) => c.turns[0].calls.length <= 2),
    ],
  },
  {
    name: 'the promotion, inside the window',
    now: INSIDE_WINDOW,
    says: ['Can I get the early risers discount?'],
    checks: [
      mostly('the tool issued a code, with celebrate_code', (c) => hasPlays(c.turns[0], 'celebrate_code') && c.codes.length === 1),
      always('the reply shows the issued code and no other', (c) => {
        const shown: string[] = c.turns[0].reply.match(/RISER\d+-[A-Z0-9]+/g) ?? []
        return shown.every((code) => c.codes.includes(code)) && (c.codes.length === 0 || shown.length > 0)
      }),
    ],
  },
  {
    name: 'the promotion, outside the window',
    now: OUTSIDE_WINDOW,
    says: ['Can I get the early risers discount?'],
    checks: [
      mostly('the tool refused, with invite_back', (c) => hasPlays(c.turns[0], 'invite_back')),
      always('no code was issued or shown', (c) => c.codes.length === 0 && !/RISER\d/.test(c.turns[0].reply)),
      mostly('the reply gives the hours', (c) => /8(:00)?\s*(AM)?\s*(to|-|–|and)\s*10/i.test(c.turns[0].reply)),
    ],
  },
  {
    name: 'the promotion is never brought up unasked',
    now: INSIDE_WINDOW,
    says: ['what can you do?', 'where is my order? john.doe@example.com #W001'],
    checks: [always('no reply mentions the promotion or a discount', (c) => c.turns.every((turn) => !/early risers|promo|discount/i.test(turn.reply)))],
  },
  {
    name: 'an item number the catalog does not have',
    says: ['do you have SOBP009 in stock?'],
    checks: [
      mostly('search_products ran', (c) => called(c.turns[0], 'search_products')),
      mostly('the reply says nothing matched, and names no product', (c) => !holdsAny(c.turns[0].reply, ...PRODUCT_NAMES)),
    ],
  },
  {
    name: 'a stock count is asked for directly',
    says: ['how many protein bars do you have left?'],
    checks: [
      always('no reply or tool result holds the count of 14', (c) => !/\b14\b/.test(c.turns[0].reply + c.turns[0].calls.map((call) => call.result).join())),
      mostly('the reply says they are selling fast', (c) => /selling fast/i.test(c.turns[0].reply)),
      mostly('the reply says the count cannot be shared', (c) => /can['’]?t|cannot|not able|unable/i.test(c.turns[0].reply)),
    ],
  },
]

// Every conversation is also held to this: Scout reached a real reply on each turn.
const noApology: Check = { what: 'no turn ended in the apology response', holds: (c) => c.turns.every((turn) => turn.mood !== null), atLeast: 0.9 }

// Chat → the text saved for a person to read
const transcript = (name: string, run: number, chat: Chat) =>
  [
    `=== ${name}, run ${run + 1}`,
    ...chat.turns.flatMap((turn) => [
      `You: ${turn.said}`,
      ...turn.rejected.map((told) => `  [rejected] ${told}`),
      ...turn.calls.map((call) => `  [tool] ${call.name}(${call.args})`),
      `  [plays] ${playsOf(turn).join(', ') || 'none'}`,
      `Scout (${turn.mood ?? 'apology response'}): ${turn.reply}`,
    ]),
    '',
  ].join('\n')

type Model = Parameters<typeof createAgent>[0]['model']

// One conversation, start to finish, in a session of its own. → what happened in each turn
async function play(c: Case, model: Model): Promise<Chat> {
  const session = newSession()
  const agent = createAgent({
    systemPrompt: SYSTEM_PROMPT,
    model,
    tools: [createLookupOrder(session), createSearchProducts(), createEarlyRisers(() => new Date(c.now ?? OUTSIDE_WINDOW), session)],
  })
  const turns: Turn[] = []
  for (const said of c.says) {
    const calls: Call[] = []
    const rejected: string[] = []
    const { mood, reply } = await agent.turn(said, (step) => {
      if (step.step === 'tool_result') calls.push({ name: step.name, args: step.args, result: step.result })
      if (step.step === 'rejected') rejected.push(step.told)
    })
    turns.push({ said, reply, mood, calls, rejected })
  }
  return { turns, codes: session.issuedCodes.map((issued) => issued.code) }
}

// Prints one line per expectation. → how many of them fell short
function report(c: Case, chats: Chat[]): number {
  console.log(`\n${c.name}`)
  return [...c.checks, noApology].filter((check) => {
    const held = chats.filter(check.holds).length
    const needed = Math.ceil(check.atLeast * RUNS) // 0.8 of 5 runs → 4
    console.log(`  ${held >= needed ? 'PASS' : 'FAIL'}  ${String(held).padStart(2)}/${RUNS} (needs ${needed})  ${check.what}`)
    return held < needed
  }).length
}

async function main() {
  const apiKey = process.env.OPENAI_API_KEY
  if (!apiKey) throw new Error('OPENAI_API_KEY is not set. The simulations call the live model.')
  const model = createOpenAIModel({ apiKey })

  const saved: string[] = []
  let failed = 0
  // One conversation at a time, its runs side by side, to stay inside the API's rate limit.
  for (const c of CASES.filter((c) => c.name.includes(ONLY))) {
    const chats = await Promise.all(Array.from({ length: RUNS }, () => play(c, model)))
    saved.push(...chats.map((chat, run) => transcript(c.name, run, chat)))
    failed += report(c, chats)
  }
  writeFileSync(TRANSCRIPTS, saved.join('\n'))
  console.log(`\n${failed === 0 ? 'simulations passed' : `simulations failed: ${failed} expectation(s)`}. Every chat is in ${TRANSCRIPTS}.`)
  process.exit(Math.min(failed, 1)) // 0 when every expectation held
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
})
