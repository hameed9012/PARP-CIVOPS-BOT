const { SlashCommandBuilder } = require('discord.js');
const { pool } = require('../db/pool');
const { requireTier, isSupervisor } = require('../lib/permissions');
const { infoEmbed, successEmbed, dangerEmbed, pendingEmbed, money } = require('../lib/theme');
const { postActivityQueue, dmUser } = require('../lib/channels');
const { applyTransaction } = require('../lib/ledger');
const { findOrgForMember, findOrgByName, orgAutocomplete, currentWeekStart } = require('../lib/orgs');
const { paginate, chunk } = require('../lib/pagination');

// TODO: WEBSITE API HOOK — activity history per org would be exposed on the
// future website's org profile pages.

const ACTIVITY_TYPES = [
  { name: 'Shift', value: 'shift' },
  { name: 'Training', value: 'training' },
  { name: 'Event', value: 'event' },
  { name: 'Other', value: 'other' },
];

module.exports = {
  data: new SlashCommandBuilder()
    .setName('activity')
    .setDescription('Weekly activity reward claims')
    .addSubcommand((sc) =>
      sc.setName('submit').setDescription('Submit an activity claim for this week (Org Leadership)')
        .addStringOption((o) => o.setName('type').setDescription('Activity type').setRequired(true).addChoices(...ACTIVITY_TYPES))
        .addStringOption((o) => o.setName('description').setDescription('What your org did this week').setRequired(true)))
    .addSubcommand((sc) =>
      sc.setName('approve').setDescription('Approve a claim and set the payout (Supervisor)')
        .addStringOption((o) => o.setName('id').setDescription('Submission').setRequired(true).setAutocomplete(true))
        .addNumberOption((o) => o.setName('amount').setDescription('Payout in dollars').setRequired(true).setMinValue(0.01))
        .addStringOption((o) => o.setName('note').setDescription('Optional note')))
    .addSubcommand((sc) =>
      sc.setName('reject').setDescription('Reject a claim (Supervisor)')
        .addStringOption((o) => o.setName('id').setDescription('Submission').setRequired(true).setAutocomplete(true))
        .addStringOption((o) => o.setName('reason').setDescription('Why the claim was rejected').setRequired(true)))
    .addSubcommand((sc) =>
      sc.setName('list').setDescription('List activity submissions')
        .addStringOption((o) => o.setName('org').setDescription('Filter by org (staff only)').setAutocomplete(true))
        .addStringOption((o) => o.setName('status').setDescription('Filter by status')
          .addChoices(
            { name: 'Pending', value: 'pending' },
            { name: 'Approved', value: 'approved' },
            { name: 'Rejected', value: 'rejected' }
          ))),

  async autocomplete(interaction) {
    const focusedOption = interaction.options.getFocused(true);
    if (focusedOption.name === 'org') return orgAutocomplete(interaction);
    // Pending submissions for approve/reject
    const focused = (focusedOption.value || '').toLowerCase();
    const { rows } = await pool.query(
      `SELECT s.id, s.activity_type, s.week_of, o.name AS org_name
       FROM activity_submissions s JOIN orgs o ON o.id = s.org_id
       WHERE s.status = 'pending' ORDER BY s.submitted_at LIMIT 25`
    );
    await interaction.respond(
      rows.map((r) => ({
        name: `${r.org_name} — ${r.activity_type} (week of ${new Date(r.week_of).toISOString().slice(0, 10)})`,
        value: r.id,
      })).filter((o) => o.name.toLowerCase().includes(focused)).slice(0, 25)
    );
  },

  async execute(interaction) {
    const sub = interaction.options.getSubcommand();
    if (sub === 'submit') return submit(interaction);
    if (sub === 'approve') return review(interaction, true);
    if (sub === 'reject') return review(interaction, false);
    if (sub === 'list') return list(interaction);
  },
};

async function submit(interaction) {
  if (!(await requireTier(interaction, 'leadership'))) return;
  const type = interaction.options.getString('type');
  const description = interaction.options.getString('description');

  const org = await findOrgForMember(interaction.member);
  if (!org) return interaction.reply({ content: 'You are not registered with any organization.', ephemeral: true });

  const weekOf = currentWeekStart();
  // One claim per org per activity type per week — pending or approved both count.
  const { rows: [existing] } = await pool.query(
    `SELECT * FROM activity_submissions
     WHERE org_id = $1 AND activity_type = $2 AND week_of = $3 AND status IN ('pending', 'approved')`,
    [org.id, type, weekOf]
  );
  if (existing) {
    return interaction.reply({
      content: `**${org.name}** already has a ${existing.status} **${type}** claim for this week. One claim per activity type per week.`,
      ephemeral: true,
    });
  }

  // A rejected claim this week may be replaced.
  await pool.query(
    `DELETE FROM activity_submissions WHERE org_id = $1 AND activity_type = $2 AND week_of = $3 AND status = 'rejected'`,
    [org.id, type, weekOf]
  );
  const { rows: [submission] } = await pool.query(
    `INSERT INTO activity_submissions (org_id, submitted_by, activity_type, description, week_of)
     VALUES ($1, $2, $3, $4, $5) RETURNING *`,
    [org.id, interaction.user.id, type, description, weekOf]
  );

  const supervisorPing = [process.env.ROLE_CIVILIAN_MANAGER, process.env.ROLE_CIVILIAN_SUPERVISOR]
    .filter(Boolean).map((id) => `<@&${id}>`).join(' ');
  await postActivityQueue(interaction.client, {
    content: supervisorPing || undefined,
    embeds: [
      pendingEmbed()
        .setTitle('Activity Claim — Pending Review')
        .addFields(
          { name: 'Organization', value: org.name, inline: true },
          { name: 'Type', value: type, inline: true },
          { name: 'Week Of', value: weekOf, inline: true },
          { name: 'Description', value: description.slice(0, 1024) },
          { name: 'Submitted By', value: `<@${interaction.user.id}>` },
          { name: 'Review', value: '`/activity approve id:` (set the payout) or `/activity reject id:`' }
        ),
    ],
  });
  await interaction.reply({
    content: `Activity claim submitted for **${org.name}** (${type}, week of ${weekOf}). Supervisors will review it and set the payout.`,
    ephemeral: true,
  });
}

