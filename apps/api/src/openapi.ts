import { z } from 'zod';
import { NewBom, NewCheck, NewItem, NewSupplier, NewUnit, SupplierItem } from './modules/items.js';
import { CarrierEvent, NewOrder } from './modules/orders.js';
import { Active, NewStaff } from './modules/people.js';
import { GiveBack, Issue, NewWork, Output, Stop } from './modules/production.js';
import { Decision, NewPurchase, NewReceipt, SupplierAnswer, SupplierEvent } from './modules/purchasing.js';
import { Hold, Result } from './modules/quality.js';
import { Adjust, AdjustDecision, Move } from './modules/stock.js';

/** One line per endpoint: method, path, who may use it, what it does, and the body it takes. */
type Endpoint = [method: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string, who: string, summary: string, body?: z.ZodType];
const ALL = 'buyer, warehouse, planner, quality, finance, admin';
export const endpoints: Endpoint[] = [
  ['post', '/auth/login', 'public', 'Sign in', z.object({ email: z.string(), password: z.string() })],
  ['post', '/auth/refresh', 'public', 'Get a new access token using the refresh cookie'],
  ['post', '/auth/logout', 'public', 'Sign out'],
  ['get', '/today', 'any role', 'What waits for me today'],
  ['get', '/suppliers', 'buyer, planner, finance, admin', 'Suppliers with their prices'],
  ['post', '/suppliers', 'buyer', 'Add a supplier', NewSupplier],
  ['put', '/suppliers/{id}/items', 'buyer', 'Set the unit, price and smallest order of an item', SupplierItem],
  ['get', '/purchase-orders', 'buyer, supplier, warehouse, planner, finance, admin', 'List orders. Suppliers see only their own. Filter: status'],
  ['post', '/purchase-orders', 'buyer', 'New order. Above your limit it waits for finance', NewPurchase],
  ['get', '/purchase-orders/{id}', 'buyer, supplier, warehouse, planner, finance, admin', 'One order with lines and receipts'],
  ['get', '/purchase-orders/{id}/message', 'buyer, supplier, admin', 'The order as a text message in the style of EDI'],
  ['post', '/purchase-orders/{id}/decision', 'finance', 'Approve or refuse, up to your own limit', Decision],
  ['post', '/purchase-orders/{id}/cancel', 'buyer', 'Cancel before goods arrive'],
  ['post', '/purchase-orders/{id}/answer', 'supplier', 'Promise a date, or decline', SupplierAnswer],
  ['post', '/purchase-orders/{id}/receipts', 'warehouse', 'Goods receipt. The same delivery note is booked once', NewReceipt],
  ['post', '/webhooks/suppliers', 'signed', 'Answer from the computer of a supplier. Needs an X-Signature header (HMAC SHA-256 of the body)', SupplierEvent],
  ['post', '/sandbox/purchase-orders/{id}/answer', 'buyer, admin', 'Sandbox: play the answer of a supplier', SupplierAnswer],
  ['get', '/warehouses', ALL, 'My warehouses with bins and lines'],
  ['get', '/stock', ALL, 'Stock by item and warehouse. Query: search, kind, warehouseId'],
  ['get', '/stock.csv', ALL, 'Stock as a CSV file'],
  ['post', '/stock/move', 'warehouse', 'Move free stock to another bin', Move],
  ['post', '/stock/adjust', 'warehouse', 'Book a count. Large differences wait for finance', Adjust],
  ['get', '/adjustments', 'warehouse, finance, admin', 'Stock corrections. Filter: status'],
  ['post', '/adjustments/{id}/decision', 'finance', 'Accept or refuse a correction', AdjustDecision],
  ['get', '/batches', ALL, 'Batches in stock. Query: itemId, status, search'],
  ['get', '/batches/{id}', ALL, 'One batch: places, ledger, checks, where it came from and where it went'],
  ['post', '/batches/{id}/hold', 'quality', 'Stop a released batch. Reservations are taken away', Hold],
  ['get', '/scan/{code}', ALL, 'What a label means: batch, bin or order'],
  ['get', '/items', ALL, 'Items. Query: search, kind'],
  ['post', '/items', 'planner, admin', 'Add an item', NewItem],
  ['get', '/items/{id}', ALL, 'One item with units, checks, suppliers and bills of materials'],
  ['post', '/items/{id}/units', 'planner, buyer, admin', 'Add a unit, for example 1 roll = 100 m', NewUnit],
  ['post', '/items/{id}/checks', 'quality, admin', 'Set what quality measures', NewCheck],
  ['post', '/items/{id}/boms', 'planner', 'New version of a bill of materials (a draft)', NewBom],
  ['post', '/boms/{id}/activate', 'planner', 'Use this version from now on'],
  ['get', '/work-orders', ALL, 'List work orders. Filter: status (active = not finished)'],
  ['post', '/work-orders', 'planner', 'New work order', NewWork],
  ['get', '/work-orders/{id}', ALL, 'One work order with materials, batches and output'],
  ['post', '/work-orders/{id}/release', 'planner', 'Reserve all materials, or nothing'],
  ['post', '/work-orders/{id}/reserve', 'planner', 'Look again for missing materials'],
  ['post', '/work-orders/{id}/issue', 'warehouse', 'Take reserved material out of the stock', Issue],
  ['post', '/work-orders/{id}/return', 'warehouse', 'Bring unused material back', GiveBack],
  ['post', '/work-orders/{id}/outputs', 'planner, warehouse', 'Book good and scrap pieces. The same requestKey is booked once', Output],
  ['post', '/work-orders/{id}/finish', 'planner', 'End before all pieces are made'],
  ['post', '/work-orders/{id}/cancel', 'planner', 'Cancel before material is issued'],
  ['get', '/downtimes', ALL, 'Stopped lines'],
  ['post', '/downtimes', 'planner, warehouse', 'A line has stopped', Stop],
  ['post', '/downtimes/{id}/end', 'planner, warehouse', 'The line runs again'],
  ['get', '/inspections', ALL, 'List inspections. Filter: status'],
  ['get', '/inspections/{id}', ALL, 'One inspection with limits and results'],
  ['post', '/inspections/{id}/result', 'quality', 'Enter the measured values. The server decides', Result],
  ['get', '/orders', ALL, 'Customer orders. Filter: status (active = not sent)'],
  ['post', '/orders', 'planner', 'New customer order', NewOrder],
  ['post', '/orders/import', 'planner', 'Many orders from a CSV file (send the text). Query: warehouseId. All lines or nothing'],
  ['get', '/orders/{id}', ALL, 'One customer order with batches'],
  ['post', '/orders/{id}/pack', 'warehouse', 'Reserve released goods and book the carrier'],
  ['post', '/orders/{id}/unpack', 'warehouse', 'Give the goods back'],
  ['post', '/orders/{id}/send', 'warehouse', 'Send the goods'],
  ['post', '/orders/{id}/cancel', 'planner', 'Cancel an open order'],
  ['post', '/webhooks/carrier', 'signed', 'News from the carrier. Needs an X-Signature header (HMAC SHA-256 of the body)', CarrierEvent],
  ['post', '/sandbox/orders/{id}/delivered', 'warehouse, admin', 'Sandbox: play the delivery'],
  ['get', '/plan', 'planner, buyer, admin', 'What to buy and make, forecast, reorder points and line load. Query: warehouseId'],
  ['get', '/reports', 'finance, planner, buyer, admin', 'Suppliers, age of stock, yield, deliveries, stopped lines. Query: days, warehouseId'],
  ['get', '/jobs/failed', 'admin, buyer', 'Orders and parcels that could not be sent'],
  ['post', '/jobs/{id}/retry', 'admin, buyer', 'Try again'],
  ['get', '/notifications', 'any role', 'List messages'],
  ['post', '/notifications/{id}/retry', 'admin', 'Send a failed message again'],
  ['get', '/admin/stock-check', 'admin, finance', 'Compare the stock with the ledger and the reservations'],
  ['get', '/admin/users', 'admin', 'List users'],
  ['post', '/admin/users', 'admin', 'Add an account with its warehouses and approval limit', NewStaff],
  ['patch', '/admin/users/{id}', 'admin', 'Block or unblock a user', Active],
  ['get', '/admin/audit', 'admin', 'Audit history. Query: search'],
];

