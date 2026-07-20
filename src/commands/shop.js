const { SlashCommandBuilder } = require('discord.js');
const { pool } = require('../db/pool');
const { requireTier } = require('../lib/permissions');
const { infoEmbed, successEmbed, pendingEmbed, money } = require('../lib/theme');
const { postFulfillmentQueue, dmUser } = require('../lib/channels');
const { applyTransaction, InsufficientFundsError } = require('../lib/ledger');
const { findOrgForMember } = require('../lib/orgs');
const { paginate, chunk } = require('../lib/pagination');

// TODO: WEBSITE API HOOK — the shop catalog and purchase history would be
// readable through the future website API.

async function shopItemAutocomplete(interaction) {
  const focused = (interaction.options.getFocused() || '').toLowerCase();
  const { rows } = await pool.query(
    'SELECT name FROM shop_items WHERE is_active = TRUE ORDER BY name LIMIT 25'
  );
  await interaction.respond(
    rows.filter((r) => r.name.toLowerCase().includes(focused)).slice(0, 25)
      .map((r) => ({ name: r.name, value: r.name }))
  );
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('shop')
    .setDescription('The CivOps shop')
    .addSubcommand((sc) => sc.setName('list').setDescription('Browse purchasable items'))
    .addSubcommand((sc) =>
      sc.setName('buy').setDescription('Purchase an item for your org (Org Leadership)')
        .addStringOption((o) => o.setName('item').setDescription('Item to purchase').setRequired(true).setAutocomplete(true))
        .addStringOption((o) => o.setName('note').setDescription('Details for fulfillment, e.g. ad content')))
    .addSubcommand((sc) =>
      sc.setName('fulfill').setDescription('Mark a purchase as fulfilled (HiCom)')
        .addStringOption((o) => o.setName('purchase-id').setDescription('Purchase').setRequired(true).setAutocomplete(true)))
    .addSubcommand((sc) => sc.setName('pending').setDescription('Unfulfilled purchases (HiCom)')),

  async autocomplete(interaction) {
    const focusedOption = interaction.options.getFocused(true);
    if (focusedOption.name === 'item') return shopItemAutocomplete(interaction);
    if (focusedOption.name === 'purchase-id') {
      const focused = (focusedOption.value || '').toLowerCase();
      const { rows } = await pool.query(
        `SELECT p.id, o.name AS org_name, si.name AS item_name
         FROM purchases p
         JOIN orgs o ON o.id = p.org_id
         JOIN shop_items si ON si.id = p.shop_item_id
         WHERE p.fulfillment_status = 'pending' ORDER BY p.created_at LIMIT 25`
      );
      return interaction.respond(
        rows.map((r) => ({ name: `${r.org_name} — ${r.item_name}`, value: r.id }))
          .filter((o) => o.name.toLowerCase().includes(focused)).slice(0, 25)
      );
    }
    await interaction.respond([]);
  },

  async execute(interaction) {
    const sub = interaction.options.getSubcommand();
    if (sub === 'list') return list(interaction);
    if (sub === 'buy') return buy(interaction);
    if (sub === 'fulfill') return fulfill(interaction);
    if (sub === 'pending') return pending(interaction);
  },
};

async function list(interaction) {
  const { rows } = await pool.query(
    'SELECT * FROM shop_items WHERE is_active = TRUE ORDER BY price'
  );
  if (rows.length === 0) return interaction.reply({ content: 'The shop is currently empty.', ephemeral: true });
  const pages = chunk(rows, 8).map((group) =>
    infoEmbed().setTitle('CivOps Shop').setDescription(
      group.map((i) => `**${i.name}** — ${money(i.price)}\n${i.description || 'No description.'}`).join('\n\n')
    )
  );
  await paginate(interaction, pages);
}

