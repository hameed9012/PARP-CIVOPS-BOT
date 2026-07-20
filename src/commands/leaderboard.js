const { SlashCommandBuilder } = require('discord.js');
const { pool } = require('../db/pool');
const { infoEmbed, money } = require('../lib/theme');
const { paginate, chunk } = require('../lib/pagination');

// TODO: WEBSITE API HOOK — the future website's public leaderboard reads the
// same query: active orgs ordered by balance.

const TYPE_LABELS = {
  business: 'Business',
  mafia: 'Mafia',
  law_enforcement: 'Law Enforcement',
  other: 'Other',
};

module.exports = {
  data: new SlashCommandBuilder()
    .setName('leaderboard')
    .setDescription('Active organizations ranked by balance'),

  async execute(interaction) {
    const { rows } = await pool.query(
      'SELECT name, org_type, balance, weekly_maintenance FROM orgs WHERE is_active = TRUE ORDER BY balance DESC, name'
    );
    if (rows.length === 0) {
      return interaction.reply({ content: 'No active organizations are registered yet.', ephemeral: true });
    }
    const medals = ['🥇', '🥈', '🥉'];
    const pages = chunk(rows.map((o, i) => ({ ...o, rank: i + 1 })), 10).map((group) =>
      infoEmbed().setTitle('CivOps Economy Leaderboard').setDescription(
        group.map((o) => {
          const badge = medals[o.rank - 1] || `**${o.rank}.**`;
          return `${badge} **${o.name}** — ${money(o.balance)}\n${TYPE_LABELS[o.org_type] || o.org_type} · maintenance ${money(o.weekly_maintenance)}/wk`;
        }).join('\n\n')
      )
    );
    await paginate(interaction, pages, { ephemeral: false });
  },
};
