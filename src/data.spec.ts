import { CATALOG, ORDERS, parseCatalog, parseOrders } from './data'

// Expected values are copied from Sierra's PDF (appendices A and B), not read from the JSON files.

const validOrder = {
  CustomerName: 'Test Customer',
  Email: 'test@example.com',
  OrderNumber: '#W999',
  ProductsOrdered: ['SOBP001'],
  Status: 'delivered',
  TrackingNumber: 'TRK000000000',
}

const validProduct = {
  ProductName: 'Test Product',
  SKU: 'SOXX999',
  Inventory: 5,
  Description: 'A product used only in this spec.',
  Tags: ['Hiking'],
}

describe("Sierra's datasets, loaded at startup", () => {
  it('loads all ten orders', () => {
    expect(ORDERS).toHaveLength(10)
    expect(ORDERS[0]).toEqual({
      CustomerName: 'John Doe',
      Email: 'john.doe@example.com',
      OrderNumber: '#W001',
      ProductsOrdered: ['SOBP001', 'SOWB004'],
      Status: 'delivered',
      TrackingNumber: 'TRK123456789',
    })
    expect(ORDERS[9].OrderNumber).toBe('#W010')
  })

  it('keeps an order that has no tracking number yet', () => {
    expect(ORDERS[2]).toMatchObject({ OrderNumber: '#W003', Status: 'fulfilled', TrackingNumber: null })
  })

  it('loads all ten products', () => {
    expect(CATALOG).toHaveLength(10)
    expect(CATALOG[0]).toMatchObject({
      ProductName: "Bhavish's Backcountry Blaze Backpack",
      SKU: 'SOBP001',
      Inventory: 120,
      Tags: ['Backpack', 'Hiking', 'Adventure', 'Outdoor Gear'],
    })
    expect(CATALOG[9].SKU).toBe('SOSV010')
  })
})

describe('parseOrders', () => {
  it('accepts a well-formed order', () => {
    expect(parseOrders([validOrder])).toEqual([validOrder])
  })

  it('rejects an order with no email, and names the field', () => {
    const { Email: _omitted, ...noEmail } = validOrder
    expect(() => parseOrders([noEmail])).toThrow(/Email/)
  })

  it('rejects a status that is not one of the four in the dataset', () => {
    expect(() => parseOrders([{ ...validOrder, Status: 'lost' }])).toThrow(/Status/)
  })
})

describe('parseCatalog', () => {
  it('accepts a well-formed product', () => {
    expect(parseCatalog([validProduct])).toEqual([validProduct])
  })

  it('rejects inventory that is not a number, and names the field', () => {
    expect(() => parseCatalog([{ ...validProduct, Inventory: '5' }])).toThrow(/Inventory/)
  })

  // ADR 27: the datasets stay exactly as Sierra gave them.
  it('rejects a field Sierra did not give us', () => {
    expect(() => parseCatalog([{ ...validProduct, Returnable: true }])).toThrow(/Returnable/)
  })
})