async function buy(interaction) {
  if (!(await requireTier(interaction, 'leadership'))) return;
  const itemName = interaction.options.getString('item');
  const note = interaction.options.getString('note');

  const org = await findOrgForMember(interaction.member);
  if (!org) return interaction.reply({ content: 'You are not registered with any organization.', ephemeral: true });

  const { rows: [item] } = await pool.query(
    'SELECT * FROM shop_items WHERE LOWER(name) = LOWER($1) AND is_active = TRUE',
    [itemName]
  );
  if (!item) return interaction.reply({ content: `No shop item named **${itemName}** found.`, ephemeral: true });

  let result;
  try {
    result = await applyTransaction({
      orgId: org.id,
      type: 'purchase',
      direction: 'outflow',
      amount: Number(item.price),
      description: `Shop purchase: ${item.name}`,
      referenceId: item.id,
      processedBy: interaction.user.id,
    });
  } catch (err) {
    if (err instanceof InsufficientFundsError) {
      return interaction.reply({
        content: `**${org.name}** has ${money(err.balance)} — **${item.name}** costs ${money(item.price)}.`,
        ephemeral: true,
      });
    }
    throw err;
  }

  const { rows: [purchase] } = await pool.query(
    `INSERT INTO purchases (org_id, shop_item_id, purchased_by, transaction_id)
     VALUES ($1, $2, $3, $4) RETURNING *`,
    [org.id, item.id, interaction.user.id, result.transaction.id]
  );

  if (item.requires_fulfillment) {
    const hicomPing = [
      process.env.ROLE_CIVILIAN_DIRECTOR, process.env.ROLE_CIVILIAN_DEPUTY_DIRECTOR,
      process.env.ROLE_CIVILIAN_ASSISTANT_DIRECTOR, process.env.ROLE_HICOM_ADVISOR,
    ].filter(Boolean).map((id) => `<@&${id}>`).join(' ');
    await postFulfillmentQueue(interaction.client, {
      content: hicomPing || undefined,
      embeds: [
        pendingEmbed()
          .setTitle('Purchase Awaiting Fulfillment')
          .addFields(
            { name: 'Organization', value: org.name, inline: true },
            { name: 'Item', value: item.name, inline: true },
            { name: 'Price', value: money(item.price), inline: true },
            { name: 'Purchased By', value: `<@${interaction.user.id}>` },
            ...(note ? [{ name: 'Note', value: note.slice(0, 1024) }] : []),
            { name: 'When delivered', value: '`/shop fulfill purchase-id:`' }
          ),
      ],
    });
  } else {
    // No manual delivery needed — mark fulfilled immediately.
    await pool.query(
      `UPDATE purchases SET fulfillment_status = 'fulfilled', fulfilled_by = $1, fulfilled_at = NOW() WHERE id = $2`,
      ['auto', purchase.id]
    );
  }

  await dmUser(interaction.client, org.leader_discord_id, {
    embeds: [
      successEmbed()
        .setTitle('Purchase Confirmed')
        .setDescription(`**${org.name}** purchased **${item.name}** for ${money(item.price)}.`)
        .addFields(
          { name: 'New Balance', value: money(result.balanceAfter), inline: true },
          { name: 'Delivery', value: item.requires_fulfillment ? 'HiCom has been notified and will deliver shortly.' : 'Delivered automatically.', inline: true }
        ),
    ],
  });
  await interaction.reply({
    content: `**${item.name}** purchased for ${money(item.price)}. New balance: ${money(result.balanceAfter)}.` +
      (item.requires_fulfillment ? ' HiCom has been notified for delivery.' : ''),
    ephemeral: true,
  });
}

async function fulfill(interaction) {
  if (!(await requireTier(interaction, 'hicom'))) return;
  const id = interaction.options.getString('purchase-id');
  const { rows: [purchase] } = await pool.query(
    `SELECT p.*, o.name AS org_name, o.leader_discord_id, si.name AS item_name
     FROM purchases p
     JOIN orgs o ON o.id = p.org_id
     JOIN shop_items si ON si.id = p.shop_item_id
     WHERE p.id = $1`,
    [id]
  );
  if (!purchase) return interaction.reply({ content: 'Purchase not found.', ephemeral: true });
  if (purchase.fulfillment_status === 'fulfilled') {
    return interaction.reply({ content: 'That purchase is already fulfilled.', ephemeral: true });
  }

  await pool.query(
    `UPDATE purchases SET fulfillment_status = 'fulfilled', fulfilled_by = $1, fulfilled_at = NOW() WHERE id = $2`,
    [interaction.user.id, id]
  );
  await dmUser(interaction.client, purchase.leader_discord_id, {
    embeds: [
      successEmbed()
        .setTitle('Purchase Delivered')
        .setDescription(`**${purchase.item_name}** for **${purchase.org_name}** has been fulfilled by CivOps staff.`),
    ],
  });
  await interaction.reply({ content: `**${purchase.item_name}** for **${purchase.org_name}** marked as fulfilled.`, ephemeral: true });
}

async function pending(interaction) {
  if (!(await requireTier(interaction, 'hicom'))) return;
  const { rows } = await pool.query(
    `SELECT p.*, o.name AS org_name, si.name AS item_name, si.price
     FROM purchases p
     JOIN orgs o ON o.id = p.org_id
     JOIN shop_items si ON si.id = p.shop_item_id
     WHERE p.fulfillment_status = 'pending' ORDER BY p.created_at`
  );
  if (rows.length === 0) return interaction.reply({ content: 'No purchases are awaiting fulfillment.', ephemeral: true });
  const pages = chunk(rows, 8).map((group) =>
    pendingEmbed().setTitle('Purchases Awaiting Fulfillment').setDescription(
      group.map((p) => {
        const ts = Math.floor(new Date(p.created_at).getTime() / 1000);
        return `**${p.org_name}** — ${p.item_name} (${money(p.price)}) · purchased <t:${ts}:R> by <@${p.purchased_by}>`;
      }).join('\n\n')
    )
  );
  await paginate(interaction, pages);
}
