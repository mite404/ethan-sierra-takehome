import { CATALOG } from './data'
import { flavourFor } from './plays'
import { FLAVOUR_PROMPTS, MOOD_PROMPTS, replySchema, SYSTEM_PROMPT } from './prompts'

// The wording itself is not tested: it lives in src/prompts.ts only, and whether it works is
// measured against the live model (npm run sim). These cases check that nothing is missing.

describe('moods', () => {
  it('has a prompt for every mood the reply schema allows, and no others', () => {
    expect(new Set(Object.keys(MOOD_PROMPTS))).toEqual(new Set(replySchema.shape.mood.options))
  })
})

describe('flavours', () => {
  it('has a prompt for every flavour a product can carry', () => {
    const carried = new Set(CATALOG.flatMap((product) => flavourFor(product.Tags) ?? []))

    expect(Object.keys(FLAVOUR_PROMPTS)).toEqual(expect.arrayContaining([...carried]))
  })
})

describe('the system prompt', () => {
  it('leaves no placeholder unfilled', () => {
    expect(SYSTEM_PROMPT).not.toMatch(/\{[A-Z_]+\}/)
  })
})
