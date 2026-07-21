const { SlashCommandBuilder } = require('discord.js');
const { requireTier } = require('../lib/permissions');
const { infoEmbed, money } = require('../lib/theme');
const { runPayroll, previewPayroll } = require('../jobs/payroll');
const { paginate, chunk } = require('../lib/pagination');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('payroll')
    .setDescription('Weekly employee-count payroll (HiCom)')
    .addSubcommand((sc) => sc.setName('run').setDescription('Pay out weekly payroll now'))
    .addSubcommand((sc) => sc.setName('preview').setDescription('Preview what the next payroll run will pay')),

  async execute(interaction) {
    if (!(await requireTier(interaction, 'hicom'))) return;
    const sub = interaction.options.getSubcommand();

    if (sub === 'run') {
      const result = await runPayroll(interaction.client, interaction.user.id);
      return interaction.reply({ embeds: [result.embed], ephemeral: true });
    }

    // preview
    const preview = await previewPayroll();
    if (preview.length === 0) {
      return interaction.reply({ content: 'No active organizations to pay.', ephemeral: true });
    }
    const total = preview.reduce((sum, p) => sum + p.willPay, 0);
    const pages = chunk(preview, 10).map((group) =>
      infoEmbed()
        .setTitle('Payroll Preview')
        .setDescription(
          group.map((p) =>
            `${p.willPay > 0 ? '💵' : '➖'} **${p.name}** — ${p.employees} emp → ${p.willPay > 0 ? money(p.willPay) : 'below lowest tier'}`
          ).join('\n')
        )
        .addFields({ name: 'Total To Pay', value: money(total) })
    );
    await paginate(interaction, pages);
  },
};
