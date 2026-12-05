import { z } from 'zod'
import catalogJson from '../data/ProductCatalog.json'
import ordersJson from '../data/CustomerOrders.json'

// Both schemas are strict: Sierra's datasets stay exactly as given (ADR 27),
// so a missing, mistyped, or added field stops the app at startup.
const OrderSchema = z.strictObject({
  CustomerName: z.string(),
  Email: z.string(),
  OrderNumber: z.string(),
  ProductsOrdered: z.array(z.string()),
  Status: z.enum(['delivered', 'in-transit', 'fulfilled', 'error']),
  TrackingNumber: z.string().nullable(), // four orders in the dataset have no tracking number yet
})

const ProductSchema = z.strictObject({
  ProductName: z.string(),
  SKU: z.string(),
  Inventory: z.number(),
  Description: z.string(),
  Tags: z.array(z.string()),
})

// Exported when the first tool needs them (tickets 3 and 4).
type Order = z.infer<typeof OrderSchema>
type Product = z.infer<typeof ProductSchema>

// (schema, unknown, file name) → T, or throws an Error that names the file and the field
function parse<T>(schema: z.ZodType<T>, raw: unknown, file: string): T {
  const result = schema.safeParse(raw)
  if (!result.success) throw new Error(`${file} is not valid:\n${z.prettifyError(result.error)}`)
  return result.data
}

/**
 * Checks raw JSON against the shape of Sierra's order dataset.
 * @throws Error naming the bad field when a record is missing a field, has a wrong type, or has an extra field.
 */
export function parseOrders(raw: unknown): Order[] {
  return parse(z.array(OrderSchema), raw, 'data/CustomerOrders.json')
}

/**
 * Checks raw JSON against the shape of Sierra's product catalog.
 * @throws Error naming the bad field when a record is missing a field, has a wrong type, or has an extra field.
 */
export function parseCatalog(raw: unknown): Product[] {
  return parse(z.array(ProductSchema), raw, 'data/ProductCatalog.json')
}

/** Every order in Sierra's dataset, parsed once when this module loads. */
export const ORDERS: Order[] = parseOrders(ordersJson) // unknown JSON → Order[]

/** Every product in Sierra's catalog, parsed once when this module loads. */
export const CATALOG: Product[] = parseCatalog(catalogJson) // unknown JSON → Product[]
