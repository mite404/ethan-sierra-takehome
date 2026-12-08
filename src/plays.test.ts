import { availabilityOf } from './plays'

// The catalog today has stock of 14, 50 and more, so it cannot show where the lines are.
// These are the numbers on each side of them.
describe('what a search says about stock', () => {
  it.each([
    [0, 'out_of_stock'],
    [1, 'selling_fast'],
    [25, 'selling_fast'],
    [26, 'available'],
    [120, 'available'],
  ])('with %i left it says %s', (inventory, availability) => {
    expect(availabilityOf(inventory)).toBe(availability)
  })
})
