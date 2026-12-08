# Trigger table

Status: planning notes, written before the build and not kept up to date. The wording the
model is sent lives in `src/`: prompts, tool descriptions, play hints, and rejection notes.

A **play** is one conversational move that code attaches to a tool result. The model does
not choose plays. It reads each play's hint and decides the wording.

## How it works

1. A tool runs and produces `facts`.
2. Code runs that tool's rules against the facts.
3. Every rule whose condition is true adds its play to the result.
4. The model receives `{ facts, plays }`.

```ts
type Rule<F> = {
  play: string;
  when: (facts: F) => boolean; // F -> boolean
  hint: string;                // the model reads this
  sell?: true;                 // calm_direct skips plays marked sell
};
```

A hint says what to do and how it should sound. That is where the tone for the task lives.

## lookup_order

Facts: `status`, `items` (products found in the catalog), `unknownSkus` (SKUs on the order
that are missing from the catalog), `trackingUrl` or `null`,
`pairings` (up to two products, and empty unless the status is `delivered`).

| Play | Fires when | Hint | Sell |
| --- | --- | --- | --- |
| `list_items` | always | Start with one line that gives the order status. Then put each name in `items` on its own line starting with "- ". Then say the rest. Leave a blank line between those three parts. | |
| `share_tracking` | `trackingUrl` is not null | Give the tracking link on its own line. | |
| `build_anticipation` | status is `in-transit` | It is on the trail to them. Sound like you are looking forward to it arriving. | |
| `set_expectation` | status is `fulfilled` | Say it is packed and ready, and that a tracking link appears once it ships. Give no date. | |
| `own_the_problem` | status is `error` | Use the calm_direct mood. Say the order hit an error on our side and has no tracking yet. Promise nothing you cannot see. | |
| `flag_unknown_item` | `unknownSkus` is not empty | Say you can't pull up details for that item and give its SKU. Do not guess what it is. | |
| `offer_pairing` | status is `delivered` and `pairings` is not empty | Ask once, in one light sentence, whether they'd like an idea for what goes well with their order. Do not name the product yet. If they say yes, call search_products with the pairing's name. | yes |

When the email and order number do not match one record, the tool returns no facts and one
play:

| Play | Hint |
| --- | --- |
| `recheck_details` | Say those details don't match an order and ask them to check both. Do not say which one was wrong. |

Two refusals are decided from the session alone, before any order data is read. Each
returns no facts and one play. The `different_customer` hint carries an example reply, because
the wording was approved as written; the mood still applies, so `calm_direct` drops the
emoji.

| Play | Fires when | Hint |
| --- | --- | --- |
| `different_customer` | the session is already verified for another email | Say this chat is verified for one customer, and that a different customer's order needs a new chat. Confirm nothing about the other order. Stay close to this example: "I can only look up orders for the customer I've already verified in this chat. For a different order, start a fresh chat and I'll pick up the trail from there. 🏔️" |
| `too_many_attempts` | this is the third refused lookup of the session, or any lookup after it | Say this was the third lookup that didn't match, so you are closing this chat to keep order details safe. Ask them to start a new one with their confirmation email to hand. |

A session gets three tries. The count covers both kinds of refusal, and a successful lookup
does not reset it.

A lookup with an email the customer never typed is not a refusal and uses up no try (ADR entry
69). The model made the email up, so it is told to copy the one the customer typed. An address
that is only part of a longer one they typed does not count as typed.

| Play | Fires when | Hint |
| --- | --- | --- |
| `copy_the_email` | the email is not in anything the customer has typed this session | The customer did not type `<email>`, so nothing was looked up. Call lookup_order again with the email copied from their message, character for character. |

| Refused lookup | Plays returned | What the customer sees |
| --- | --- | --- |
| first | `recheck_details` or `different_customer` | the refusal |
| second | the same play, then `last_attempt_warning` | the refusal, and a warning that one try is left |
| third | `too_many_attempts` | why the chat is closing; then the app quits |

| Play | Fires when | Hint |
| --- | --- | --- |
| `last_attempt_warning` | this is the second refused lookup of the session | After the refusal, say plainly that they have one try left in this chat: if the next lookup doesn't match either, the chat will close. |

### How pairings are picked

1. Collect the tags of every known product on the order.
2. Score each other catalog product by how many of those tags it shares.
3. Keep products with a score of at least 1 and stock above 0.
4. Take the top two. Ties keep catalog order.

Three orders in the dataset carry a SKU that is missing from the catalog. Such a SKU has no
tags, so it adds nothing to pairings. Order #W005 has only a missing SKU, so it gets no
pairings and no offer.

## search_products

