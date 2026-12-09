import catalogJson from '../../data/ProductCatalog.json'
import { newTurn } from '../tool'
import { createSearchProducts } from './searchProducts'

// Expected values come from Sierra's catalog, docs/TONE.md ("Which flavour each product
// gets"), and docs/TRIGGERS.md, checked with a throwaway script, not from the code under test.

type Match = { name: string; sku: string; description: string; tags: string[]; availability: string; flavour?: string }
type Facts = { intent: string; matches: Match[]; pairing: Match | null }
type Intent = 'browsing' | 'specific'
type SearchTool = ReturnType<typeof createSearchProducts>

// Calls the tool the way the agent loop will: through dispatch, with JSON arguments.
// Each call gets a new session unless a test passes its own tool to share one.
// `product` is the one thing the customer wants to buy, or '' when they named nothing.
function search(query: string, intent: Intent, tags: string[] = [], tool: SearchTool = createSearchProducts(), product = '') {
  const text = newTurn([tool]).dispatch('search_products', JSON.stringify({ query, product, tags, intent }))
  const result: { facts: Facts; plays: { play: string; hint: string; sell?: true }[] } = JSON.parse(text)
  return {
    facts: result.facts,
    plays: result.plays,
    skus: result.facts.matches.map((m) => m.sku),
    playNames: result.plays.map((p) => p.play),
  }
}

const BACKPACK = 'SOBP001'
const SKIS = 'SOTN002'
const HAIRBRUSH = 'SOBT003'
const ENERGY_DRINK = 'SOWB004'
const PLANE = 'SOJT005'
const JETPACK = 'SOSB006'
const CLOAK = 'SOSV007'
const PROTEIN_BARS = 'SOSV008' // 14 in stock
const RED_SHOES = 'SOSV009'
const LAMPSHADE = 'SOSV010' // 14 in stock

describe('what a match holds', () => {
  it('returns the catalog fields and a flavour, and nothing made up', () => {
    const { facts, playNames } = search('hike', 'browsing')

    expect(facts).toEqual({
      intent: 'browsing',
      matches: [
        {
          name: "Bhavish's Backcountry Blaze Backpack",
          sku: BACKPACK,
          description: catalogJson[0].Description,
          tags: ['Backpack', 'Hiking', 'Adventure', 'Outdoor Gear'],
          availability: 'available',
          flavour: 'trail_guide',
        },
      ],
      pairing: null,
    })
    expect(playNames).toEqual(['sign_off'])
  })

  it.each([
    [BACKPACK, 'trail_guide'],
    [SKIS, 'trail_guide'],
    [HAIRBRUSH, 'gear_nerd'], // also tagged Trail, which sets no flavour
    [ENERGY_DRINK, 'trail_fuel'],
    [PLANE, 'explorer'],
    [JETPACK, 'gear_nerd'],
    [CLOAK, 'gear_nerd'],
    [PROTEIN_BARS, 'trail_fuel'],
    [RED_SHOES, 'base_camp'],
    [LAMPSHADE, 'base_camp'],
  ])('gives %s the %s flavour', (sku, flavour) => {
    expect(search(sku, 'specific').facts.matches).toMatchObject([{ sku, flavour }])
  })
})

describe('matching the query', () => {
  it('finds a product by a word in its name', () => {
    expect(search('backpack', 'specific').skus).toEqual([BACKPACK])
  })

  it.each([
    ['hike', BACKPACK], // tag: Hiking
    ['skiing', SKIS], // name: Skis
    ['adventures', BACKPACK], // tag: Adventure
  ])('matches across word endings: %j', (query, sku) => {
    expect(search(query, 'specific').skus[0]).toBe(sku)
  })

  it.each([
    ['jet pack', JETPACK],
    ['back pack', BACKPACK],
    ['lamp shade', LAMPSHADE],
  ])('finds a product whose name the customer typed as two words: %j', (query, sku) => {
    expect(search(query, 'specific').skus[0]).toBe(sku)
  })

  it('ranks by how many query words hit, ahead of catalog order', () => {
    // The Plane comes first in the catalog but hits only "flight". The Jetpack hits both words.
    expect(search('flight jetpack', 'browsing').skus).toEqual([JETPACK, PLANE])
  })

  it('returns at most three matches, keeping catalog order on a tie', () => {
    // Seven products mention "adventure".
    expect(search('adventure', 'browsing').skus).toEqual([BACKPACK, SKIS, HAIRBRUSH])
  })

  it('ignores words shorter than three letters', () => {
    // "to" appears in several descriptions and must not match them.
    expect(search('to go', 'browsing').skus).toEqual([])
  })

  it.each(['SOSV008', 'sosv008'])('matches a SKU however it is capitalised: %j', (query) => {
    expect(search(query, 'specific').skus).toEqual([PROTEIN_BARS])
  })

  // "for" is in three product descriptions and "the" in most of them, so without this a
  // longer question about something the store does not sell returns unrelated products.
  it('ignores filler words such as "for" and "the", so they never make a match on their own', () => {
    expect(search('tent for camping', 'specific').skus).toEqual([])
    expect(search('the', 'browsing').skus).toEqual([])
    expect(search('something for the trail with you', 'browsing').skus).toEqual(search('trail', 'browsing').skus)
  })

  it('never matches a SKU that is only similar to a catalog SKU', () => {
    // SOBN008 is on an order but not in the catalog. It is one prefix away from SOSV008.
    expect(search('SOBN008', 'specific').skus).toEqual([])
  })
})

