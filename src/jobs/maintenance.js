// Weekly maintenance: every active org is charged its weekly_maintenance.
// Orgs that can't cover the full amount are deducted down to $0 — balances
// never go negative. The same run marks the start of a new activity week
// (activity submissions key on week_of, so the reset is implicit — a new
// week means a new week_of value and fresh claims are allowed).
const cron = require('node-cron');
const { pool } = require('../db/pool');
const { applyTransaction } = require('../lib/ledger');
const { infoEmbed, money } = require('../lib/theme');
const { postOrgLog } = require('../lib/channels');
const { runPayroll } = require('./payroll');

/**
 * Run one maintenance cycle. Returns a summary object.
 * @param {string} triggeredBy 'cron' or a Discord user ID for manual runs
 */
async function runMaintenance(client, triggeredBy = 'cron') {
  const { rows: orgs } = await pool.query(
    'SELECT * FROM orgs WHERE is_active = TRUE AND weekly_maintenance > 0 ORDER BY name'
  );

  let processed = 0;
  let totalDeducted = 0;
  const shortfalls = [];

  for (const org of orgs) {
    const due = Number(org.weekly_maintenance);
    const { transaction, balanceAfter, partial } = await applyTransaction({
      orgId: org.id,
      type: 'maintenance',
      direction: 'outflow',
      amount: due,
      description: 'Weekly maintenance fee',
      processedBy: triggeredBy,
      allowPartial: true,
    });
    processed++;
    const deducted = transaction ? Number(transaction.amount) : 0;
    totalDeducted += deducted;
    if (partial || !transaction) {
      shortfalls.push({ name: org.name, due, deducted, balanceAfter });
    }
  }

  const notes = shortfalls.length
    ? `Shortfalls: ${shortfalls.map((s) => `${s.name} (${money(s.deducted)}/${money(s.due)})`).join(', ')}`
    : null;
  await pool.query(
    'INSERT INTO maintenance_runs (orgs_processed, total_deducted, notes) VALUES ($1, $2, $3)',
    [processed, totalDeducted, notes]
  );

  const embed = infoEmbed()
    .setTitle('Weekly Maintenance Processed')
    .addFields(
      { name: 'Organizations Processed', value: String(processed), inline: true },
      { name: 'Total Deducted', value: money(totalDeducted), inline: true }
    );
  if (shortfalls.length) {
    embed.addFields({
      name: 'Could Not Cover Full Amount',
      value: shortfalls
        .map((s) => `**${s.name}** — owed ${money(s.due)}, deducted ${money(s.deducted)}, balance now ${money(s.balanceAfter)}`)
        .join('\n')
        .slice(0, 1024),
    });
  }
  if (client) await postOrgLog(client, { embeds: [embed] });

  return { processed, totalDeducted, shortfalls, embed };
}

/** Preview the next run without moving money. */
async function previewMaintenance() {
  const { rows: orgs } = await pool.query(
    'SELECT name, balance, weekly_maintenance FROM orgs WHERE is_active = TRUE AND weekly_maintenance > 0 ORDER BY name'
  );
  return orgs.map((o) => {
    const balance = Number(o.balance);
    const due = Number(o.weekly_maintenance);
    return {
      name: o.name,
      balance,
      due,
      willDeduct: Math.min(balance, due),
      short: balance < due,
    };
  });
}

/** Schedule the weekly cron from MAINTENANCE_DAY / MAINTENANCE_HOUR (UTC). */
function schedule(client) {
  const day = Number(process.env.MAINTENANCE_DAY ?? 1);
  const hour = Number(process.env.MAINTENANCE_HOUR ?? 9);
  const expression = `0 ${hour} * * ${day}`;
  cron.schedule(expression, async () => {
    try {
      // Pay payroll in first so the check can help cover the maintenance fee,
      // then charge maintenance.
      const pay = await runPayroll(client, 'cron');
      console.log(`Payroll run complete: ${pay.paid} orgs, ${pay.totalPaid} paid.`);
      const result = await runMaintenance(client, 'cron');
      console.log(`Maintenance run complete: ${result.processed} orgs, ${result.totalDeducted} deducted.`);
    } catch (err) {
      console.error('Scheduled weekly job failed:', err);
    }
  }, { timezone: 'UTC' });
  console.log(`Weekly payroll + maintenance scheduled: day ${day}, ${hour}:00 UTC (cron "${expression}").`);
}

module.exports = { runMaintenance, previewMaintenance, schedule };
