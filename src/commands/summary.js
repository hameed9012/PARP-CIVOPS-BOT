const { SlashCommandBuilder } = require('discord.js');
const { pool } = require('../db/pool');
const { requireTier } = require('../lib/permissions');
const { infoEmbed, money } = require('../lib/theme');
const { previewPayroll } = require('../jobs/payroll');

// TODO: WEBSITE API HOOK — an economy-overview endpoint on the future website
// would serve these same aggregates.

module.exports = {
  data: new SlashCommandBuilder()
    .setName('summary')
    .setDescription('State of the whole CivOps economy (HiCom)'),

  async execute(interaction) {
    if (!(await requireTier(interaction, 'hicom'))) return;
    await interaction.deferReply({ ephemeral: true });

    const [{ rows: [circ] }, { rows: [flows] }, { rows: [pendingCounts] }] = await Promise.all([
      pool.query(
        `SELECT COALESCE(SUM(balance), 0) AS total, COUNT(*) AS orgs FROM orgs WHERE is_active = TRUE`
      ),
      pool.query(
        `SELECT
           COALESCE(SUM(amount) FILTER (WHERE direction = 'inflow'), 0) AS inflow,
           COALESCE(SUM(amount) FILTER (WHERE direction = 'outflow'), 0) AS outflow
         FROM transactions WHERE created_at >= NOW() - INTERVAL '7 days'`
      ),
      pool.query(
        `SELECT
           (SELECT COUNT(*) FROM contract_claims WHERE status = 'submitted') AS contracts,
           (SELECT COUNT(*) FROM activity_submissions WHERE status = 'pending') AS activities,
           (SELECT COUNT(*) FROM purchases WHERE fulfillment_status = 'pending') AS purchases,
           (SELECT COUNT(*) FROM applications WHERE status = 'pending') AS applications`
      ),
    ]);

    const payroll = await previewPayroll();
    const nextPayroll = payroll.reduce((sum, p) => sum + p.willPay, 0);

    const embed = infoEmbed()
      .setTitle('CivOps Economy Summary')
      .addFields(
        { name: 'In Circulation', value: money(circ.total), inline: true },
        { name: 'Active Organizations', value: String(circ.orgs), inline: true },
        { name: 'Next Weekly Payroll', value: money(nextPayroll), inline: true },
        { name: 'Inflows (7 days)', value: money(flows.inflow), inline: true },
        { name: 'Outflows (7 days)', value: money(flows.outflow), inline: true },
        { name: '​', value: '​', inline: true },
        {
          name: 'Awaiting Action',
          value:
            `Contract completions pending review: **${pendingCounts.contracts}**\n` +
            `Activity claims pending review: **${pendingCounts.activities}**\n` +
            `Purchases awaiting fulfillment: **${pendingCounts.purchases}**\n` +
            `Applications pending decision: **${pendingCounts.applications}**`,
        }
      );
    await interaction.editReply({ embeds: [embed] });
  },
};
