const { SlashCommandBuilder } = require('discord.js');
const { pool } = require('../db/pool');
const { requireTier } = require('../lib/permissions');
const { infoEmbed } = require('../lib/theme');
const { paginate, chunk } = require('../lib/pagination');

// TODO: WEBSITE API HOOK — application status lookups for the future website.

module.exports = {
  data: new SlashCommandBuilder()
    .setName('application')
    .setDescription('Organization applications (HiCom)')
    .addSubcommand((sc) =>
      sc.setName('list').setDescription('List received applications')
        .addStringOption((o) => o.setName('status').setDescription('Filter by status')
          .addChoices(
            { name: 'Pending', value: 'pending' },
            { name: 'Accepted', value: 'accepted' },
            { name: 'Rejected', value: 'rejected' }
          ))),

  async execute(interaction) {
    if (!(await requireTier(interaction, 'hicom'))) return;
    const status = interaction.options.getString('status');
    const params = [];
    let where = '';
    if (status) { params.push(status); where = 'WHERE status = $1'; }

    const { rows } = await pool.query(
      `SELECT * FROM applications ${where} ORDER BY created_at DESC LIMIT 100`,
      params
    );
    if (rows.length === 0) return interaction.reply({ content: 'No applications match that filter.', ephemeral: true });

    const badge = { pending: '🟡', accepted: '🟢', rejected: '🔴' };
    const pages = chunk(rows, 6).map((group) =>
      infoEmbed().setTitle('Organization Applications').setDescription(
        group.map((a) => {
          const ts = Math.floor(new Date(a.created_at).getTime() / 1000);
          return `${badge[a.status]} **${a.org_name}** (${a.org_type.replace('_', ' ')}) · ${a.status} · <t:${ts}:d>\n` +
            `Leader: \`${a.leader_discord}\` · Members: ${a.member_count}` +
            (a.review_note ? `\nNote: ${a.review_note.slice(0, 150)}` : '');
        }).join('\n\n')
      )
    );
    await paginate(interaction, pages);
  },
};