const error = { description: 'Error', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } };

export function openapi() {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const [method, path, who, summary, body] of endpoints) {
    const parameters: unknown[] = [...path.matchAll(/\{(\w+)\}/g)].map(([, name]) => ({ name, in: 'path', required: true, schema: name === 'code' ? { type: 'string' } : { type: 'string', format: 'uuid' } }));
    if (who === 'signed') parameters.push({ name: 'X-Signature', in: 'header', required: true, schema: { type: 'string' } });
    (paths[path] ??= {})[method] = {
      tags: [path.split('/')[1]], summary, description: `Allowed for: ${who}`, parameters,
      security: ['public', 'signed'].includes(who) ? [] : [{ bearer: [] }],
      ...(body && { requestBody: { required: true, content: { 'application/json': { schema: z.toJSONSchema(body, { io: 'input', target: 'draft-2020-12' }) } } } }),
      responses: { '2XX': { description: 'Success' }, '400': error, '401': error, '403': error, '404': error, '409': error, '422': error, '429': error, '503': error },
    };
  }
  return {
    openapi: '3.1.0',
    info: { title: 'SupplySphere API', version: '1.0.0', description: 'Suppliers, purchasing, goods receipt, stock, bills of materials, production, quality and dispatch. Money and quantities are sent as text, for example "299.00". Lists return { data, page, pageSize, total }.' },
    servers: [{ url: '/api/v1' }],
    components: {
      securitySchemes: { bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
      schemas: { Error: { type: 'object', properties: { error: { type: 'object', properties: { code: { type: 'string' }, message: { type: 'string' }, fields: { type: 'object' }, requestId: { type: 'string' } } } } } },
    },
    paths,
  };
}
