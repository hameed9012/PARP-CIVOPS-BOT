// Tunable economy settings and payroll tiers, all DB-backed so HiCom can
// change them live via commands without a redeploy.
//
// TODO: WEBSITE API HOOK — a future admin website would read/write these same
// settings and tiers.
const { pool } = require('../db/pool');

const DEFAULTS = {
  default_deadline_hours: '12',
  deadline_tax_percent: '25',
};

/** Read a setting as a string, falling back to the built-in default. */
async function getSetting(key) {
  const { rows } = await pool.query('SELECT value FROM app_settings WHERE key = $1', [key]);
  return rows[0] ? rows[0].value : (DEFAULTS[key] ?? null);
}

/** Read a setting as a number. */
async function getNumberSetting(key) {
  return Number(await getSetting(key));
}

/** Upsert a setting. */
async function setSetting(key, value) {
  await pool.query(
    `INSERT INTO app_settings (key, value, updated_at) VALUES ($1, $2, NOW())
     ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = NOW()`,
    [key, String(value)]
  );
}

/** All payroll tiers, ordered by threshold ascending. */
async function getPayrollTiers() {
  const { rows } = await pool.query(
    'SELECT min_employees, weekly_amount FROM payroll_tiers ORDER BY min_employees ASC'
  );
  return rows.map((r) => ({ minEmployees: r.min_employees, weeklyAmount: Number(r.weekly_amount) }));
}

/** Add or update a tier. Amount of 0 removes it. */
async function setPayrollTier(minEmployees, weeklyAmount) {
  if (weeklyAmount <= 0) {
    await pool.query('DELETE FROM payroll_tiers WHERE min_employees = $1', [minEmployees]);
    return;
  }
  await pool.query(
    `INSERT INTO payroll_tiers (min_employees, weekly_amount) VALUES ($1, $2)
     ON CONFLICT (min_employees) DO UPDATE SET weekly_amount = $2`,
    [minEmployees, weeklyAmount]
  );
}

/**
 * The weekly payroll an org with `employeeCount` employees earns:
 * the amount of the highest tier whose threshold it meets, or 0 if below
 * every tier.
 */
function payrollForEmployees(employeeCount, tiers) {
  let amount = 0;
  for (const tier of tiers) {
    if (employeeCount >= tier.minEmployees) amount = tier.weeklyAmount;
  }
  return amount;
}

/**
 * Resolve the deadline for a claim given a contract's per-contract override.
 * Returns a number of hours (0 = no deadline).
 */
async function resolveDeadlineHours(contractDeadlineHours) {
  if (contractDeadlineHours === null || contractDeadlineHours === undefined) {
    return await getNumberSetting('default_deadline_hours');
  }
  return Number(contractDeadlineHours);
}

module.exports = {
  getSetting,
  getNumberSetting,
  setSetting,
  getPayrollTiers,
  setPayrollTier,
  payrollForEmployees,
  resolveDeadlineHours,
};
