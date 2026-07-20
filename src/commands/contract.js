const { SlashCommandBuilder } = require('discord.js');
const { pool } = require('../db/pool');
const { requireTier, isHiCom, isSupervisor } = require('../lib/permissions');
const { infoEmbed, successEmbed, dangerEmbed, pendingEmbed, money } = require('../lib/theme');
const { postContractLog, postContractQueue, dmUser } = require('../lib/channels');
const { applyTransaction } = require('../lib/ledger');
const { findOrgForMember } = require('../lib/orgs');
const {
  getContract, recomputeContractStatus, refreshBoards, contractLabel,
} = require('../lib/contracts');

// Fetch a claim + its contract + org by contract id and (optionally) org name.
async function findClaim(contractId, { statuses, orgName } = {}) {
  const params = [contractId];
  let where = 'cc.contract_id = $1';
  if (statuses) {
    params.push(statuses);
    where += ` AND cc.status = ANY($${params.length})`;
  }
  if (orgName) {
    params.push(orgName);
    where += ` AND LOWER(o.name) = LOWER($${params.length})`;
  }
  const { rows } = await pool.query(
    `SELECT cc.*, o.name AS org_name, o.leader_discord_id,
            c.contract_type, c.reward, c.number, c.max_claims,
            cat.name AS category_name, cat.emoji AS category_emoji
     FROM contract_claims cc
     JOIN orgs o ON o.id = cc.org_id
     JOIN contracts c ON c.id = cc.contract_id
     JOIN contract_categories cat ON cat.id = c.category_id
     WHERE ${where} ORDER BY cc.claimed_at`,
    params
  );
  return rows;
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('contract')
    .setDescription('Contract claims and completion')
    .addSubcommand((sc) =>
      sc.setName('unclaim').setDescription('Release a claimed contract back to open')
        .addStringOption((o) => o.setName('id').setDescription('Contract').setRequired(true).setAutocomplete(true)))
    .addSubcommand((sc) =>
      sc.setName('complete').setDescription('Submit a claimed contract as completed')
        .addStringOption((o) => o.setName('id').setDescription('Contract').setRequired(true).setAutocomplete(true))
        .addStringOption((o) => o.setName('evidence').setDescription('Proof of completion — description or link').setRequired(true)))
    .addSubcommand((sc) =>
      sc.setName('approve').setDescription('Approve a submitted completion and pay out (Supervisor)')
        .addStringOption((o) => o.setName('id').setDescription('Contract').setRequired(true).setAutocomplete(true))
        .addStringOption((o) => o.setName('org').setDescription('Which org (multi-org contracts)'))
        .addStringOption((o) => o.setName('note').setDescription('Optional note')))
    .addSubcommand((sc) =>
      sc.setName('reject').setDescription('Reject a submitted completion (Supervisor)')
        .addStringOption((o) => o.setName('id').setDescription('Contract').setRequired(true).setAutocomplete(true))
        .addStringOption((o) => o.setName('reason').setDescription('Why the submission was rejected').setRequired(true))
        .addStringOption((o) => o.setName('org').setDescription('Which org (multi-org contracts)'))),

  async autocomplete(interaction) {
    const sub = interaction.options.getSubcommand();
    const focused = (interaction.options.getFocused() || '').toLowerCase();
    let rows;
    if (['approve', 'reject'].includes(sub)) {
      // Staff pick from submitted claims
      ({ rows } = await pool.query(
        `SELECT DISTINCT c.id, c.number, c.contract_type, cat.name AS category_name
         FROM contract_claims cc
         JOIN contracts c ON c.id = cc.contract_id
         JOIN contract_categories cat ON cat.id = c.category_id
         WHERE cc.status = 'submitted' ORDER BY cat.name, c.number LIMIT 25`
      ));
    } else {
      // Leaders pick from their org's active claims (HiCom sees all)
      const org = await findOrgForMember(interaction.member);
      const params = [];
      let where = "cc.status IN ('claimed', 'submitted')";
      if (org && !isHiCom(interaction.member)) {
        params.push(org.id);
        where += ` AND cc.org_id = $${params.length}`;
      } else if (!org && !isHiCom(interaction.member)) {
        return interaction.respond([]);
      }
      ({ rows } = await pool.query(
        `SELECT DISTINCT c.id, c.number, c.contract_type, cat.name AS category_name
         FROM contract_claims cc
         JOIN contracts c ON c.id = cc.contract_id
         JOIN contract_categories cat ON cat.id = c.category_id
         WHERE ${where} ORDER BY cat.name, c.number LIMIT 25`,
        params
      ));
    }
    const options = rows
      .map((r) => ({
        name: `${r.category_name} #${String(r.number).padStart(2, '0')} — ${r.contract_type}`,
        value: r.id,
      }))
      .filter((o) => o.name.toLowerCase().includes(focused))
      .slice(0, 25);
    await interaction.respond(options);
  },

  async execute(interaction) {
    const sub = interaction.options.getSubcommand();
    if (sub === 'unclaim') return unclaim(interaction);
    if (sub === 'complete') return complete(interaction);
    if (sub === 'approve') return review(interaction, true);
    if (sub === 'reject') return review(interaction, false);
  },
};

