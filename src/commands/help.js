const { SlashCommandBuilder } = require('discord.js');
const { infoEmbed } = require('../lib/theme');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('help')
    .setDescription('CivOps economy bot — command overview and documentation'),

  async execute(interaction) {
    const embed = infoEmbed()
      .setTitle('CivOps Economy — Command List')
      .setDescription(
        'Every command, grouped by who can use it. Each tier can also use everything above it. ' +
        'Fields marked `id` use a dropdown — start typing and pick from the list, no need to copy anything.'
      )
      .addFields(
        {
          name: '🟢 Everyone',
          value:
            '`/help` — this list\n' +
            '`/leaderboard` — active orgs ranked by balance\n' +
            '`/shop list` — browse purchasable perks\n' +
            '**Contract board** — click a category button to browse contracts, then **Claim**',
        },
        {
          name: '🔵 Org Leadership',
          value:
            '`/org balance` — your org’s balance, employees & payroll\n' +
            '`/org history` — your org’s transaction ledger\n' +
            '`/contract complete id: evidence:` — submit finished work\n' +
            '`/contract unclaim id:` — drop a claimed contract\n' +
            '`/activity submit type: description:` — weekly activity claim\n' +
            '`/shop buy item: [note:]` — purchase a perk',
        },
        {
          name: '🟡 Supervisors',
          value:
            '`/contract approve id: [org:] [note:]` — pay out a submitted contract\n' +
            '`/contract reject id: reason: [org:]` — send it back\n' +
            '`/activity approve id: amount: [note:]` — pay an activity claim\n' +
            '`/activity reject id: reason:`\n' +
            '`/activity list [org:] [status:]`\n' +
            '`/org balance` / `/org history` for any org',
        },
        {
          name: '🔴 HiCom — organizations',
          value:
            '`/org create name: type: leader: role: [maintenance:] [employees:]`\n' +
            '`/org edit org: [leader:] [role:] [maintenance:] [employees:]`\n' +
            '`/org close name:` · `/org adjust org: amount: direction: reason:`\n' +
            '`/org transfer from: to: amount: reason:`',
        },
        {
          name: '🔴 HiCom — contract board',
          value:
            '`/contractboard post channel:` — post/refresh the board\n' +
            '`/catalog contract add category: type: description: reward: [max-claims:] [deadline-hours:]`\n' +
            '`/catalog contract deadline id: hours:` — change a contract’s deadline\n' +
            '`/catalog contract remove id:` · `/catalog contract list [category:] [status:]`\n' +
            '`/catalog contract category-add name: [emoji:]` · `category-remove name:`',
        },
        {
          name: '🔴 HiCom — shop, economy & automation',
          value:
            '`/catalog shop add name: price: type: [requires-fulfillment:] [description:]`\n' +
            '`/catalog shop remove name:` · `/catalog shop list`\n' +
            '`/shop fulfill purchase-id:` · `/shop pending`\n' +
            '`/payroll run` · `/payroll preview`\n' +
            '`/maintenance run` · `/maintenance preview`\n' +
            '`/settings view` · `deadline-hours hours:` · `deadline-tax percent:` · `payroll-tier employees: amount:`\n' +
            '`/summary` — whole-economy overview · `/application list [status:]`',
        }
      )
      .setFooter({ text: 'CivOps — Civilian Operations • deadlines default to 12h · payroll paid weekly by headcount' });

    if (process.env.DOCS_URL) {
      embed.addFields({ name: 'Documentation', value: process.env.DOCS_URL });
    }
    if (process.env.GOOGLE_FORM_URL) {
      embed.addFields({ name: 'Apply to join CivOps', value: process.env.GOOGLE_FORM_URL });
    }
    await interaction.reply({ embeds: [embed], ephemeral: true });
  },
};
