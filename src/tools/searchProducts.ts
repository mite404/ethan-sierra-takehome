import { z } from 'zod'
import { CATALOG, type Product } from '../data'
import { availabilityOf, flavourFor, pairingsFor, searchPlays } from '../plays'
import { defineTool } from '../tool'

const MAX_MATCHES = 3

// Every tag in the catalog, so the model can only pass a tag that exists.
const CATALOG_TAGS = [...new Set(CATALOG.flatMap((p) => p.Tags))]

// Words that say nothing about a product. "for" alone used to match three descriptions, and
// "gadgets" hit nothing, which cancelled the tag the model passed with it (ADR 46).
// ponytail: a hand-kept list. Swap in a stopword library if the catalog grows past what one person can read.
const FILLER_WORDS = new Set(['the', 'and', 'for', 'with', 'your', 'you', 'this', 'that', 'are', 'any', 'from', 'all', 'have', 'can', 'something', 'cool', 'gadget', 'gizmo', 'stuff', 'thing', 'item', 'product'])

// 'hiking' → 'hik', 'skis' → 'ski'. A word that would shrink below three letters is kept whole.
const stem = (word: string) => {
  const stemmed = word.replace(/(ing|es|s|e)$/, '')
  return stemmed.length >= 3 ? stemmed : word
}

const isFiller = (word: string) => FILLER_WORDS.has(word) || FILLER_WORDS.has(stem(word)) // 'gadgets' → 'gadget'

// 'Jet-Pack, please' → ['jet', 'pack', 'please']
const tokensIn = (text: string): string[] => text.toLowerCase().match(/[a-z0-9]+/g) ?? []

// text → the set of stemmed words of three letters or more, without filler words
const wordsIn = (text: string) => new Set(tokensIn(text).filter((w) => w.length >= 3 && !isFiller(w)).map(stem))

// What the customer typed → the words to match on: 'jet pack' → ['jet', 'pack', 'jetpack'].
// Each pair of neighbouring words is also tried joined, so a product name typed as two words
// still matches. Filler words are dropped first, or 'cool gizmos' would make the word
// 'coolgizmos', which names nothing.
const searchWords = (typed: string) => {
  const tokens = tokensIn(typed).filter((token) => !isFiller(token))
  return [...wordsIn([...tokens, ...tokens.slice(1).map((token, i) => tokens[i] + token)].join(' '))]
}

// 'do you have sosv008?' → ['DO', 'YOU', 'HAVE', 'SOSV008']. A SKU matches whole, ignoring case.
const skusIn = (typed: string): string[] => typed.toUpperCase().match(/[A-Z0-9]+/g) ?? []

// Each product with the words of its name, description, and tags, built once when this module loads.
const INDEX = CATALOG.map((product) => ({
  product,
  words: wordsIn([product.ProductName, product.Description, ...product.Tags].join(' ')),
}))

// Did the search ask for this product itself? True when a search word is in its name, or its
// SKU was typed: 'protein bars' asks for the Protein Bars, and 'day hike snack' does not.
// ponytail: any one word of the name counts, so 'pro' asks for both the Skis and the Hairbrush.
// Require the last word of the name if real chats show a wrong warning.
const asksFor = (product: Product, searched: string) => {
  const nameWords = wordsIn(product.ProductName)
  return searchWords(searched).some((w) => nameWords.has(w)) || skusIn(searched).includes(product.SKU)
}

// Product → what a search result says about it
const toMatch = (product: Product) => ({
  name: product.ProductName,
  sku: product.SKU,
  description: product.Description,
  tags: product.Tags,
  availability: availabilityOf(product.Inventory), // 14 → 'selling_fast'; the count stays here
  flavour: flavourFor(product.Tags),
})

// Did the customer name a thing no product mentions? 'stove' → true, 'jet pack' → false, and
// '' or a vague word such as 'gadgets' → false, because it names nothing.
// `named` is the one thing the model says the customer wants to buy. In "stove for the trail"
// the trail is the setting, and only the model can tell (ADR 47).
const namesUnsold = (named: string) => {
  const words = searchWords(named)
  const skus = skusIn(named)
  return words.length > 0 && !INDEX.some(({ product, words: indexed }) => words.some((w) => indexed.has(w)) || skus.includes(product.SKU))
}

