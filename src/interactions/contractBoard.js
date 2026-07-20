// Handles the contract board's buttons:
//   cboard_cat:<categoryId>          — open ephemeral category browse
//   cbrowse:<categoryId>:<index>     — navigate the browse
//   cclaim:<contractId>:<catId>:<ix> — claim a contract
const { MessageFlags } = require('discord.js');
const { pool } = require('../db/pool');
const { isLeadership, isMember, isHelper } = require('../lib/permissions');
const { findOrgForMember } = require('../lib/orgs');
const { money, successEmbed } = require('../lib/theme');
const { postContractLog, dmUser } = require('../lib/channels');
const {
  buildBrowsePage, getContract, getActiveClaims, recomputeContractStatus,
  refreshBoards, contractLabel,
} = require('../lib/contracts');

module.exports = {
  matches: (interaction) =>
    interaction.isButton() &&
    (interaction.customId.startsWith('cboard_cat:') ||
      interaction.customId.startsWith('cbrowse:') ||
      interaction.customId.startsWith('cclaim:')),

  async execute(interaction) {
    const [action, ...args] = interaction.customId.split(':');

    if (action === 'cboard_cat') {
      if (!isHelper(interaction.member)) {
        return interaction.reply({ content: 'The contract board is available to CivOps organization members and staff.', flags: MessageFlags.Ephemeral });
      }
      const page = await buildBrowsePage(args[0], 0);
      return interaction.reply({ ...page, flags: MessageFlags.Ephemeral });
    }

    if (action === 'cbrowse') {
      const page = await buildBrowsePage(args[0], Number(args[1]));
      return interaction.update(page);
    }

    if (action === 'cclaim') {
      return claim(interaction, args[0], args[1], Number(args[2]));
    }
  },
};

async function claim(interaction, contractId, categoryId, index) {
  if (!isLeadership(interaction.member)) {
    return interaction.reply({
      content: 'Only organization leadership can claim contracts. Ask your org leader to claim it.',
      flags: MessageFlags.Ephemeral,
    });
  }

  const org = await findOrgForMember(interaction.member);
  if (!org) {
    return interaction.reply({
      content: 'You are not registered as leadership of any organization. Contact HiCom if this is a mistake.',
      flags: MessageFlags.Ephemeral,
    });
  }

  const contract = await getContract(contractId);
  if (!contract || ['approved', 'removed'].includes(contract.status)) {
    return interaction.reply({ content: 'This contract is no longer available.', flags: MessageFlags.Ephemeral });
  }

  const claims = await getActiveClaims(contractId);
  if (claims.some((c) => c.org_id === org.id)) {
    return interaction.reply({ content: `**${org.name}** has already claimed this contract.`, flags: MessageFlags.Ephemeral });
  }
  if (claims.length >= contract.max_claims) {
    return interaction.reply({ content: 'This contract has reached its claim limit.', flags: MessageFlags.Ephemeral });
  }

  await pool.query(
    'INSERT INTO contract_claims (contract_id, org_id, claimed_by) VALUES ($1, $2, $3) ON CONFLICT (contract_id, org_id) DO NOTHING',
    [contractId, org.id, interaction.user.id]
  );
  await recomputeContractStatus(contractId);

  const label = contractLabel(contract);
  await postContractLog(interaction.client, {
    content: `📋 **${org.name}** has claimed ${label} — ${money(contract.reward)}`,
  });
  await dmUser(interaction.client, org.leader_discord_id, {
    embeds: [
      successEmbed()
        .setTitle('Contract Claimed')
        .setDescription(
          `**${org.name}** has claimed **${label}** for ${money(contract.reward)}.\n\n` +
          'When the work is done, submit evidence with `/contract complete`.'
        ),
    ],
  });
  await refreshBoards(interaction.client);

  // Refresh the browse the user is looking at so the claim shows immediately.
  const page = await buildBrowsePage(categoryId, index);
  await interaction.update(page);
  await interaction.followUp({
    content: `**${org.name}** has claimed **${label}**. Submit completion with \`/contract complete\` when the work is done.`,
    flags: MessageFlags.Ephemeral,
  });
}
