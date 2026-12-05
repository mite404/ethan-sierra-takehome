import { CATALOG, type Order, type Product } from './data'
import type { Play } from './tool'

// The trigger tables from docs/TRIGGERS.md as data. Code picks the plays; the model
// only decides how to say them.

// What lookup_order tells the model about one verified order.
type ProductRef = { sku: string; name: string }
type OrderFacts = {
  status: Order['Status']
  items: ProductRef[]
  unknownSkus: string[]
  trackingUrl: string | null
  pairings: ProductRef[]
}

// One row of a trigger table: when the facts match, attach the play.
type OrderRule = { when: (facts: OrderFacts) => boolean; attach: Play }

// Rows keep the order of the table in docs/TRIGGERS.md, which is the order plays are returned in.
const ORDER_RULES: OrderRule[] = [
  {
    when: (f) => f.trackingUrl !== null,
    attach: { play: 'share_tracking', hint: 'Give the tracking link on its own line.' },
  },
  {
    when: (f) => f.status === 'in-transit',
    attach: { play: 'build_anticipation', hint: 'It is on the trail to them. Sound like you are looking forward to it arriving.' },
  },
  {
    when: (f) => f.status === 'fulfilled',
    attach: { play: 'set_expectation', hint: 'Say it is packed and ready, and that a tracking link appears once it ships. Give no date.' },
  },
  {
    when: (f) => f.status === 'error',
    attach: {
      play: 'own_the_problem',
      hint: 'Use the calm_direct mood. Say the order hit an error on our side and has no tracking yet. Promise nothing you cannot see.',
    },
  },
  {
    when: (f) => f.unknownSkus.length > 0,
    attach: { play: 'flag_unknown_item', hint: "Say you can't pull up details for that item and give its SKU. Do not guess what it is." },
  },
  {
    when: (f) => f.status === 'delivered' && f.pairings.length > 0,
    attach: {
      play: 'offer_pairing',
      hint: "Ask once, in one light sentence, whether they'd like an idea for what goes well with their order. Do not name the product yet. If they say yes, call search_products with the pairing's name.",
      sell: true,
    },
  },
]

/** The plays a refused order lookup can return. A refusal carries no facts. */
export const REFUSAL_PLAYS = {
  recheck_details: {
    play: 'recheck_details',
    hint: "Say those details don't match an order and ask them to check both. Do not say which one was wrong.",
  },
  different_customer: {
    play: 'different_customer',
    hint: `Say this chat is verified for one customer, and that a different customer's order needs a new chat. Confirm nothing about the other order. Stay close to this example: "I can only look up orders for the customer I've already verified in this chat. For a different order, start a fresh chat and I'll pick up the trail from there. 🏔️"`,
  },
  too_many_attempts: {
    play: 'too_many_attempts',
    hint: "Say this was the third lookup that didn't match, so you are closing this chat to keep order details safe. Ask them to start a new one with their confirmation email to hand.",
  },
  last_attempt_warning: {
    play: 'last_attempt_warning',
    hint: "After the refusal, say plainly that they have one try left in this chat: if the next lookup doesn't match either, the chat will close.",
  },
} satisfies Record<string, Play>

/** The plays for one verified order, in the order of the table in docs/TRIGGERS.md. */
export function orderPlays(facts: OrderFacts): Play[] {
  return ORDER_RULES.filter((rule) => rule.when(facts)).map((rule) => rule.attach) // OrderFacts → Play[]
}

/**
 * Picks in-stock catalog products that share the most tags with `items`.
 * A product needs at least one shared tag; ties keep catalog order.
 */
export function pairingsFor(items: Product[], limit: number): Product[] {
  const tags = new Set(items.flatMap((p) => p.Tags)) // Product[] → Set<tag>
  const score = (p: Product) => p.Tags.filter((t) => tags.has(t)).length // Product → shared tag count

  return CATALOG.filter((p) => !items.includes(p) && p.Inventory > 0 && score(p) >= 1)
    .sort((a, b) => score(b) - score(a)) // stable sort, so ties keep catalog order
    .slice(0, limit)
}