// (query, named product, tags) → the best matches: most query hits first, then tagged products, then catalog order.
// A product matches when the query hits it or it carries one of the tags. The model guesses
// the tags from the customer's words, so a tag can add a product or move it up, and it
// never removes one the query names (ADR 40). When the query has words and none of them
// hits any product, nothing matches: the customer named something the store does not
// sell, and a guessed tag must not answer that with unrelated products (ADR 46). The one
// exception is `tagsMayAnswer`: a browsing customer who named no product is denied nothing,
// so the tags answer.
// ponytail: keyword match with naive suffix stripping, no synonyms ("bag" misses the Backpack, and
// as the named product it returns nothing). Upgrade: saved synonyms per product, then embeddings.
function rankProducts(query: string, named: string, tags: string[], tagsMayAnswer: boolean): Product[] {
  // The named product's words rank too, so the product the customer named comes first.
  const words = [...new Set([...searchWords(query), ...searchWords(named)])]
  const skus = skusIn(`${query} ${named}`)

  const scored = INDEX.map(({ product, words: indexed }) => ({
    product,
    hits: words.filter((w) => indexed.has(w)).length + Number(skus.includes(product.SKU)),
    tagged: product.Tags.some((t) => tags.includes(t)),
  }))
  if (!tagsMayAnswer && words.length > 0 && scored.every(({ hits }) => hits === 0)) return []

  return scored
    .filter(({ hits, tagged }) => hits > 0 || tagged)
    .sort((a, b) => b.hits - a.hits || Number(b.tagged) - Number(a.tagged)) // stable sort, so ties keep catalog order
    .slice(0, MAX_MATCHES)
    .map(({ product }) => product)
}

// The model sometimes writes a tag such as "Food & Beverage" as the product. A tag is a shelf,
// not a thing to buy, so it is read as a tag and no product is checked against the catalog.
// ('Food & Beverage', []) → { named: '', tags: ['Food & Beverage'] }
function readProduct(product: string, tags: string[]): { named: string; tags: string[] } {
  const tagAsProduct = CATALOG_TAGS.find((tag) => tag.toLowerCase() === product.trim().toLowerCase())
  return tagAsProduct ? { named: '', tags: [...tags, tagAsProduct] } : { named: product, tags }
}

/**
 * Makes the `search_products` tool for one session. Call it once per session: the tool
 * remembers which selling plays it has already returned, so each is said once (ADR 34).
 */
export function createSearchProducts() {
  let pairingOffered = false // one pairing offer per session
  const lowStockFlagged = new Set<string>() // SKUs already flagged as low stock

  return defineTool({
    name: 'search_products',
    description:
      'Searches the Sierra Outfitters catalog and returns matching products with description, tags, and availability. Use it for any product question or recommendation.',
    status: 'searching the catalog...',
    schema: z.strictObject({
      query: z
        .string()
        .describe('Keywords for what the customer wants, such as "backpack hiking" or a product name. Use product words, not the whole sentence.'),
      product: z.string().describe(
        'The one thing the customer wants to buy, without where or how they will use it: "stove" for "a stove for the trail". Name the item itself; a catalog tag goes in tags. Pass an empty string when they named no kind of product.',
      ),
      tags: z
        .array(z.enum(CATALOG_TAGS))
        .describe('Catalog tags that fit what the customer wants, chosen from the allowed list. Pass an empty list when none clearly fits.'),
      intent: z
        .enum(['browsing', 'specific'])
        .describe('"browsing" when the customer is unsure or exploring; "specific" when they named a product or a clear need.'),
    }),
    run: ({ query, product, tags: passedTags, intent }, calm) => {
      const { named, tags } = readProduct(product, passedTags) // the product to check against the catalog
      const tagsMayAnswer = intent === 'browsing' && product.trim() === '' // exploring, with nothing named to deny
      const unsold = namesUnsold(named) // then nothing matches, even if another query word hits
      const matches = unsold ? [] : rankProducts(query, named, tags, tagsMayAnswer)

      // Nothing is sold to a customer the model has called frustrated this turn: no pairing
      // and no low-stock nudge. The matches still answer their question.
      const sellable = matches.filter(() => !calm)

      // A pairing is held only when it may be offered: a specific search, once per session.
      const top = sellable.at(0)
      const pairing = (intent === 'specific' && !pairingOffered && top && pairingsFor([top], 1)[0]) || null
      if (pairing) pairingOffered = true

      // Only for a product the customer asked for. When Scout is the one suggesting it,
      // urgency reads as pushy. The model's intent label is not used: live, it called
      // "do you have protein bars?" browsing in 18 of 20 chats.
      const newLowStock = sellable.filter((p) => availabilityOf(p.Inventory) === 'selling_fast' && !lowStockFlagged.has(p.SKU) && asksFor(p, `${query} ${product}`))
      newLowStock.forEach((p) => lowStockFlagged.add(p.SKU))

      return {
        facts: { intent, matches: matches.map(toMatch), pairing: pairing ? toMatch(pairing) : null },
        plays: searchPlays({ intent, matchCount: matches.length, namesUnsold: unsold, hasPairing: pairing !== null, hasNewLowStock: newLowStock.length > 0, calm }),
      }
    },
  })
}
