import { CATALOG, type Order, type Product } from './data'
import type { Play } from './tool'

// The trigger tables as data. Code picks the plays; the model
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

// The order of the rows is the order plays are returned in.
const ORDER_RULES: OrderRule[] = [
  {
    when: () => true, // every verified order: this one is about layout, not content
    attach: {
      play: 'list_items',
      hint: 'Start with one line that gives the order status. Then put each name in `items` on its own line starting with "- ". Then say the rest. Leave a blank line between those three parts.',
    },
  },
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

/**
 * The play for a lookup made with an email the customer never typed. It is not a refusal:
 * the model made the email up, so the customer keeps all their attempts.
 */
export const emailNotTyped = (email: string): Play => ({
  play: 'copy_the_email',
  hint: `The customer did not type ${email}, so nothing was looked up. Call lookup_order again with the email copied from their message, character for character.`,
})

/** The plays a refused order lookup can return. A refusal carries no facts. */
export const REFUSAL_PLAYS = {
  recheck_details: {
    play: 'recheck_details',
    hint: "Say you couldn't find that order number under that email, and ask them to double-check the order number. You are not told which detail was wrong, so say this either way and do not say the email is right or on file. You keep what they have typed, so they only need to send the detail they correct.",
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

/** The two plays the Early Risers tool can return: a code was issued, or the window is closed. */
export const EARLY_RISERS_PLAYS = {
  celebrate_code: {
    play: 'celebrate_code',
    hint: 'Give the code on its own line and say it is 10% off. Full enthusiasm: this is the summit moment.',
  },
  invite_back: {
    play: 'invite_back',
    hint: 'Say the promotion runs during `window` and that it is `nowPacific` now. Invite them back. Give no code.',
  },
} satisfies Record<string, Play>

/** The plays for one verified order, in the order of the rules above. */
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

// Flavours: how Scout talks about one product, picked from its tags.
// Buckets are checked in this order and the first match wins.
const FLAVOURS: { flavour: string; tags: string[] }[] = [
  { flavour: 'gear_nerd', tags: ['High-Tech', 'Advanced Cloaking', 'Personal Flight', 'Safety-Enhanced', 'Stealth'] },
  { flavour: 'trail_fuel', tags: ['Food & Beverage'] },
  { flavour: 'trail_guide', tags: ['Hiking', 'Outdoor Gear', 'Backpack', 'Skis', 'Snow', 'Winter'] },
  { flavour: 'explorer', tags: ['Explorer', 'Trailblazing', 'Rugged Design'] },
  { flavour: 'base_camp', tags: ['Home Decor', 'Lighting', 'Luxury', 'Interior Style', 'Modern Design', 'Fashion', 'Lifestyle'] },
]

const SELLING_FAST_AT_OR_BELOW = 25

/**
 * What a search says about a product's stock. The count itself is the store's business and is
 * never sent to the model, which then cannot repeat it to a customer.
 */
export function availabilityOf(inventory: number): 'out_of_stock' | 'selling_fast' | 'available' {
  if (inventory <= 0) return 'out_of_stock'
  return inventory <= SELLING_FAST_AT_OR_BELOW ? 'selling_fast' : 'available' // 14 → 'selling_fast', 26 → 'available'
}

/** The flavour for a product's tags, or undefined when no tag sets one. */
export function flavourFor(tags: string[]): string | undefined {
  return FLAVOURS.find((bucket) => bucket.tags.some((t) => tags.includes(t)))?.flavour // tags → flavour
}

/** The phrases Scout may sign off with. They belong to a reply that searched the catalog. */
export const SIGN_OFFS = ['Onward into the unknown!', "I'll see you at the summit!", 'Send it!']

// What the search rules look at. The tool works these out, including what it has already said this session.
type SearchSignals = { intent: 'browsing' | 'specific'; matchCount: number; namesUnsold: boolean; hasPairing: boolean; hasNewLowStock: boolean; calm: boolean }
type SearchRule = { when: (s: SearchSignals) => boolean; attach: Play }

const SEARCH_RULES: SearchRule[] = [
  {
    when: (s) => s.intent === 'browsing' && s.matchCount >= 2,
    attach: { play: 'two_picks', hint: 'Offer the top two, one line each, then ask which fits.' },
  },
  {
    when: (s) => s.matchCount === 0 && !s.namesUnsold,
    attach: { play: 'ask_one_question', hint: 'Say nothing matched, then ask one question about what they will be doing.' },
  },
  {
    // The customer named a thing the store does not sell. A question about it, or a word about
    // stock, would suggest the store carries it.
    when: (s) => s.namesUnsold,
    attach: {
      play: 'not_sold',
      hint: 'Say the store does not carry that, as a fact about what it sells and not about stock. Ask nothing about it. Then ask what else they are looking for, and name no product or kind of gear that a search has not returned.',
    },
  },
  {
    when: (s) => s.hasPairing,
    attach: {
      play: 'pairs_well',
      hint: 'Answer their question about the product first. Then add one light sentence naming the `pairing` product and why it goes with theirs. Say it once and do not push.',
      sell: true,
    },
  },
  {
    when: (s) => s.hasNewLowStock,
    attach: { play: 'low_stock', hint: 'Mention once that it is selling fast. If the customer asked how many are left, first say you cannot share exact numbers. No pressure.', sell: true },
  },
  {
    // Only here: a sign-off on every reply read as a habit, about 1 reply in 3 (measured 2026-12-09).
    // Not on a calm turn: a cheerful phrase there was rejected, and 7 of 20 angry chats ended in the apology response.
    when: (s) => s.matchCount >= 1 && !s.namesUnsold && !s.calm,
    attach: {
      play: 'sign_off',
      hint: `If the customer is frustrated or complaining, use the calm_direct mood and no sign-off. Otherwise use one sign-off in this reply. "${SIGN_OFFS[0]}" is the house phrase, so use it most often; "${SIGN_OFFS[1]}" and "${SIGN_OFFS[2]}" are for variety. If the reply asks a question, the question comes last and the sign-off goes before it.`,
    },
  },
]

/** The plays for one product search, in the order of the rules above. */
export function searchPlays(signals: SearchSignals): Play[] {
  return SEARCH_RULES.filter((rule) => rule.when(signals)).map((rule) => rule.attach) // SearchSignals → Play[]
}
