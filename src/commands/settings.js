const { SlashCommandBuilder } = require('discord.js');
const { requireTier } = require('../lib/permissions');
const { infoEmbed, successEmbed, money } = require('../lib/theme');
const {
  getNumberSetting, setSetting, getPayrollTiers, setPayrollTier,
} = require('../lib/settings');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('settings')
    .setDescription('Tunable economy settings (HiCom)')
    .addSubcommand((sc) => sc.setName('view').setDescription('View all economy settings and payroll tiers'))
    .addSubcommand((sc) =>
      sc.setName('deadline-hours').setDescription('Set the default contract deadline (hours)')
        .addIntegerOption((o) => o.setName('hours').setDescription('Default hours to complete a contract (0 = no deadline)').setRequired(true).setMinValue(0).setMaxValue(8760)))
    .addSubcommand((sc) =>
      sc.setName('deadline-tax').setDescription('Set the tax for missing a contract deadline (% of reward)')
        .addNumberOption((o) => o.setName('percent').setDescription('Percent of the reward taxed on a missed deadline').setRequired(true).setMinValue(0).setMaxValue(100)))
    .addSubcommand((sc) =>
      sc.setName('payroll-tier').setDescription('Add, update, or remove a weekly payroll tier')
        .addIntegerOption((o) => o.setName('employees').setDescription('Minimum employees for this tier').setRequired(true).setMinValue(1))
        .addNumberOption((o) => o.setName('amount').setDescription('Weekly amount for this tier (0 removes the tier)').setRequired(true).setMinValue(0))),

  async execute(interaction) {
    if (!(await requireTier(interaction, 'hicom'))) return;
    const sub = interaction.options.getSubcommand();

    if (sub === 'view') {
      const [defaultHours, taxPercent, tiers] = await Promise.all([
        getNumberSetting('default_deadline_hours'),
        getNumberSetting('deadline_tax_percent'),
        getPayrollTiers(),
      ]);
      const tierText = tiers.length
        ? tiers.map((t) => `• **${t.minEmployees}+** employees → ${money(t.weeklyAmount)}/wk`).join('\n')
        : 'No payroll tiers configured.';
      const embed = infoEmbed()
        .setTitle('CivOps Economy Settings')
        .addFields(
          { name: 'Default Contract Deadline', value: defaultHours > 0 ? `${defaultHours} hours` : 'No deadline', inline: true },
          { name: 'Missed-Deadline Tax', value: `${taxPercent}% of reward`, inline: true },
          { name: 'Weekly Payroll Tiers', value: tierText }
        );
      return interaction.reply({ embeds: [embed], ephemeral: true });
    }

    if (sub === 'deadline-hours') {
      const hours = interaction.options.getInteger('hours');
      await setSetting('default_deadline_hours', hours);
      return interaction.reply({
        content: `Default contract deadline set to ${hours > 0 ? `**${hours} hours**` : '**no deadline**'}. Applies to contracts without a per-contract override, on their next claim.`,
        ephemeral: true,
      });
    }

    if (sub === 'deadline-tax') {
      const percent = interaction.options.getNumber('percent');
      await setSetting('deadline_tax_percent', percent);
      return interaction.reply({ content: `Missed-deadline tax set to **${percent}%** of the contract reward.`, ephemeral: true });
    }

    if (sub === 'payroll-tier') {
      const employees = interaction.options.getInteger('employees');
      const amount = interaction.options.getNumber('amount');
      await setPayrollTier(employees, amount);
      const tiers = await getPayrollTiers();
      const tierText = tiers.length
        ? tiers.map((t) => `• **${t.minEmployees}+** → ${money(t.weeklyAmount)}/wk`).join('\n')
        : 'No payroll tiers configured.';
      return interaction.reply({
        embeds: [
          successEmbed()
            .setTitle('Payroll Tiers Updated')
            .setDescription(amount > 0
              ? `Tier **${employees}+ employees → ${money(amount)}/wk** saved.`
              : `Tier **${employees}+ employees** removed.`)
            .addFields({ name: 'Current Tiers', value: tierText }),
        ],
        ephemeral: true,
      });
    }
  },
};
