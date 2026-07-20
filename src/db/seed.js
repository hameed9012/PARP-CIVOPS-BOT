// Seeds contract categories, example contracts, and example shop items.
// Safe to re-run: skips anything that already exists.
require('dotenv').config();
const { pool } = require('./pool');

const CATEGORIES = [
  { name: 'Utility', emoji: '🔧' },
  { name: 'Medical', emoji: '🏥' },
  { name: 'Security', emoji: '🚔' },
  { name: 'Infrastructure', emoji: '🏗️' },
  { name: 'Logistics', emoji: '📦' },
];

const CONTRACTS = [
  { category: 'Utility', type: 'Road Work', reward: 6500, description: 'Handle and complete roadwork anywhere in the county. Make sure to do so efficiently and maintaining proper flow of traffic.' },
  { category: 'Utility', type: 'Power Restoration', reward: 5000, description: 'Respond to a reported power outage and restore service to the affected area. Coordinate with local units as needed.' },
  { category: 'Medical', type: 'Emergency Response', reward: 8000, description: 'Provide on-scene emergency medical response to an incident in the county. Stabilize and transport as required.' },
  { category: 'Medical', type: 'Public Health Check', reward: 4500, description: 'Run a public health checkpoint offering basic health checks to civilians in a public area.' },
  { category: 'Security', type: 'Perimeter Guard', reward: 7000, description: 'Establish and maintain a secure perimeter around a designated site for the duration of an event or operation.' },
  { category: 'Security', type: 'Escort Service', reward: 9500, description: 'Provide a protective escort for a designated individual or convoy from origin to destination without incident.' },
  { category: 'Logistics', type: 'Supply Delivery', reward: 5500, description: 'Transport and deliver a supply shipment to its designated drop-off point. Ensure the cargo arrives intact and on time.' },
  { category: 'Infrastructure', type: 'Construction Assistance', reward: 6000, description: 'Assist with an active construction project in the county. Provide labor, equipment support, and site coordination.' },
];

const SHOP_ITEMS = [
  { name: 'Advertisement Slot', price: 2500, type: 'ad_slot', requires_fulfillment: true, description: 'One advertisement for your organization posted in the server ad channel by CivOps staff.' },
  { name: 'Organization Spotlight', price: 5000, type: 'spotlight', requires_fulfillment: true, description: 'A featured spotlight on your organization in the announcements channel for one week.' },
  { name: 'Custom Event Hosting', price: 10000, type: 'custom_event', requires_fulfillment: true, description: 'CivOps staff host a custom server event centered on your organization.' },
];

async function seed() {
  for (const c of CATEGORIES) {
    await pool.query(
      'INSERT INTO contract_categories (name, emoji) VALUES ($1, $2) ON CONFLICT (name) DO NOTHING',
      [c.name, c.emoji]
    );
  }

  for (const ct of CONTRACTS) {
    const { rows: [cat] } = await pool.query('SELECT id FROM contract_categories WHERE name = $1', [ct.category]);
    if (!cat) continue;
    const { rows: [existing] } = await pool.query(
      'SELECT id FROM contracts WHERE category_id = $1 AND contract_type = $2',
      [cat.id, ct.type]
    );
    if (existing) continue;
    const { rows: [{ next }] } = await pool.query(
      'SELECT COALESCE(MAX(number), 0) + 1 AS next FROM contracts WHERE category_id = $1',
      [cat.id]
    );
    await pool.query(
      'INSERT INTO contracts (category_id, number, contract_type, description, reward, created_by) VALUES ($1, $2, $3, $4, $5, $6)',
      [cat.id, next, ct.type, ct.description, ct.reward, 'seed']
    );
  }

  for (const item of SHOP_ITEMS) {
    const { rows: [existing] } = await pool.query('SELECT id FROM shop_items WHERE name = $1', [item.name]);
    if (existing) continue;
    await pool.query(
      'INSERT INTO shop_items (name, description, price, type, requires_fulfillment) VALUES ($1, $2, $3, $4, $5)',
      [item.name, item.description, item.price, item.type, item.requires_fulfillment]
    );
  }

  console.log('Seed complete.');
  await pool.end();
}

seed().catch((err) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
