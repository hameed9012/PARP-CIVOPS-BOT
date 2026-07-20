const { SlashCommandBuilder } = require('discord.js');
const { requireTier } = require('../lib/permissions');
const { infoEmbed, money } = require('../lib/theme');
const { runMaintenance, previewMaintenance } = require('../jobs/maintenance');
const { paginate, chunk } = require('../lib/pagination');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('maintenance')
    .setDescription('Weekly maintenance fees (HiCom)')
    .addSubcommand((sc) => sc.setName('run').setDescription('Run the maintenance deduction cycle now'))
    .addSubcommand((sc) => sc.setName('preview').setDescription('Preview what the next run will deduct')),

  async execute(interaction) {
    if (!(await requireTier(interaction, 'hicom'))) return;
    const sub = interaction.options.getSubcommand();

    if (sub === 'run') {
      await interaction.deferReply({ ephemeral: true });
      const result = await runMaintenance(interaction.client, interaction.user.id);
      return interaction.editReply({ embeds: [result.embed] });
    }

    if (sub === 'preview') {
      const preview = await previewMaintenance();
      if (preview.length === 0) {
        return interaction.reply({ content: 'No active organizations with maintenance fees.', ephemeral: true });
      }
      const total = preview.reduce((sum, p) => sum + p.willDeduct, 0);
      const pages = chunk(preview, 10).map((group) =>
        infoEmbed()
          .setTitle('Maintenance Preview')
          .setDescription(
            group.map((p) =>
              `${p.short ? '⚠️' : '✅'} **${p.name}** — owes ${money(p.due)}, balance ${money(p.balance)} → will deduct ${money(p.willDeduct)}` +
              (p.short ? ' (short)' : '')
            ).join('\n')
          )
          .addFields({ name: 'Total To Deduct', value: money(total) })
      );
      return paginate(interaction, pages);
    }
  },
};