async function review(interaction, approve) {
  if (!(await requireTier(interaction, 'supervisor'))) return;
  const id = interaction.options.getString('id');
  const { rows: [submission] } = await pool.query(
    `SELECT s.*, o.name AS org_name, o.leader_discord_id
     FROM activity_submissions s JOIN orgs o ON o.id = s.org_id WHERE s.id = $1`,
    [id]
  );
  if (!submission) return interaction.reply({ content: 'Submission not found.', ephemeral: true });
  if (submission.status !== 'pending') {
    return interaction.reply({ content: `That submission has already been ${submission.status}.`, ephemeral: true });
  }

  if (approve) {
    const amount = interaction.options.getNumber('amount');
    const note = interaction.options.getString('note');
    const { transaction, balanceAfter } = await applyTransaction({
      orgId: submission.org_id,
      type: 'activity',
      direction: 'inflow',
      amount,
      description: `Activity reward (${submission.activity_type}, week of ${new Date(submission.week_of).toISOString().slice(0, 10)})`,
      referenceId: submission.id,
      processedBy: interaction.user.id,
    });
    await pool.query(
      `UPDATE activity_submissions SET status = 'approved', reviewed_by = $1, review_note = $2,
       payout_amount = $3, payout_transaction_id = $4, reviewed_at = NOW() WHERE id = $5`,
      [interaction.user.id, note || null, amount, transaction.id, submission.id]
    );
    await dmUser(interaction.client, submission.leader_discord_id, {
      embeds: [
        successEmbed()
          .setTitle('Activity Claim Approved')
          .setDescription(`**${submission.org_name}**'s ${submission.activity_type} claim has been approved.${note ? `\n\nNote from review: ${note}` : ''}`)
          .addFields(
            { name: 'Payout', value: money(amount), inline: true },
            { name: 'New Balance', value: money(balanceAfter), inline: true }
          ),
      ],
    });
    return interaction.reply({
      content: `Approved — ${money(amount)} paid to **${submission.org_name}**. New balance: ${money(balanceAfter)}.`,
      ephemeral: true,
    });
  }

  const reason = interaction.options.getString('reason');
  await pool.query(
    `UPDATE activity_submissions SET status = 'rejected', reviewed_by = $1, review_note = $2, reviewed_at = NOW() WHERE id = $3`,
    [interaction.user.id, reason, submission.id]
  );
  await dmUser(interaction.client, submission.leader_discord_id, {
    embeds: [
      dangerEmbed()
        .setTitle('Activity Claim Rejected')
        .setDescription(`**${submission.org_name}**'s ${submission.activity_type} claim was not approved.\n\n**Reason:** ${reason}\n\nYou may submit a corrected claim for the same week.`),
    ],
  });
  await interaction.reply({ content: `Rejected **${submission.org_name}**'s ${submission.activity_type} claim.`, ephemeral: true });
}

async function list(interaction) {
  if (!(await requireTier(interaction, 'leadership'))) return;
  const orgName = interaction.options.getString('org');
  const status = interaction.options.getString('status');

  let org = null;
  if (!isSupervisor(interaction.member)) {
    org = await findOrgForMember(interaction.member);
    if (!org) return interaction.reply({ content: 'You are not registered with any organization.', ephemeral: true });
  } else if (orgName) {
    org = await findOrgByName(orgName);
    if (!org) return interaction.reply({ content: `No organization named **${orgName}** found.`, ephemeral: true });
  }

  const params = [];
  const where = [];
  if (org) { params.push(org.id); where.push(`s.org_id = $${params.length}`); }
  if (status) { params.push(status); where.push(`s.status = $${params.length}`); }

  const { rows } = await pool.query(
    `SELECT s.*, o.name AS org_name FROM activity_submissions s
     JOIN orgs o ON o.id = s.org_id
     ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
     ORDER BY s.submitted_at DESC LIMIT 100`,
    params
  );
  if (rows.length === 0) return interaction.reply({ content: 'No activity submissions match those filters.', ephemeral: true });

  const badge = { pending: '🟡', approved: '🟢', rejected: '🔴' };
  const pages = chunk(rows, 8).map((group) =>
    infoEmbed().setTitle('Activity Submissions').setDescription(
      group.map((s) => {
        const week = new Date(s.week_of).toISOString().slice(0, 10);
        const payout = s.payout_amount ? ` · ${money(s.payout_amount)}` : '';
        return `${badge[s.status]} **${s.org_name}** — ${s.activity_type} (week of ${week}) · ${s.status}${payout}\n${s.description.slice(0, 150)}`;
      }).join('\n\n')
    )
  );
  await paginate(interaction, pages);
}
