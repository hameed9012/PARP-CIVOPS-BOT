const { SlashCommandBuilder } = require('discord.js');
const { infoEmbed } = require('../lib/theme');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('help')
    .setDescription('CivOps economy bot — command overview and documentation'),

  async execute(interaction) {
    const embed = infoEmbed()
      .setTitle('CivOps Economy — Help')
      .setDescription(
        'This bot manages the CivOps economy: organization accounts, the contract board, activity rewards, the shop, and weekly maintenance.'
      )
      .addFields(
        { name: 'Organizations', value: '`/org balance` · `/org history` · `/leaderboard`' },
        { name: 'Contracts', value: 'Browse the contract board, claim a contract, then `/contract complete` with evidence. Supervisors review with `/contract approve` / `/contract reject`.' },
        { name: 'Activity rewards', value: '`/activity submit` — one claim per activity type per week. Reviewed by Supervisors.' },
        { name: 'Contracts & deadlines', value: 'Claimed contracts have a deadline (12 hours by default). Submit before it with `/contract complete`, or the org is taxed and the contract returns to the board.' },
        { name: 'Shop', value: '`/shop list` to browse, `/shop buy` to purchase (Org Leadership).' },
        { name: 'Weekly payroll', value: 'Active orgs earn a weekly check based on employee count, paid automatically alongside maintenance.' },
        { name: 'HiCom', value: '`/org create/edit/close/adjust/transfer` · `/catalog ...` · `/payroll ...` · `/maintenance ...` · `/settings ...` · `/summary` · `/application list`' }
      );
    if (process.env.DOCS_URL) {
      embed.addFields({ name: 'Documentation', value: process.env.DOCS_URL });
    }
    if (process.env.GOOGLE_FORM_URL) {
      embed.addFields({ name: 'Apply to join CivOps', value: process.env.GOOGLE_FORM_URL });
    }
    await interaction.reply({ embeds: [embed], ephemeral: true });
  },
};
