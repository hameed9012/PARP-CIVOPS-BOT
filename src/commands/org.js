const { SlashCommandBuilder } = require('discord.js');
const { pool } = require('../db/pool');
const { requireTier, isHiCom, isSupervisor } = require('../lib/permissions');
const { infoEmbed, successEmbed, dangerEmbed, money } = require('../lib/theme');
const { postOrgLog, postAuditLog } = require('../lib/channels');
const { applyTransaction, InsufficientFundsError } = require('../lib/ledger');
const { findOrgByName, findOrgForMember, orgAutocomplete } = require('../lib/orgs');
const { paginate, chunk } = require('../lib/pagination');
const { withTransaction } = require('../db/pool');
const { getPayrollTiers, payrollForEmployees } = require('../lib/settings');

// TODO: WEBSITE API HOOK — org balances and profiles served here would also be
// exposed by the future website API (read-only org overview).

const ORG_TYPES = [
  { name: 'Business', value: 'business' },
  { name: 'Mafia', value: 'mafia' },
  { name: 'Law Enforcement', value: 'law_enforcement' },
  { name: 'Other', value: 'other' },
];

module.exports = {
  data: new SlashCommandBuilder()
    .setName('org')
    .setDescription('Organization account management')
    .addSubcommand((sc) =>
      sc.setName('create').setDescription('Create a new org account (HiCom)')
        .addStringOption((o) => o.setName('name').setDescription('Organization name').setRequired(true))
        .addStringOption((o) => o.setName('type').setDescription('Organization type').setRequired(true).addChoices(...ORG_TYPES))
        .addUserOption((o) => o.setName('leader').setDescription('Org leader').setRequired(true))
        .addRoleOption((o) => o.setName('role').setDescription("The org's Discord role").setRequired(true))
        .addNumberOption((o) => o.setName('maintenance').setDescription('Weekly maintenance (default $500)').setMinValue(0))
        .addIntegerOption((o) => o.setName('employees').setDescription('Employee count (sets weekly payroll tier)').setMinValue(0)))
    .addSubcommand((sc) =>
      sc.setName('edit').setDescription("Update an org's leader, role, maintenance, or employee count (HiCom)")
        .addStringOption((o) => o.setName('org').setDescription('Organization').setRequired(true).setAutocomplete(true))
        .addUserOption((o) => o.setName('leader').setDescription('New org leader'))
        .addRoleOption((o) => o.setName('role').setDescription("New Discord role"))
        .addNumberOption((o) => o.setName('maintenance').setDescription('New weekly maintenance').setMinValue(0))
        .addIntegerOption((o) => o.setName('employees').setDescription('New employee count').setMinValue(0)))
    .addSubcommand((sc) =>
      sc.setName('close').setDescription('Close an org account (HiCom)')
        .addStringOption((o) => o.setName('name').setDescription('Organization').setRequired(true).setAutocomplete(true)))
    .addSubcommand((sc) =>
      sc.setName('balance').setDescription('View an org balance')
        .addStringOption((o) => o.setName('org').setDescription('Organization (staff only)').setAutocomplete(true)))
    .addSubcommand((sc) =>
      sc.setName('history').setDescription('View transaction history')
        .addStringOption((o) => o.setName('org').setDescription('Organization (staff only)').setAutocomplete(true))
        .addIntegerOption((o) => o.setName('limit').setDescription('Number of transactions (default 20)').setMinValue(1).setMaxValue(100)))
    .addSubcommand((sc) =>
      sc.setName('adjust').setDescription('Manual balance adjustment (HiCom)')
        .addStringOption((o) => o.setName('org').setDescription('Organization').setRequired(true).setAutocomplete(true))
        .addNumberOption((o) => o.setName('amount').setDescription('Amount in dollars').setRequired(true).setMinValue(0.01))
        .addStringOption((o) => o.setName('direction').setDescription('Inflow or outflow').setRequired(true)
          .addChoices({ name: 'Inflow', value: 'inflow' }, { name: 'Outflow', value: 'outflow' }))
        .addStringOption((o) => o.setName('reason').setDescription('Reason for the adjustment').setRequired(true)))
    .addSubcommand((sc) =>
      sc.setName('transfer').setDescription('Transfer funds between orgs (HiCom)')
        .addStringOption((o) => o.setName('from').setDescription('Source org').setRequired(true).setAutocomplete(true))
        .addStringOption((o) => o.setName('to').setDescription('Destination org').setRequired(true).setAutocomplete(true))
        .addNumberOption((o) => o.setName('amount').setDescription('Amount in dollars').setRequired(true).setMinValue(0.01))
        .addStringOption((o) => o.setName('reason').setDescription('Reason for the transfer').setRequired(true))),

  async autocomplete(interaction) {
    await orgAutocomplete(interaction);
  },

  async execute(interaction) {
    const sub = interaction.options.getSubcommand();
    if (sub === 'create') return create(interaction);
    if (sub === 'edit') return edit(interaction);
    if (sub === 'close') return close(interaction);
    if (sub === 'balance') return balance(interaction);
    if (sub === 'history') return history(interaction);
    if (sub === 'adjust') return adjust(interaction);
    if (sub === 'transfer') return transfer(interaction);
  },
};