describe('searching with tags', () => {
  it('returns every product with the tag, even when no query word hits', () => {
    expect(search('', 'browsing', ['Food & Beverage']).skus).toEqual([ENERGY_DRINK, PROTEIN_BARS])
  })

  it('still ranks the tagged products by the query', () => {
    // Only the Protein Bars mention "snack", so they move ahead of the Energy Drink.
    expect(search('snack', 'browsing', ['Food & Beverage']).skus).toEqual([PROTEIN_BARS, ENERGY_DRINK])
  })

  // Seen live on 2026-12-06: asked "do you have a jetpack?", the model searched for "jetpack"
  // with the tag Outdoor Gear. The Jetpack does not carry that tag, so it was dropped and
  // Scout said the store had no jetpack.
  it('still finds a product the query names when the model picks a tag it does not carry', () => {
    expect(search('jetpack', 'specific', ['Outdoor Gear']).skus[0]).toBe(JETPACK)
  })

  // Seen live on 2026-12-06: asked "do you sell kayaks?", the model searched for "kayak" with
  // the tags Adventure and Outdoor Gear. No product mentions a kayak, but the tags returned
  // the Backpack, Skis and Hairbrush, and Scout pitched skis as a water option.
  it('returns nothing when the query names something no product mentions, whatever the tags', () => {
    const { skus, playNames } = search('kayak', 'specific', ['Adventure', 'Outdoor Gear'])

    expect(skus).toEqual([])
    expect(playNames).toEqual(['ask_one_question'])
  })

  // Seen live on 2026-12-06: asked for "high-tech gadgets", the model searched for "gadgets" with
  // the tag High-Tech. No product says "gadget", so the search returned nothing and Scout said
  // the store had no high-tech finds. A vague word names nothing, so the tag should answer.
  it.each(['gadgets', 'gadget', 'cool gizmos'])(
    'lists the tagged products when the query is only a vague word: %j',
    (query) => {
      expect(search(query, 'browsing', ['High-Tech']).skus).toEqual([HAIRBRUSH, JETPACK, CLOAK])
    },
  )

  it('returns nothing for a vague word with no tag, and asks one question', () => {
    const { skus, playNames } = search('gadgets', 'browsing')

    expect(skus).toEqual([])
    expect(playNames).toEqual(['ask_one_question'])
  })

  it('still returns nothing when a vague word sits beside something no product mentions', () => {
    expect(search('kayak gadgets', 'specific', ['Outdoor Gear']).skus).toEqual([])
  })

  // Seen live on 2026-12-08: asked for "something useful for night time", the model searched
  // for "night time" with the tag Lighting. No product says "night", so the search returned
  // nothing and Scout said the store had no night gear. The customer was browsing and named
  // no product, so nothing is being denied, and the tag should answer.
  it('lets the tags answer a browsing search that names no product, when no query word hits', () => {
    expect(search('night time', 'browsing', ['Lighting']).skus).toEqual([LAMPSHADE])
  })

  it('puts a product the query hits ahead of one that only carries the tag', () => {
    expect(search('backpack', 'browsing', ['Skis']).skus).toEqual([BACKPACK, SKIS])
  })

  it('moves a tagged product ahead of others that hit the query equally', () => {
    // Seven products mention "adventure", and the Jetpack is sixth in the catalog.
    expect(search('adventure', 'browsing', ['Personal Flight']).skus[0]).toBe(JETPACK)
  })

  it('rejects a tag that is not in the catalog, without running the search', () => {
    const text = newTurn([createSearchProducts()]).dispatch(
      'search_products',
      JSON.stringify({ query: 'shoes', product: 'shoes', tags: ['Footwear'], intent: 'browsing' }),
    )

    expect(text).toContain('search_products was called with a bad value')
  })
})

