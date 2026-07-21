// Weekly payroll: every active org earns a check based on its employee count,
// paid in before maintenance is charged out (so the check can help cover the
// fee). Tiers are configurable via /settings payroll-tier. Orgs below the
// lowest tier earn nothing.
const { pool } = require('../db/pool');
const { applyTransaction } = require('../lib/ledger');
const { infoEmbed, money } = require('../lib/theme');
const { postOrgLog } = require('../lib/channels');
const { getPayrollTiers, payrollForEmployees } = require('../lib/settings');

/**
 * Run one payroll cycle. Returns a summary object.
 * @param {string} triggeredBy 'cron' or a Discord user ID for manual runs
 */
async function runPayroll(client, triggeredBy = 'cron') {
  const tiers = await getPayrollTiers();
  const { rows: orgs } = await pool.query(
    'SELECT * FROM orgs WHERE is_active = TRUE ORDER BY name'
  );

  let paid = 0;
  let totalPaid = 0;
  const lines = [];

  for (const org of orgs) {
    const amount = payrollForEmployees(Number(org.employee_count) || 0, tiers);
    if (amount <= 0) continue;
    const { balanceAfter } = await applyTransaction({
      orgId: org.id,
      type: 'payroll',
      direction: 'inflow',
      amount,
      description: `Weekly payroll (${org.employee_count} employees)`,
      processedBy: triggeredBy,
    });
    paid++;
    totalPaid += amount;
    lines.push({ name: org.name, employees: Number(org.employee_count), amount, balanceAfter });
  }

  await pool.query(
    'INSERT INTO payroll_runs (orgs_paid, total_paid, notes) VALUES ($1, $2, $3)',
    [paid, totalPaid, lines.length ? lines.map((l) => `${l.name} ${money(l.amount)}`).join(', ').slice(0, 2000) : null]
  );

  const embed = infoEmbed()
    .setTitle('Weekly Payroll Processed')
    .addFields(
      { name: 'Organizations Paid', value: String(paid), inline: true },
      { name: 'Total Paid', value: money(totalPaid), inline: true }
    );
  if (lines.length) {
    embed.addFields({
      name: 'Breakdown',
      value: lines
        .map((l) => `**${l.name}** — ${l.employees} emp → ${money(l.amount)} (balance ${money(l.balanceAfter)})`)
        .join('\n')
        .slice(0, 1024),
    });
  } else {
    embed.setDescription('No organizations met a payroll tier this week.');
  }
  if (client) await postOrgLog(client, { embeds: [embed] });

  return { paid, totalPaid, lines, embed };
}

/** Preview the next payroll run without moving money. */
async function previewPayroll() {
  const tiers = await getPayrollTiers();
  const { rows: orgs } = await pool.query(
    'SELECT name, employee_count, balance FROM orgs WHERE is_active = TRUE ORDER BY name'
  );
  return orgs.map((o) => {
    const employees = Number(o.employee_count) || 0;
    return {
      name: o.name,
      employees,
      willPay: payrollForEmployees(employees, tiers),
      balance: Number(o.balance),
    };
  });
}

module.exports = { runPayroll, previewPayroll };
