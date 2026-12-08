import { z } from 'zod'
import { CATALOG, ORDERS, type Order, type Product } from '../data'
import { emailNotTyped, orderPlays, pairingsFor, REFUSAL_PLAYS } from '../plays'
import { newSession, type Session } from '../session'
import { defineTool } from '../tool'

const MAX_REFUSALS = 3
const MAX_PAIRINGS = 2
const TRACKING_URL = 'https://tools.usps.com/go/TrackConfirmAction?tLabels='

// ' John.Doe@Example.COM ' → 'john.doe@example.com'
const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/g // 'jane@example.com', loosely: the tool decides if it is right
// Sent to the model while the tool is held back. The wording is in docs/SYSTEM_PROMPT.md section 3.
const NOT_OFFERED_NOTE =
  'lookup_order is not offered yet, because the customer has not given both an email address and an order number. If they ask about an order, ask for the one that is missing, without calling a tool. If they ask about anything else, answer that as usual.'
const normalizeEmail = (email: string) => email.trim().toLowerCase()

// Did the customer type this email? An address that is only part of a longer one they typed,
// such as one@example.com inside wrong.one@example.com, does not count.
const typedBy = (customerSaid: string[], email: string) =>
  new RegExp(`(?<![a-z0-9._+-])${email.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-z0-9])`).test(customerSaid.join(' ').toLowerCase())

// 'w001', 'W001', ' #w001 ' → '#W001'
const normalizeOrderNumber = (orderNumber: string) => `#${orderNumber.trim().replace(/^#/, '').toUpperCase()}`

// Product → the only two fields an order result carries about a product (ADR 33)
const toRef = (product: Product) => ({ sku: product.SKU, name: product.ProductName })

// Order → what the model may say about it
function orderFacts(order: Order) {
  // A SKU is known only when it equals a catalog SKU character for character.
  const known = order.ProductsOrdered.flatMap((sku) => CATALOG.find((p) => p.SKU === sku) ?? []) // SKU[] → Product[]
  const unknownSkus = order.ProductsOrdered.filter((sku) => !CATALOG.some((p) => p.SKU === sku))
  // Pairings stay empty until the order is delivered, so there is nothing to sell early.
  const pairings = order.Status === 'delivered' ? pairingsFor(known, MAX_PAIRINGS) : []

  return {
    status: order.Status,
    items: known.map(toRef),
    unknownSkus,
    trackingUrl: order.TrackingNumber === null ? null : TRACKING_URL + order.TrackingNumber,
    pairings: pairings.map(toRef),
  }
}

/**
 * Makes the `lookup_order` tool for one session. Call it once per session: the tool holds
 * that session's refusal count and writes its verified email to `session`. The model can
 * neither read nor set either.
 * @param session The chat's shared state. Left out, the tool gets one of its own.
 */
export function createLookupOrder(session: Session = newSession()) {
  // ponytail: in-memory counter, resets when the CLI restarts. The real control is a rate limit at the order API.
  let refusals = 0

  // Counts one refused lookup and picks its plays: the second adds a warning, the third ends lookups.
  // A refusal carries no facts, so the model holds nothing about any order (ADR 25).
  const refuse = (play: 'recheck_details' | 'different_customer') => {
    refusals += 1
    if (refusals >= MAX_REFUSALS) {
      session.closed = true // the chat ends once Scout has said why
      return { facts: null, plays: [REFUSAL_PLAYS.too_many_attempts] }
    }
    const warning = refusals === MAX_REFUSALS - 1 ? [REFUSAL_PLAYS.last_attempt_warning] : []
    return { facts: null, plays: [REFUSAL_PLAYS[play], ...warning] }
  }

  return defineTool({
    name: 'lookup_order',
    description:
      "Looks up one order by the customer's email and order number, and returns its status, items, and tracking link. Call it only when the customer has given both. Both must match the same order.",
    status: 'checking your order...',
    schema: z.strictObject({
      email: z.string().describe("The customer's email as they typed it, such as jane@example.com."),
      orderNumber: z.string().describe("The order number, copied from the customer's message in whatever form they typed it. The tool accepts it with or without the # and in any letter case, so w002, W002, and #W002 all find the same order."),
    }),
    // Offered only once the customer has typed an email and something with a digit that is
    // not part of that email. Given one of the two, the model used to call the tool with a
    // made-up value, and the refusal cost the customer an attempt. This reads the customer's
    // text only, never the orders: a free check against real order numbers would let
    // someone find a valid one without spending an attempt (ADR 50).
    notOfferedNote: NOT_OFFERED_NOTE,
    offeredWhen: (customerSaid) => {
      const typed = customerSaid.join(' ')
      const withoutEmails = typed.replace(EMAIL, ' ') // 'jane99@example.com #W002' → '  #W002'
      return withoutEmails !== typed && /\d/.test(withoutEmails) // an email was there, and a digit is left
    },
    run: (args, _calm, customerSaid) => {
      // Every check here runs before any order data is read.
      if (refusals >= MAX_REFUSALS) return { facts: null, plays: [REFUSAL_PLAYS.too_many_attempts] }

      // Only an email the customer typed can cost them an attempt. Live, the model turned
      // wrong.one@example.com into wrong@example.com, and that refusal was counted.
      const email = normalizeEmail(args.email)
      if (!typedBy(customerSaid, email)) return { facts: null, plays: [emailNotTyped(email)] }
      if (session.verifiedEmail !== null && email !== session.verifiedEmail) return refuse('different_customer')

      // Email and order number must match the same record.
      const orderNumber = normalizeOrderNumber(args.orderNumber)
      const order = ORDERS.find((o) => normalizeEmail(o.Email) === email && o.OrderNumber === orderNumber)
      if (!order) return refuse('recheck_details')

      session.verifiedEmail = email // the first successful lookup binds the session
      const facts = orderFacts(order) // Order → facts
      return { facts, plays: orderPlays(facts) } // facts → plays
    },
  })
}