describe('the product the customer named', () => {
  // Seen live on 2026-12-06: asked "I need a stove for the trail", the model searched for
  // "stove trail". "Trail" is a Hairbrush tag, so the Hairbrush and the Backpack came back and
  // Scout pitched gear after saying the store had no stove. The model knows the stove is the
  // product and the trail is the setting, so it now says so, and code checks the catalog.
  it('returns nothing when no product mentions it, even though another query word hits', () => {
    const { skus, playNames } = search('stove trail', 'specific', ['Trail', 'Outdoor Gear'], undefined, 'stove')

    expect(skus).toEqual([])
    expect(playNames).toEqual(['not_sold'])
  })

  // Seen live: asked for a stove, Scout was told only that nothing matched and to ask a question.
  // It asked which fuel type they wanted and said "when they're back in stock", as if the store
  // sold stoves. A named product the catalog lacks is a different case from a vague search.
  it.each([
    ['stove', 'stove', 'specific'],
    ['tent camping', 'tent', 'browsing'], // whatever the model called the search
    ['kayak', 'kayaks', 'specific'],
  ] as const)('says the store does not sell it, and asks nothing, for %j naming %j', (query, product, intent) => {
    expect(search(query, intent, [], undefined, product).playNames).toEqual(['not_sold'])
  })

  it('still asks one question when nothing matched and no product was named', () => {
    expect(search('xylophone', 'browsing').playNames).toEqual(['ask_one_question'])
    expect(search('gadgets', 'browsing', [], undefined, 'gadgets').playNames).toEqual(['ask_one_question']) // a vague word names nothing
  })

  it('searches as before when the customer named no product', () => {
    expect(search('stove trail', 'browsing', ['Trail', 'Outdoor Gear'], undefined, '').skus).toEqual([HAIRBRUSH, BACKPACK])
  })

  it.each([
    ['backpack hiking', 'backpack', BACKPACK],
    ['skiing', 'skis', SKIS],
    ['jet pack', 'jet pack', JETPACK],
    ['snack hike', 'Protein Bars', PROTEIN_BARS],
  ])('still finds %j when the catalog has the product %j', (query, product, sku) => {
    expect(search(query, 'specific', [], undefined, product).skus[0]).toBe(sku)
  })

  it('does not treat a vague word as a product the store lacks', () => {
    expect(search('gadgets', 'browsing', ['High-Tech'], undefined, 'gadgets').skus).toEqual([HAIRBRUSH, JETPACK, CLOAK])
  })

  // Seen live on 2026-12-07: the model sometimes wrote a catalog tag as the product, such as
  // "Food & Beverage" or "outdoor gear". A tag is a shelf, not a thing to buy. Every tag is in
  // the word index, so it always passed as "the store sells this" and then counted as query
  // words. A tag in the product box is read as a tag, with no product named.
  it.each(['Outdoor Gear', 'outdoor gear'])('does not let the tag %j, written as the product, stand in for a product', (product) => {
    const { skus, playNames } = search('stove', 'specific', [], undefined, product)

    expect(skus).toEqual([])
    expect(playNames).toEqual(['ask_one_question'])
  })

  it('lists the products on that shelf when a tag is written as the product and the query is empty', () => {
    expect(search('', 'browsing', [], undefined, 'Food & Beverage').skus).toEqual([ENERGY_DRINK, PROTEIN_BARS])
  })

  it('still ranks that shelf by the query', () => {
    expect(search('snack', 'browsing', [], undefined, 'food & beverage').skus).toEqual([PROTEIN_BARS, ENERGY_DRINK])
  })
})