async function unclaim(interaction) {
  if (!(await requireTier(interaction, 'leadership'))) return;
  const contractId = interaction.options.getString('id');
  const contract = await getContract(contractId);
  if (!contract) return interaction.reply({ content: 'Contract not found.', ephemeral: true });

  let claims;
  if (isHiCom(interaction.member)) {
    claims = await findClaim(contractId, { statuses: ['claimed', 'submitted'] });
  } else {
    const org = await findOrgForMember(interaction.member);
    if (!org) return interaction.reply({ content: 'You are not registered with any organization.', ephemeral: true });
    claims = (await findClaim(contractId, { statuses: ['claimed', 'submitted'] })).filter((c) => c.org_id === org.id);
  }
  if (claims.length === 0) {
    return interaction.reply({ content: 'No active claim found on this contract for your organization.', ephemeral: true });
  }
  const claim = claims[0];

  await pool.query('DELETE FROM contract_claims WHERE id = $1', [claim.id]);
  await recomputeContractStatus(contractId);
  await refreshBoards(interaction.client);

  const label = contractLabel(contract);
  await postContractLog(interaction.client, {
    content: `↩️ **${claim.org_name}** has released ${label} — back on the board.`,
  });
  await interaction.reply({ content: `**${claim.org_name}**'s claim on **${label}** has been released. The contract is open again.`, ephemeral: true });
}

async function complete(interaction) {
  if (!(await requireTier(interaction, 'leadership'))) return;
  const contractId = interaction.options.getString('id');
  const evidence = interaction.options.getString('evidence');

  const org = await findOrgForMember(interaction.member);
  if (!org) return interaction.reply({ content: 'You are not registered with any organization.', ephemeral: true });

  const claims = await findClaim(contractId, { statuses: ['claimed'] , orgName: org.name });
  if (claims.length === 0) {
    return interaction.reply({
      content: 'No claim awaiting completion found for your organization on this contract. If it was rejected earlier, it is still held — re-submit once evidence is corrected.',
      ephemeral: true,
    });
  }
  const claim = claims[0];

  await pool.query(
    `UPDATE contract_claims SET status = 'submitted', evidence = $1, submitted_at = NOW(),
     rejection_reason = NULL WHERE id = $2`,
    [evidence, claim.id]
  );

  const label = `${claim.category_name} Contract #${String(claim.number).padStart(2, '0')} — ${claim.contract_type}`;
  const card = pendingEmbed()
    .setTitle('Contract Completion — Pending Review')
    .addFields(
      { name: 'Contract', value: label },
      { name: 'Organization', value: claim.org_name, inline: true },
      { name: 'Reward', value: money(claim.reward), inline: true },
      { name: 'Submitted By', value: `<@${interaction.user.id}>`, inline: true },
      { name: 'Evidence', value: evidence.slice(0, 1024) },
      { name: 'Review', value: `\`/contract approve id:\` or \`/contract reject id:\`` }
    );
  const supervisorPing = [process.env.ROLE_CIVILIAN_MANAGER, process.env.ROLE_CIVILIAN_SUPERVISOR]
    .filter(Boolean).map((id) => `<@&${id}>`).join(' ');
  await postContractQueue(interaction.client, { content: supervisorPing || undefined, embeds: [card] });

  await interaction.reply({
    content: `Completion submitted for **${label}**. Supervisors will review your evidence and process the payout.`,
    ephemeral: true,
  });
}