Arguments: `query`, `product` (the one thing the customer wants to buy, or empty), `tags`
(limited to the catalog's real tags), and `intent`. A product matches when the query hits
it or it carries one of the tags. Query hits rank first, so a tag can add a product or move
it up and never removes one the query names. When `product` has words and no catalog
product mentions any of them, nothing matches. A `product` that is exactly a catalog tag is
read as a tag.

Facts: `intent` (`browsing` or `specific`), `matches` (up to three products, each with
name, SKU, description, tags, availability, and a flavour), and `pairing` (one product, or
none; always none when intent is `browsing`).

| Play | Fires when | Hint | Sell |
| --- | --- | --- | --- |
| `two_picks` | intent is `browsing` and there are 2 or more matches | Offer the top two, one line each, then ask which fits. | |
| `ask_one_question` | there are no matches | Say nothing matched, then ask one question about what they will be doing. | |
| `pairs_well` | intent is `specific` and `pairing` is present | Answer their question about the product first. Then add one light sentence naming the `pairing` product and why it goes with theirs. Say it once and do not push. | yes |
| `low_stock` | a match is `selling_fast` and the query or `product` has a word of its name, or its SKU | Mention once that it is selling fast. If the customer asked how many are left, first say you cannot share exact numbers. No pressure. | yes |

`pairing` is picked for the top match with the same scoring as order pairings above: the
in-stock product sharing the most tags, with at least one. The Red Shoes and the Lampshade
share no tag with anything, so they get no pairing. This is the nearest thing to a cart
moment: the app has no cart, and a `specific` search is the customer settling on a product.

`availability` is `out_of_stock` at 0, `selling_fast` from 1 to 25, and `available` from 26
up. The count is never sent to the model. Today the Protein Bars and the Lampshade, which
both have 14, are `selling_fast`.

Code limits how often the selling plays are returned (ADR entry 34). `pairs_well` is
returned once per session: after that, no search carries a `pairing` or the play, whatever
the product. `low_stock` is returned once for each product; after that the product no
longer triggers the play, though its `availability` is still reported. A search that offers no
pairing (a `browsing` search, or a product with nothing to pair) does not use the offer up.

Neither selling play is returned once a reply this turn used the `calm_direct` mood, and the
search then carries no `pairing` (ADR entry 62). That search does not use up the pairing offer or
a product's low-stock mention.

## issue_early_risers_code

Facts: `code` or `null`, `percentOff` (10), `window` (the text
`8:00 to 10:00 AM Pacific Time`), and `nowPacific` (such as `7:59 AM`).

| Play | Fires when | Hint | Sell |
| --- | --- | --- | --- |
| `celebrate_code` | a code was issued | Give the code on its own line and say it is 10% off. Full enthusiasm: this is the summit moment. | |
| `invite_back` | outside the window | Say the promotion runs during `window` and that it is `nowPacific` now. Invite them back. Give no code. | |

- The window is 8:00:00 to 9:59:59 AM in `America/Los_Angeles`.
- One code per session. Asking again returns the same code, even after the window closes.
- A session refused outside the window gets a code if it asks again once the window opens.
- No play in any table issues a code. Only this tool does, and only when called.
- Each issued code is recorded on the session with its time and the verified email, if
  there is one. That record is for marketing and is not part of the facts.

## Expected plays for every order in the dataset

This table is the test for the order rules.

| Order | Status | SKUs missing from catalog | Expected plays | Pairings |
| --- | --- | --- | --- | --- |
| #W001 | delivered | | list_items, share_tracking, offer_pairing | Protein Bars, Skis |
| #W002 | in-transit | | list_items, share_tracking, build_anticipation | none: not delivered yet |
| #W003 | fulfilled | | list_items, set_expectation | none: not shipped |
| #W004 | error | SOCH010 | list_items, own_the_problem, flag_unknown_item | none: order failed |
| #W005 | delivered | SOBN008 | list_items, share_tracking, flag_unknown_item | none: no known items |
| #W006 | in-transit | SOGK009 | list_items, share_tracking, build_anticipation, flag_unknown_item | none: not delivered yet |
| #W007 | fulfilled | | list_items, set_expectation | none: not shipped |
| #W008 | error | | list_items, own_the_problem | none: order failed |
| #W009 | delivered | SOGK009 | list_items, share_tracking, flag_unknown_item, offer_pairing | Jetpack, Backpack |
| #W010 | in-transit | | list_items, share_tracking, build_anticipation | none: not delivered yet |

The pairings were checked with a throwaway script against the dataset, not by app code.

## What the mood does to plays

- `trail_buddy` and `patient_guide`: make every play.
- `calm_direct`: skip plays marked sell. Code checks the reply and rejects one that names
  a product that is neither on the customer's order nor a match from a search they made.
