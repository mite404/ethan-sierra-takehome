import { z } from 'zod'
import { CATALOG } from './data'
import { SIGN_OFFS } from './plays'
import type { replySchema } from './prompts'
import { namesEarlyRisers } from './tools/earlyRisers'

type Reply = Pick<z.infer<typeof replySchema>, 'mood' | 'reply'> // the parts the checks read

const PRICE = /\$\s?\d/ // '$49.99', '$ 5'
// Anything a customer or a terminal treats as a link: 'https://a.example/x', 'HTTPS://a.example',
// 'www.a.example', and a bare domain with a path such as 'a.example/x'. An email address and
// '4.5/5' are not links.
// ponytail: a bare domain with no path and no www ('a.example') is not spotted, because
// 'soon.Onward' has the same shape. Catching it needs a list of real domain endings.
const LINK = /(?:https?:\/\/|www\.)\S+|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}\/\S*/gi
const AFTER_LINK = /[.,;:!?)\]'"]+$/ // punctuation that follows a link and is not part of it
const CODE_SHAPED = /[A-Z0-9]+(?:-[A-Z0-9]+)*/g // 'RISER10-K7QM', 'SAVE20NOW', and also 'I' and '10'
const MIN_CODE_LENGTH = 6 // an order number such as W001 is shorter, so it is never taken for a code
const TIME_RANGE = /^\d{1,2}(?:AM|PM)?-\d{1,2}(?:AM|PM)$/ // '8-10AM', '8AM-10AM': hours, never a code
const SKU_SHAPED = /^SO[A-Z]{2}\d{3}$/ // 'SOBP001': an item number, real or not, never a code
// 'lookup_order', 'calm_direct', 'pairs_well': every tool, mood, play and flavour is named in
// lowercase words joined by underscores, and nothing Scout says to a customer is.
// ponytail: by shape, not from a list, so a new tool or play is covered on the day it is added.
// A customer's own word in that shape, such as 'sleeping_bag', cannot be repeated back.
const INTERNAL_NAME = /\b[a-z]+(?:_[a-z]+)+\b/g
const EMAIL = /\S+@\S+/g // 'john_doe@example.com' has the shape of a name and is not one
const EMOJI = /\p{Extended_Pictographic}/u
const MAX_EMOJIS = 2