async function create(interaction) {
  if (!(await requireTier(interaction, 'hicom'))) return;
  const name = interaction.options.getString('name').trim();
  const type = interaction.options.getString('type');
  const leader = interaction.options.getUser('leader');
  const role = interaction.options.getRole('role');
  const maintenance = interaction.options.getNumber('maintenance') ?? 500;
  const employees = interaction.options.getInteger('employees') ?? 0;

  if (await findOrgByName(name)) {
    return interaction.reply({ content: `An organization named **${name}** already exists.`, ephemeral: true });
  }

  const { rows: [org] } = await pool.query(
    `INSERT INTO orgs (name, org_type, discord_role_id, leader_discord_id, weekly_maintenance, employee_count)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
    [name, type, role.id, leader.id, maintenance, employees]
  );

  const embed = successEmbed()
    .setTitle('Organization Registered')
    .setDescription(`**${org.name}** has been registered with CivOps.`)
    .addFields(
      { name: 'Type', value: type.replace('_', ' '), inline: true },
      { name: 'Leader', value: `<@${leader.id}>`, inline: true },
      { name: 'Role', value: `<@&${role.id}>`, inline: true },
      { name: 'Starting Balance', value: money(0), inline: true },
      { name: 'Weekly Maintenance', value: money(maintenance), inline: true },
      { name: 'Employees', value: String(employees), inline: true }
    );
  await postOrgLog(interaction.client, { embeds: [embed] });
  await interaction.reply({ embeds: [embed], ephemeral: true });
}

async function edit(interaction) {
  if (!(await requireTier(interaction, 'hicom'))) return;
  const name = interaction.options.getString('org');
  const org = await findOrgByName(name);
  if (!org) return interaction.reply({ content: `No organization named **${name}** found.`, ephemeral: true });

  const leader = interaction.options.getUser('leader');
  const role = interaction.options.getRole('role');
  const maintenance = interaction.options.getNumber('maintenance');
  const employees = interaction.options.getInteger('employees');

  const updates = [];
  const params = [];
  const changed = [];
  if (leader) { params.push(leader.id); updates.push(`leader_discord_id = $${params.length}`); changed.push(`Leader → <@${leader.id}>`); }
  if (role) { params.push(role.id); updates.push(`discord_role_id = $${params.length}`); changed.push(`Role → <@&${role.id}>`); }
  if (maintenance !== null) { params.push(maintenance); updates.push(`weekly_maintenance = $${params.length}`); changed.push(`Weekly maintenance → ${money(maintenance)}`); }
  if (employees !== null) { params.push(employees); updates.push(`employee_count = $${params.length}`); changed.push(`Employees → ${employees}`); }

  if (updates.length === 0) {
    return interaction.reply({ content: 'Nothing to change — provide at least one field (leader, role, maintenance, or employees).', ephemeral: true });
  }
  params.push(org.id);
  await pool.query(`UPDATE orgs SET ${updates.join(', ')} WHERE id = $${params.length}`, params);

  const embed = infoEmbed()
    .setTitle('Organization Updated')
    .setDescription(`**${org.name}** was updated by <@${interaction.user.id}>.`)
    .addFields({ name: 'Changes', value: changed.join('\n') });
  await postOrgLog(interaction.client, { embeds: [embed] });
  await interaction.reply({ embeds: [embed], ephemeral: true });
}

async function close(interaction) {
  if (!(await requireTier(interaction, 'hicom'))) return;
  const name = interaction.options.getString('name');
  const org = await findOrgByName(name);
  if (!org) return interaction.reply({ content: `No organization named **${name}** found.`, ephemeral: true });
  if (!org.is_active) return interaction.reply({ content: `**${org.name}** is already closed.`, ephemeral: true });

  await pool.query('UPDATE orgs SET is_active = FALSE, closed_at = NOW() WHERE id = $1', [org.id]);

  const embed = dangerEmbed()
    .setTitle('Organization Closed')
    .setDescription(`**${org.name}** has been closed. Its balance of ${money(org.balance)} is frozen. Records are retained for history.`);
  await postOrgLog(interaction.client, { embeds: [embed] });
  await interaction.reply({ embeds: [embed], ephemeral: true });
}

async function resolveViewableOrg(interaction) {
  // Staff may name any org; leaders/members fall back to their own.
  const named = interaction.options.getString('org');
  if (named) {
    if (!isSupervisor(interaction.member)) {
      const own = await findOrgForMember(interaction.member);
      if (!own || own.name.toLowerCase() !== named.toLowerCase()) {
        await interaction.reply({ content: 'You can only view your own organization.', ephemeral: true });
        return null;
      }
      return own;
    }
    const org = await findOrgByName(named);
    if (!org) await interaction.reply({ content: `No organization named **${named}** found.`, ephemeral: true });
    return org;
  }
  const own = await findOrgForMember(interaction.member);
  if (!own && !isSupervisor(interaction.member)) {
    await interaction.reply({ content: 'You are not registered with any organization.', ephemeral: true });
  }
  return own; // null for staff means "show all"
}

async function balance(interaction) {
  if (!(await requireTier(interaction, 'helper'))) return;
  const org = await resolveViewableOrg(interaction);

  if (!org && isSupervisor(interaction.member)) {
    // All-orgs overview for staff
    const { rows } = await pool.query(
      'SELECT name, org_type, balance, weekly_maintenance FROM orgs WHERE is_active = TRUE ORDER BY balance DESC'
    );
    if (rows.length === 0) return interaction.reply({ content: 'No active organizations registered.', ephemeral: true });
    const pages = chunk(rows, 10).map((group) =>
      infoEmbed().setTitle('Organization Balances').setDescription(
        group.map((o) => `**${o.name}** (${o.org_type.replace('_', ' ')}) — ${money(o.balance)} · maint. ${money(o.weekly_maintenance)}/wk`).join('\n')
      )
    );
    return paginate(interaction, pages);
  }
  if (!org) return; // error already replied

  const { rows: [lastTx] } = await pool.query(
    'SELECT * FROM transactions WHERE org_id = $1 ORDER BY created_at DESC LIMIT 1',
    [org.id]
  );
  const tiers = await getPayrollTiers();
  const weeklyPay = payrollForEmployees(Number(org.employee_count) || 0, tiers);
  const embed = infoEmbed()
    .setTitle(org.name)
    .addFields(
      { name: 'Balance', value: money(org.balance), inline: true },
      { name: 'Weekly Maintenance', value: money(org.weekly_maintenance), inline: true },
      { name: 'Status', value: org.is_active ? 'Active' : 'Closed', inline: true },
      { name: 'Employees', value: String(org.employee_count ?? 0), inline: true },
      { name: 'Weekly Payroll', value: weeklyPay > 0 ? money(weeklyPay) : 'Below lowest tier', inline: true },
      { name: '​', value: '​', inline: true },
      {
        name: 'Last Transaction',
        value: lastTx
          ? `${lastTx.direction === 'inflow' ? '+' : '−'}${money(lastTx.amount)} — ${lastTx.description} (<t:${Math.floor(new Date(lastTx.created_at).getTime() / 1000)}:R>)`
          : 'None yet',
      }
    );
  await interaction.reply({ embeds: [embed], ephemeral: true });
}

async function history(interaction) {
  if (!(await requireTier(interaction, 'leadership'))) return;
  const org = await resolveViewableOrg(interaction);
  if (!org) {
    if (isSupervisor(interaction.member) && !interaction.replied) {
      await interaction.reply({ content: 'Specify an organization with the `org` option.', ephemeral: true });
    }
    return;
  }
  const limit = interaction.options.getInteger('limit') ?? 20;
  const { rows } = await pool.query(
    'SELECT * FROM transactions WHERE org_id = $1 ORDER BY created_at DESC LIMIT $2',
    [org.id, limit]
  );
  if (rows.length === 0) return interaction.reply({ content: `**${org.name}** has no transactions yet.`, ephemeral: true });

  const pages = chunk(rows, 8).map((group) =>
    infoEmbed().setTitle(`${org.name} — Transaction History`).setDescription(
      group.map((t) => {
        const sign = t.direction === 'inflow' ? '+' : '−';
        const ts = Math.floor(new Date(t.created_at).getTime() / 1000);
        return `<t:${ts}:d> · **${sign}${money(t.amount)}** (${t.type}) → ${money(t.balance_after)}\n${t.description}`;
      }).join('\n\n')
    )
  );
  await paginate(interaction, pages);
}

async function adjust(interaction) {
  if (!(await requireTier(interaction, 'hicom'))) return;
  const name = interaction.options.getString('org');
  const amount = interaction.options.getNumber('amount');
  const direction = interaction.options.getString('direction');
  const reason = interaction.options.getString('reason');

  const org = await findOrgByName(name);
  if (!org) return interaction.reply({ content: `No organization named **${name}** found.`, ephemeral: true });

  let result;
  try {
    result = await applyTransaction({
      orgId: org.id,
      type: 'manual',
      direction,
      amount,
      description: `Manual adjustment: ${reason}`,
      processedBy: interaction.user.id,
    });
  } catch (err) {
    if (err instanceof InsufficientFundsError) {
      return interaction.reply({
        content: `**${org.name}** only has ${money(err.balance)} — cannot deduct ${money(amount)}. Balances never go negative.`,
        ephemeral: true,
      });
    }
    throw err;
  }

  const embed = (direction === 'inflow' ? successEmbed() : dangerEmbed())
    .setTitle('Manual Adjustment')
    .addFields(
      { name: 'Organization', value: org.name, inline: true },
      { name: 'Amount', value: `${direction === 'inflow' ? '+' : '−'}${money(amount)}`, inline: true },
      { name: 'New Balance', value: money(result.balanceAfter), inline: true },
      { name: 'Reason', value: reason },
      { name: 'Processed By', value: `<@${interaction.user.id}>` }
    );
  await postAuditLog(interaction.client, { embeds: [embed] });
  await interaction.reply({ embeds: [embed], ephemeral: true });
}

async function transfer(interaction) {
  if (!(await requireTier(interaction, 'hicom'))) return;
  const fromName = interaction.options.getString('from');
  const toName = interaction.options.getString('to');
  const amount = interaction.options.getNumber('amount');
  const reason = interaction.options.getString('reason');

  const from = await findOrgByName(fromName);
  const to = await findOrgByName(toName);
  if (!from) return interaction.reply({ content: `No organization named **${fromName}** found.`, ephemeral: true });
  if (!to) return interaction.reply({ content: `No organization named **${toName}** found.`, ephemeral: true });
  if (from.id === to.id) return interaction.reply({ content: 'Source and destination must be different organizations.', ephemeral: true });

  let outflow, inflow;
  try {
    // Both legs in one DB transaction so a transfer can never half-complete.
    ({ outflow, inflow } = await withTransaction(async (client) => {
      const out = await applyTransaction({
        client, orgId: from.id, type: 'transfer', direction: 'outflow', amount,
        description: `Transfer to ${to.name}: ${reason}`, processedBy: interaction.user.id,
      });
      const inn = await applyTransaction({
        client, orgId: to.id, type: 'transfer', direction: 'inflow', amount,
        description: `Transfer from ${from.name}: ${reason}`,
        referenceId: out.transaction.id, processedBy: interaction.user.id,
      });
      return { outflow: out, inflow: inn };
    }));
  } catch (err) {
    if (err instanceof InsufficientFundsError) {
      return interaction.reply({
        content: `**${from.name}** only has ${money(err.balance)} — cannot transfer ${money(amount)}.`,
        ephemeral: true,
      });
    }
    throw err;
  }

  const embed = infoEmbed()
    .setTitle('Transfer Completed')
    .addFields(
      { name: 'From', value: `${from.name} → ${money(outflow.balanceAfter)}`, inline: true },
      { name: 'To', value: `${to.name} → ${money(inflow.balanceAfter)}`, inline: true },
      { name: 'Amount', value: money(amount), inline: true },
      { name: 'Reason', value: reason },
      { name: 'Processed By', value: `<@${interaction.user.id}>` }
    );
  await postAuditLog(interaction.client, { embeds: [embed] });
  await postOrgLog(interaction.client, { embeds: [embed] });
  await interaction.reply({ embeds: [embed], ephemeral: true });
}
