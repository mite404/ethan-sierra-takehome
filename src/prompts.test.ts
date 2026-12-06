import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { CATALOG } from './data'
import { flavourFor } from './plays'
import { FLAVOUR_PROMPTS, MOOD_PROMPTS, replySchema, SYSTEM_PROMPT } from './prompts'
import { createEarlyRisers } from './tools/earlyRisers'
import { createLookupOrder } from './tools/lookupOrder'
import { createSearchProducts } from './tools/searchProducts'

// The audited wording lives in docs/SYSTEM_PROMPT.md and docs/TONE.md. These tests read
// those two files and fail when the text the model is sent differs from them by a character.

const doc = (name: string) => readFileSync(join(__dirname, '..', 'docs', name), 'utf8')

// Markdown → the contents of each ```text block, in order
const textBlocks = (markdown: string) => [...markdown.matchAll(/```text\n([\s\S]*?)\n```/g)].map((m) => m[1])

// { name: text } → '- name: text' lines, the form a prompt list takes in the system prompt
const asLines = (prompts: Record<string, string>) =>
  Object.entries(prompts)
    .map(([name, text]) => `- ${name}: ${text}`)
    .join('\n')

const toneBlocks = textBlocks(doc('TONE.md'))

describe('moods', () => {
  it('has a prompt for every mood the reply schema allows, and no others', () => {
    expect(new Set(Object.keys(MOOD_PROMPTS))).toEqual(new Set(replySchema.shape.mood.options))
  })

  it('uses the mood prompts exactly as written in TONE.md', () => {
    const inDoc = toneBlocks.filter((block) => block.startsWith('- '))

    expect(asLines(MOOD_PROMPTS).split('\n')).toEqual(inDoc)
  })
})

describe('flavours', () => {
  it('uses the flavour prompts exactly as written in TONE.md', () => {
    const inDoc = toneBlocks.filter((block) => !block.startsWith('- '))

    expect(Object.entries(FLAVOUR_PROMPTS).map(([name, text]) => `${name}: ${text}`)).toEqual(inDoc)
  })

  it('has a prompt for every flavour a product can carry', () => {
    const carried = new Set(CATALOG.flatMap((product) => flavourFor(product.Tags) ?? []))

    expect(Object.keys(FLAVOUR_PROMPTS)).toEqual(expect.arrayContaining([...carried]))
  })
})

describe('the system prompt', () => {
  it('is the text in SYSTEM_PROMPT.md with the mood and flavour prompts filled in', () => {
    const template = textBlocks(doc('SYSTEM_PROMPT.md'))[0]

    expect(SYSTEM_PROMPT).toBe(template.replace('{MOODS}', asLines(MOOD_PROMPTS)).replace('{FLAVOURS}', asLines(FLAVOUR_PROMPTS)))
  })

  it('leaves no placeholder unfilled', () => {
    expect(SYSTEM_PROMPT).not.toMatch(/\{[A-Z_]+\}/)
  })
})

describe('tool descriptions', () => {
  it.each([createLookupOrder(), createSearchProducts(), createEarlyRisers(() => new Date('2026-07-15T15:30:00Z'))])(
    'describes $name to the model exactly as SYSTEM_PROMPT.md does',
    (tool) => {
      expect(doc('SYSTEM_PROMPT.md')).toContain(`${tool.name}: ${tool.description}\n`)
    },
  )
})
