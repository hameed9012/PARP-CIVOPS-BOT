// Org lookup helpers shared across commands.
const { pool } = require('../db/pool');

/** Find an active org by exact name (case-insensitive). */
async function findOrgByName(name) {
  const { rows } = await pool.query(
    'SELECT * FROM orgs WHERE LOWER(name) = LOWER($1)',
    [name]
  );
  return rows[0] || null;
}

/**
 * Resolve the org a member belongs to. Leaders are matched by
 * leader_discord_id; everyone else by holding the org's Discord role.
 */
async function findOrgForMember(member) {
  const { rows: led } = await pool.query(
    'SELECT * FROM orgs WHERE leader_discord_id = $1 AND is_active = TRUE',
    [member.id]
  );
  if (led[0]) return led[0];
  const { rows: orgs } = await pool.query(
    'SELECT * FROM orgs WHERE is_active = TRUE AND discord_role_id IS NOT NULL'
  );
  return orgs.find((o) => member.roles.cache.has(o.discord_role_id)) || null;
}

/** Autocomplete handler for org name options. */
async function orgAutocomplete(interaction, { activeOnly = true } = {}) {
  const focused = interaction.options.getFocused() || '';
  const { rows } = await pool.query(
    `SELECT name FROM orgs WHERE name ILIKE $1 ${activeOnly ? 'AND is_active = TRUE' : ''} ORDER BY name LIMIT 25`,
    ['%' + focused + '%']
  );
  await interaction.respond(rows.map((r) => ({ name: r.name, value: r.name })));
}

const ISO_WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** Monday (UTC) of the current ISO week, as YYYY-MM-DD. */
function currentWeekStart(date = new Date()) {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = d.getUTCDay(); // 0 = Sunday
  const diff = day === 0 ? 6 : day - 1;
  d.setTime(d.getTime() - diff * (ISO_WEEK_MS / 7));
  return d.toISOString().slice(0, 10);
}

module.exports = { findOrgByName, findOrgForMember, orgAutocomplete, currentWeekStart };