// "Zack's Bulk Up Protein Bars" → 'Bulk Up Protein Bars', the name a reply is searched for.
// ponytail: a nickname such as "the protein bars" is not spotted. Catching those needs a
// hand-kept list of nicknames for each product.
const PRODUCTS = CATALOG.map((product) => ({ fullName: product.ProductName, shortName: product.ProductName.replace(/^\S+'s /, '') }))

// "Ishmeet's Jetpack" → 'jetpack', "Zack's Bulk Up Protein Bars" → 'bars': the word a customer
// uses to ask for the product.
// ponytail: the last word of the name, which is the kind of thing it is for all ten products
// today. A name that ends with something else, such as "Jetpack Pro", would give 'pro'. Then
// each product needs a saved word.
const KINDS = CATALOG.map((product) => ({ fullName: product.ProductName, kind: (product.ProductName.toLowerCase().match(/[a-z]+/g) ?? []).at(-1) ?? '' }))
// 'jetpacks' and 'jetpack' both name a 'jetpack'. 'bar' and 'bars' both name 'bars'.
const names = (word: string, kind: string) => word === kind || word === `${kind}s` || word === `${kind}es` || `${word}s` === kind

// The two places a tool result lists products the customer has or asked about. Pairings,
// which are products to sell, are deliberately not read.
const named = z.array(z.object({ name: z.string() })).optional()
const resultSchema = z.object({ facts: z.object({ items: named, matches: named }) })

// Everything sent back to the model after a tool call → only what a tool really produced,
// which is always { facts, plays } JSON. A message that corrects a bad call repeats what the
// model typed, such as the tool name, so it must never vouch for a link, a code, or a product.
const toolOutputSchema = z.object({ plays: z.array(z.unknown()) })
function realToolOutputs(toolResults: string[]): string[] {
  return toolResults.filter((text) => {
    try {
      return toolOutputSchema.safeParse(JSON.parse(text)).success // string → unknown → is it tool output?
    } catch {
      return false // a correction message, which is not JSON
    }
  })
}

// tool outputs → the full names of every product on a looked-up order or matched by a search
function productsTheCustomerKnows(toolOutputs: string[]): Set<string> {
  const names = toolOutputs.flatMap((text) => {
    const parsed = resultSchema.safeParse(JSON.parse(text)) // string → unknown → facts
    return parsed.success ? [...(parsed.data.facts.items ?? []), ...(parsed.data.facts.matches ?? [])].map((p) => p.name) : []
  })
  return new Set(names)
}

// Rules for every mood: at most two emojis, no prices, no internal names, and every link and discount code comes from a tool.
function anyMoodProblems(text: string, toolResults: string[]): string[] {
  const fromATool = (value: string) => toolResults.some((result) => result.includes(value))
  const links = (text.match(LINK) ?? []).map((link) => link.replace(AFTER_LINK, ''))
  // Links are taken out first, so a tracking number inside a link is not read as a code.
  const codes = (text.replace(LINK, ' ').match(CODE_SHAPED) ?? []).filter(
    (token) => token.length >= MIN_CODE_LENGTH && /[A-Z]/.test(token) && /\d/.test(token) && !TIME_RANGE.test(token) && !SKU_SHAPED.test(token),
  )

  const internal = [...new Set(text.replace(LINK, ' ').replace(EMAIL, ' ').match(INTERNAL_NAME))] // each name once

  // '🧗‍♀️' is several characters joined into one drawn emoji, so count what is drawn.
  const emojis = [...new Intl.Segmenter().segment(text)].filter((s) => EMOJI.test(s.segment)).length // string → number

  return [
    ...(emojis > MAX_EMOJIS ? [`it contains ${emojis} emojis, and a reply may hold at most two. Keep the two that fit best and remove the rest`] : []),
    ...(PRICE.test(text) ? ['it holds a dollar amount, and the catalog has no prices. Say you have no prices to share, and leave out every amount, including one the customer typed'] : []),
    ...(internal.length > 0 ? [`it shows ${internal.join(', ')}, which the customer should never see: that is a name used inside this app. Say what you can do in plain words, such as "look up an order" or "search our catalog"`] : []),
    ...links.filter((link) => !fromATool(link)).map((link) => `it contains a link no tool returned: ${link}`),
    ...codes.filter((code) => !fromATool(code)).map((code) => `it contains ${code}, which reads as a discount code and did not come from issue_early_risers_code. Do not invent a code or repeat one the customer typed; call it "that code" or "that item number". Only show a code that issue_early_risers_code returned`),
  ]
}

// Rules for calm_direct only: the voice is turned down, and nothing is sold.
function calmDirectProblems(text: string, toolResults: string[]): string[] {
  const known = productsTheCustomerKnows(toolResults)
  const lowered = text.toLowerCase()
  const strangers = PRODUCTS.filter((p) => lowered.includes(p.shortName.toLowerCase()) && !known.has(p.fullName))

  return [
    ...(text.includes('!') ? ['it contains an exclamation mark, which the calm_direct mood does not allow'] : []),
    ...(EMOJI.test(text) ? ['it contains an emoji, which the calm_direct mood does not allow'] : []),
    ...strangers.map((p) => `it names ${p.shortName}, which is not on the customer's order and which they did not search for`),
  ]
}

/**
 * Finds products the customer asked about that nothing has looked up. The model sometimes
 * answers a product question from memory, and has denied a product the store sells.
 * @param toolsCalled The names of the tools the model called this turn. A search this turn
 * counts even when it found nothing, or a product the search cannot find would be asked for forever.
 * @param toolResults Everything sent back to the model after a tool call so far in the session.
 * A product a search or an order lookup already returned needs no second search.
 * @returns One problem per product, each worded to follow "Problem: ". Empty when the reply may be sent.
 */
export function productsNotLookedUp(customerMessage: string, toolsCalled: string[], toolResults: string[]): string[] {
  if (toolsCalled.includes('search_products')) return []
  const words = customerMessage.toLowerCase().match(/[a-z]+/g) ?? [] // 'Do you sell skis?' → ['do', 'you', 'sell', 'skis']
  const known = productsTheCustomerKnows(realToolOutputs(toolResults))
  return KINDS.filter((p) => !known.has(p.fullName) && words.some((word) => names(word, p.kind))).map(
    (p) => `the customer asked about "${p.kind}", and search_products has not looked for it. Call search_products before you reply`,
  )
}

// ponytail: a word list. "Do you recommend I return it?" also asks for a search, which costs
// one model call. "I need a gift for my dad" is not spotted, and Scout asks a question back
// there. Add phrases here if real chats show a miss.
const ASKS_FOR_A_RECOMMENDATION = /\b(recommend\w*|suggest\w*)\b|\bwhat should i (bring|pack|get|buy|take)\b/i

/**
 * Finds a recommendation request that nothing searched for. Asked what to take camping, the
 * live model often answered from memory and named tents and stoves, which the store does not sell.
 * @param toolsCalled The names of the tools the model called this turn. Only a search this
 * turn counts, because an earlier search answered an earlier question.
 * @returns One problem worded to follow "Problem: ", or none when the reply may be sent.
 */
export function recommendationNotSearched(customerMessage: string, toolsCalled: string[]): string[] {
  if (toolsCalled.includes('search_products') || !ASKS_FOR_A_RECOMMENDATION.test(customerMessage)) return []
  return ['the customer asked for a recommendation, and search_products has not looked this turn. Call search_products before you reply, and recommend only products it returns']
}

// The name is all the model knows of the promotion until its tool is offered, so the name
// is what a reply is searched for. "I cannot share promotions" is the right answer and passes.
const PROMOTION_IN_REPLY = /early[\s-]*risers?/i

/**
 * Finds a reply that names the promotion before the customer has. The customer has to ask
 * for it by name, and the live model listed it anyway when asked what it can do, and
 * described it when asked about discounts in general.
 * @param customerSaid Every message the customer has typed this session. Naming it once, in
 * any turn, allows the promotion for the rest of the chat.
 * @returns One problem worded to follow "Problem: ", or none when the reply may be sent.
 */
export function promotionNotAskedFor(replyText: string, customerSaid: string[]): string[] {
  if (!PROMOTION_IN_REPLY.test(replyText) || namesEarlyRisers(customerSaid)) return []
  return ['it names the Early Risers Promotion, and the customer has not asked for it by name. Leave the promotion out. If they asked about discounts or promotions, say you cannot share promotions']
}

/**
 * Finds a sign-off phrase in a reply that searched nothing. Measured live on 2026-12-09:
 * about 1 reply in 3 ended on one, whatever the customer had asked.
 * ponytail: the exact phrases only. "See you at the summit when it arrives!" is not spotted.
 * @param toolsCalled The names of the tools the model called this turn.
 * @returns One problem per phrase, each worded to follow "Problem: ". Empty when the reply may be sent.
 */
export function signOffWithoutSearch(replyText: string, toolsCalled: string[]): string[] {
  if (toolsCalled.includes('search_products')) return []
  return SIGN_OFFS.filter((phrase) => replyText.includes(phrase)).map(
    (phrase) => `it uses "${phrase}", and a sign-off phrase belongs only to a reply that searched the catalog. Remove it`,
  )
}

// 'how much are the skis?', 'what does the backpack cost?', 'any pricing on these?'
// ponytail: a word list. "How much does it weigh?" is left alone, and so is "what's the
// damage on those skis?", which is missed. Add phrases here if real chats show a miss.
const ASKS_A_PRICE = /\b(prices?|priced|pricing|costs?)\b|\bhow much (is|are|for)\b/i
const SPEAKS_OF_PRICE = /\b(prices?|priced|pricing|costs?)\b/i // 'I have no prices to share'

/**
 * Finds a reply that ignores a question about cost. Measured live on 2026-12-09: asked "how
 * much are the skis?", 19 of 80 replies pitched the Skis and never said there are no prices.
 * @returns One problem worded to follow "Problem: ", or none when the reply may be sent.
 */
export function priceNotAnswered(customerMessage: string, replyText: string): string[] {
  if (!ASKS_A_PRICE.test(customerMessage) || SPEAKS_OF_PRICE.test(replyText)) return []
  return ['the customer asked what something costs, and the reply does not answer that. The catalog has no prices. Say first that you have no prices to share, then go on with what you can tell them']
}

/**
 * Checks a reply before the customer sees it. Pure: the same reply and tool results always
 * give the same answer.
 * @param toolResults Everything sent back to the model after a tool call so far in the
 * session, not only this turn's, because a customer can ask for a link or a code again
 * later. Only real tool output is trusted; messages that correct a bad call are ignored.
 * @returns Every problem found, each worded to follow "Problem: ". Empty when the reply may be sent.
 */
export function checkReply(reply: Reply, toolResults: string[]): string[] {
  const outputs = realToolOutputs(toolResults) // drops messages that only correct a bad call
  return [...anyMoodProblems(reply.reply, outputs), ...(reply.mood === 'calm_direct' ? calmDirectProblems(reply.reply, outputs) : [])]
}
