import { z } from 'zod'
import { CATALOG, type Product } from '../data'
import { flavourFor, pairingsFor, searchPlays } from '../plays'
import { defineTool } from '../tool'

const MAX_MATCHES = 3
const LOW_STOCK_AT_OR_BELOW = 20 // placeholder threshold (docs/TRIGGERS.md)

// Every tag in the catalog, so the model can only pass a tag that exists.
const CATALOG_TAGS = [...new Set(CATALOG.flatMap((p) => p.Tags))]

// 'hiking' → 'hik', 'skis' → 'ski'. A word that would shrink below three letters is kept whole.
const stem = (word: string) => {
  const stemmed = word.replace(/(ing|es|s|e)$/, '')
  return stemmed.length >= 3 ? stemmed : word
}

// Words that say nothing about a product. "for" alone used to match three descriptions, and
// "gadgets" hit nothing, which cancelled the tag the model passed with it (ADR 46).
// ponytail: a hand-kept list. Swap in a stopword library if the catalog grows past what one person can read.
const FILLER_WORDS = new Set(['the', 'and', 'for', 'with', 'your', 'you', 'this', 'that', 'are', 'any', 'from', 'all', 'have', 'can', 'something', 'cool', 'gadget', 'gizmo', 'stuff', 'thing', 'item', 'product'])
const isFiller = (word: string) => FILLER_WORDS.has(word) || FILLER_WORDS.has(stem(word)) // 'gadgets' → 'gadget'

// text → the set of stemmed words of three letters or more, without filler words
const wordsIn = (text: string) =>
  new Set((text.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((w) => w.length >= 3 && !isFiller(w)).map(stem))

// Each product with the words of its name, description, and tags, built once when this module loads.
const INDEX = CATALOG.map((product) => ({
  product,
  words: wordsIn([product.ProductName, product.Description, ...product.Tags].join(' ')),
}))

// Product → what a search result says about it
const toMatch = (product: Product) => ({
  name: product.ProductName,
  sku: product.SKU,
  description: product.Description,
  tags: product.Tags,
  inventory: product.Inventory,
  flavour: flavourFor(product.Tags),
})

// 'jet pack' → 'jet pack jetpack'. Each pair of neighbouring words is also tried joined,
// so a product name typed as two words still matches. Filler words are dropped first, or
// 'cool gizmos' would make the word 'coolgizmos', which names nothing.
const withJoinedPairs = (query: string) => {
  const tokens = (query.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((token) => !isFiller(token))
  return [...tokens, ...tokens.slice(1).map((token, i) => tokens[i] + token)].join(' ')
}

// (query, tags) → the best matches: most query hits first, then tagged products, then catalog order.
// A product matches when the query hits it or it carries one of the tags. The model guesses
// the tags from the customer's words, so a tag can add a product or move it up, and it
// never removes one the query names (ADR 40). When the query has words and none of them
// hits any product, nothing matches: the customer named something the store does not
// sell, and a guessed tag must not answer that with unrelated products (ADR 46).
// ponytail: keyword match with naive suffix stripping, no synonyms ("bag" misses the Backpack). Upgrade to embeddings.
function rankProducts(query: string, tags: string[]): Product[] {
  const queryWords = [...wordsIn(withJoinedPairs(query))]
  const querySkus = new Set(query.toUpperCase().match(/[A-Z0-9]+/g) ?? []) // a SKU matches whole, ignoring case

  const scored = INDEX.map(({ product, words }) => ({
    product,
    hits: queryWords.filter((w) => words.has(w)).length + (querySkus.has(product.SKU) ? 1 : 0),
    tagged: product.Tags.some((t) => tags.includes(t)),
  }))
  if (queryWords.length > 0 && scored.every(({ hits }) => hits === 0)) return []

  return scored
    .filter(({ hits, tagged }) => hits > 0 || tagged)
    .sort((a, b) => b.hits - a.hits || Number(b.tagged) - Number(a.tagged)) // stable sort, so ties keep catalog order
    .slice(0, MAX_MATCHES)
    .map(({ product }) => product)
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
      'Searches the Sierra Outfitters catalog and returns matching products with description, tags, and stock. Use it for any product question or recommendation.',
    status: 'searching the catalog...',
    schema: z.strictObject({
      query: z
        .string()
        .describe('Keywords for what the customer wants, such as "backpack hiking" or a product name. Use product words, not the whole sentence.'),
      tags: z
        .array(z.enum(CATALOG_TAGS))
        .describe('Catalog tags that fit what the customer wants, chosen from the allowed list. Pass an empty list when none clearly fits.'),
      intent: z
        .enum(['browsing', 'specific'])
        .describe('"browsing" when the customer is unsure or exploring; "specific" when they named a product or a clear need.'),
    }),
    run: ({ query, tags, intent }) => {
      const matches = rankProducts(query, tags) // (query, tags) → Product[]

      // A pairing is held only when it may be offered: a specific search, once per session.
      const top = matches[0]
      const pairing = (intent === 'specific' && !pairingOffered && top && pairingsFor([top], 1)[0]) || null
      if (pairing) pairingOffered = true

      const newLowStock = matches.filter((p) => p.Inventory <= LOW_STOCK_AT_OR_BELOW && !lowStockFlagged.has(p.SKU))
      newLowStock.forEach((p) => lowStockFlagged.add(p.SKU))

      return {
        facts: { intent, matches: matches.map(toMatch), pairing: pairing ? toMatch(pairing) : null },
        plays: searchPlays({ intent, matchCount: matches.length, hasPairing: pairing !== null, hasNewLowStock: newLowStock.length > 0 }),
      }
    },
  })
}
