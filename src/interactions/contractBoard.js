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
const { resolveDeadlineHours } = require('../lib/settings');

module.exports = {
  matches: (interaction) =>
    interaction.isButton() &&
    (interaction.customId.startsWith('cboard_cat:') ||
      interaction.customId.startsWith('cbrowse:') ||
      interaction.customId.startsWith('cclaim:')),

  async execute(interaction) {
    const [action, ...args] = interaction.customId.split(':');

    // Acknowledge within Discord's 3-second window before touching the DB —
    // the first query can be slow while the Neon database wakes from idle.
    if (action === 'cboard_cat') {
      if (!isHelper(interaction.member)) {
        return interaction.reply({ content: 'The contract board is available to CivOps organization members and staff.', flags: MessageFlags.Ephemeral });
      }
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const page = await buildBrowsePage(args[0], 0);
      return interaction.editReply(page);
    }

    if (action === 'cbrowse') {
      await interaction.deferUpdate();
      const page = await buildBrowsePage(args[0], Number(args[1]));
      return interaction.editReply(page);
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

  // Acknowledge now — the claim flow runs several queries, DMs, and a board
  // refresh, which can exceed the 3-second interaction window.
  await interaction.deferUpdate();
  const fail = (content) => interaction.followUp({ content, flags: MessageFlags.Ephemeral });

  const org = await findOrgForMember(interaction.member);
  if (!org) {
    return fail('You are not registered as leadership of any organization. Contact HiCom if this is a mistake.');
  }

  const contract = await getContract(contractId);
  if (!contract || ['approved', 'removed'].includes(contract.status)) {
    return fail('This contract is no longer available.');
  }

  const claims = await getActiveClaims(contractId);
  if (claims.some((c) => c.org_id === org.id)) {
    return fail(`**${org.name}** has already claimed this contract.`);
  }
  if (claims.length >= contract.max_claims) {
    return fail('This contract has reached its claim limit.');
  }

  // Compute this claim's deadline from the contract's override (or the global
  // default). 0 hours = no deadline.
  const hours = await resolveDeadlineHours(contract.deadline_hours);
  const deadlineAt = hours > 0 ? new Date(Date.now() + hours * 3600000) : null;

  await pool.query(
    'INSERT INTO contract_claims (contract_id, org_id, claimed_by, deadline_at) VALUES ($1, $2, $3, $4) ON CONFLICT (contract_id, org_id) DO NOTHING',
    [contractId, org.id, interaction.user.id, deadlineAt]
  );
  await recomputeContractStatus(contractId);

  const label = contractLabel(contract);
  const deadlineNote = deadlineAt
    ? ` Deadline: <t:${Math.floor(deadlineAt.getTime() / 1000)}:R> (<t:${Math.floor(deadlineAt.getTime() / 1000)}:f>).`
    : '';
  await postContractLog(interaction.client, {
    content: `📋 **${org.name}** has claimed ${label} — ${money(contract.reward)}.${deadlineAt ? ` Due <t:${Math.floor(deadlineAt.getTime() / 1000)}:R>.` : ''}`,
  });
  await dmUser(interaction.client, org.leader_discord_id, {
    embeds: [
      successEmbed()
        .setTitle('Contract Claimed')
        .setDescription(
          `**${org.name}** has claimed **${label}** for ${money(contract.reward)}.\n\n` +
          (deadlineAt
            ? `Complete the work and submit evidence with \`/contract complete\` before the deadline:${deadlineNote}\nMissing it applies a tax and returns the contract to the board.`
            : 'When the work is done, submit evidence with `/contract complete`.')
        ),
    ],
  });
  await refreshBoards(interaction.client);

  // Refresh the browse the user is looking at so the claim shows immediately.
  const page = await buildBrowsePage(categoryId, index);
  await interaction.editReply(page);
  await interaction.followUp({
    content: `**${org.name}** has claimed **${label}**. Submit completion with \`/contract complete\` when the work is done.${deadlineNote}`,
    flags: MessageFlags.Ephemeral,
  });
}