async function review(interaction, approve) {
  if (!(await requireTier(interaction, 'supervisor'))) return;
  const contractId = interaction.options.getString('id');
  const orgName = interaction.options.getString('org');

  const submitted = await findClaim(contractId, { statuses: ['submitted'], orgName });
  if (submitted.length === 0) {
    return interaction.reply({ content: 'No submitted completion found for that contract' + (orgName ? ` from **${orgName}**.` : '.'), ephemeral: true });
  }
  if (submitted.length > 1) {
    return interaction.reply({
      content: `Multiple orgs have submitted on this contract: ${submitted.map((c) => `**${c.org_name}**`).join(', ')}. Re-run with the \`org\` option.`,
      ephemeral: true,
    });
  }
  const claim = submitted[0];
  const label = `${claim.category_name} Contract #${String(claim.number).padStart(2, '0')} — ${claim.contract_type}`;

  if (approve) {
    const note = interaction.options.getString('note');
    const { transaction, balanceAfter } = await applyTransaction({
      orgId: claim.org_id,
      type: 'contract',
      direction: 'inflow',
      amount: Number(claim.reward),
      description: `Contract payout: ${label}`,
      referenceId: claim.contract_id,
      processedBy: interaction.user.id,
    });
    await pool.query(
      `UPDATE contract_claims SET status = 'approved', reviewed_by = $1, reviewed_at = NOW(), transaction_id = $2 WHERE id = $3`,
      [interaction.user.id, transaction.id, claim.id]
    );
    await recomputeContractStatus(contractId);
    await refreshBoards(interaction.client);

    await postContractLog(interaction.client, {
      content: `✅ **${claim.org_name}** — ${label} approved. Payout: ${money(claim.reward)}.`,
    });
    await dmUser(interaction.client, claim.leader_discord_id, {
      embeds: [
        successEmbed()
          .setTitle('Contract Approved')
          .setDescription(`**${label}** has been approved.${note ? `\n\nNote from review: ${note}` : ''}`)
          .addFields(
            { name: 'Payout', value: money(claim.reward), inline: true },
            { name: 'New Balance', value: money(balanceAfter), inline: true }
          ),
      ],
    });
    return interaction.reply({
      embeds: [successEmbed().setTitle('Completion Approved')
        .setDescription(`**${label}** — ${money(claim.reward)} paid to **${claim.org_name}**. New balance: ${money(balanceAfter)}.`)],
      ephemeral: true,
    });
  }

  // Reject: claim returns to 'claimed' — the org keeps the contract and can re-submit.
  const reason = interaction.options.getString('reason');
  await pool.query(
    `UPDATE contract_claims SET status = 'claimed', reviewed_by = $1, reviewed_at = NOW(), rejection_reason = $2 WHERE id = $3`,
    [interaction.user.id, reason, claim.id]
  );
  await dmUser(interaction.client, claim.leader_discord_id, {
    embeds: [
      dangerEmbed()
        .setTitle('Contract Completion Rejected')
        .setDescription(
          `Your submission for **${label}** was not approved.\n\n**Reason:** ${reason}\n\n` +
          'Your organization still holds this contract. Correct the evidence and re-submit with `/contract complete`.'
        ),
    ],
  });
  await postContractLog(interaction.client, {
    content: `❌ **${claim.org_name}** — ${label} completion rejected. The org retains the claim and may re-submit.`,
  });
  await interaction.reply({
    content: `Rejected **${claim.org_name}**'s submission on **${label}**. The org keeps the claim and can re-submit.`,
    ephemeral: true,
  });
}