describe('plays', () => {
  it('offers two picks when a browsing customer has two or more matches', () => {
    expect(search('adventure', 'browsing').playNames).toEqual(['two_picks', 'sign_off'])
  })

  it('does not offer two picks to a customer who named what they want', () => {
    expect(search('adventure', 'specific').playNames).not.toContain('two_picks')
  })

  it('pairs the Jetpack with the Hairbrush when the customer settles on it', () => {
    const { facts, plays } = search('jetpack', 'specific')

    expect(facts.pairing).toMatchObject({ sku: HAIRBRUSH, name: "Nat's Infinity Pro Hairbrush" })
    expect(plays.map((p) => p.play)).toEqual(['pairs_well', 'sign_off'])
    expect(plays[0]).toMatchObject({ sell: true })
  })

  it('holds no pairing while the customer is only browsing', () => {
    const { facts, playNames } = search('jetpack', 'browsing')

    expect(facts.pairing).toBeNull()
    expect(playNames).not.toContain('pairs_well')
  })

  it.each([
    ['lampshade', LAMPSHADE],
    ['shoes', RED_SHOES],
  ])('gives no pairing for a product that shares no tag with another: %j', (query, sku) => {
    const { facts, skus, playNames } = search(query, 'specific')

    expect(skus).toEqual([sku])
    expect(facts.pairing).toBeNull()
    expect(playNames).not.toContain('pairs_well')
  })

  it('flags low stock for the two products with 14 left, as a selling play', () => {
    const bars = search(PROTEIN_BARS, 'specific')

    expect(bars.facts.matches[0].availability).toBe('selling_fast')
    expect(bars.playNames).toEqual(['pairs_well', 'low_stock', 'sign_off'])
    expect(bars.plays.find((p) => p.play === 'low_stock')).toMatchObject({ sell: true })
    expect(search('lampshade', 'specific').playNames).toEqual(['low_stock', 'sign_off'])
  })

  it('does not flag low stock for a well-stocked product', () => {
    expect(search('backpack', 'specific').playNames).not.toContain('low_stock')
  })

  // The customer asked about nothing in particular, and Scout is the one suggesting the Bars.
  // Urgency on a suggestion reads as pushy, so the warning waits until they ask about the product.
  it('does not flag low stock on a browsing search, and still flags it when the customer then asks for the product', () => {
    const tool = createSearchProducts()
    const browsing = search('', 'browsing', ['Food & Beverage'], tool)

    expect(browsing.skus).toEqual([ENERGY_DRINK, PROTEIN_BARS])
    expect(browsing.playNames).toEqual(['two_picks', 'sign_off'])
    expect(search(PROTEIN_BARS, 'specific', [], tool).playNames).toContain('low_stock')
  })

  // Seen live on 2026-12-08: the model called "do you have protein bars?" a browsing search in
  // 18 of 20 chats, so its label cannot decide this. The search words can: they name the product.
  it('flags low stock when the search names the product, whatever the model called the search', () => {
    expect(search('protein bars', 'browsing').playNames).toContain('low_stock')
    expect(search('snack', 'specific', ['Food & Beverage']).playNames).not.toContain('low_stock')
  })

  // How many are left is the store's business. The customer needs to know whether they can
  // buy it, so the count is never sent to the model, which then cannot repeat it.
  it('never reports how many are left, for a match or for a pairing', () => {
    const { facts } = search(PROTEIN_BARS, 'specific')

    expect(facts.matches[0]).not.toHaveProperty('inventory')
    expect(facts.pairing).not.toHaveProperty('inventory')
    expect(facts.pairing).toHaveProperty('availability')
  })
})

describe('saying a selling play once per session', () => {
  it('offers a pairing once, then holds no pairing for that product again', () => {
    const tool = createSearchProducts()
    const first = search('jetpack', 'specific', [], tool)
    const second = search('jetpack', 'specific', [], tool)

    expect(first.facts.pairing).toMatchObject({ sku: HAIRBRUSH })
    expect(first.playNames).toEqual(['pairs_well', 'sign_off'])
    expect(second.skus).toEqual([JETPACK]) // the product itself is still found
    expect(second.facts.pairing).toBeNull()
    expect(second.playNames).toEqual(['sign_off'])
  })

  it('offers no pairing for a different product later in the session', () => {
    const tool = createSearchProducts()
    search('jetpack', 'specific', [], tool)

    const backpack = search('backpack', 'specific', [], tool) // would pair with the Skis

    expect(backpack.skus).toEqual([BACKPACK])
    expect(backpack.facts.pairing).toBeNull()
    expect(backpack.playNames).toEqual(['sign_off'])
  })

  it('does not use up the pairing on a product that has none to offer', () => {
    const tool = createSearchProducts()
    search('lampshade', 'specific', [], tool) // shares no tag with anything

    expect(search('jetpack', 'specific', [], tool).playNames).toEqual(['pairs_well', 'sign_off'])
  })

  it('does not use up the pairing on a browsing search, which never offers one', () => {
    const tool = createSearchProducts()
    search('jetpack', 'browsing', [], tool)

    expect(search('jetpack', 'specific', [], tool).playNames).toEqual(['pairs_well', 'sign_off'])
  })

  it('flags low stock for a product once, and keeps reporting that it is selling fast', () => {
    const tool = createSearchProducts()
    const first = search('lampshade', 'specific', [], tool)
    const second = search('lampshade', 'specific', [], tool)

    expect(first.playNames).toEqual(['low_stock', 'sign_off'])
    expect(second.playNames).toEqual(['sign_off'])
    expect(second.facts.matches).toMatchObject([{ sku: LAMPSHADE, availability: 'selling_fast' }])
  })

  it('still flags low stock for a different product', () => {
    const tool = createSearchProducts()
    search('lampshade', 'specific', [], tool)

    expect(search(PROTEIN_BARS, 'specific', [], tool).playNames).toEqual(['pairs_well', 'low_stock', 'sign_off'])
  })

  it('starts fresh in a new session', () => {
    search('lampshade', 'specific', [], createSearchProducts())

    expect(search('lampshade', 'specific', [], createSearchProducts()).playNames).toEqual(['low_stock', 'sign_off'])
  })
})
