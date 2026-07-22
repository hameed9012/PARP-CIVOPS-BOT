const { SlashCommandBuilder } = require('discord.js');
const { pool } = require('../db/pool');
const { requireTier, isHiCom } = require('../lib/permissions');
const { infoEmbed, successEmbed, money } = require('../lib/theme');
const { postContractLog } = require('../lib/channels');
const { findOrgForMember } = require('../lib/orgs');
const { paginate, chunk } = require('../lib/pagination');
const {
  getCategories, nextContractNumber, refreshBoards, getContract, pad,
} = require('../lib/contracts');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('catalog')
    .setDescription('Manage the contract and shop catalogs (HiCom)')
    .addSubcommandGroup((g) =>
      g.setName('contract').setDescription('Contract catalog')
        .addSubcommand((sc) =>
          sc.setName('add').setDescription('Create a new contract on the board')
            .addStringOption((o) => o.setName('category').setDescription('Contract category').setRequired(true).setAutocomplete(true))
            .addStringOption((o) => o.setName('type').setDescription('Contract type, e.g. Road Work').setRequired(true))
            .addStringOption((o) => o.setName('description').setDescription('What the contract requires').setRequired(true))
            .addNumberOption((o) => o.setName('reward').setDescription('Fixed reward in dollars').setRequired(true).setMinValue(0.01))
            .addIntegerOption((o) => o.setName('max-claims').setDescription('Orgs required (2 = multi-org contract)').setMinValue(1).setMaxValue(2))
            .addIntegerOption((o) => o.setName('deadline-hours').setDescription('Hours to complete (0 = no deadline; omit = use global default)').setMinValue(0).setMaxValue(8760)))
        .addSubcommand((sc) =>
          sc.setName('deadline').setDescription("Set an existing contract's deadline")
            .addStringOption((o) => o.setName('id').setDescription('Contract').setRequired(true).setAutocomplete(true))
            .addIntegerOption((o) => o.setName('hours').setDescription('Hours to complete (0 = no deadline, -1 = use global default)').setRequired(true).setMinValue(-1).setMaxValue(8760)))
        .addSubcommand((sc) =>
          sc.setName('remove').setDescription('Remove an open contract from the board')
            .addStringOption((o) => o.setName('id').setDescription('Contract').setRequired(true).setAutocomplete(true)))
        .addSubcommand((sc) =>
          sc.setName('list').setDescription('List contracts')
            .addStringOption((o) => o.setName('category').setDescription('Filter by category').setAutocomplete(true))
            .addStringOption((o) => o.setName('status').setDescription('Filter by status')
              .addChoices(
                { name: 'Open', value: 'open' },
                { name: 'Claimed', value: 'claimed' },
                { name: 'Submitted', value: 'submitted' },
                { name: 'Approved', value: 'approved' }
              )))
        .addSubcommand((sc) =>
          sc.setName('category-add').setDescription('Add a contract category')
            .addStringOption((o) => o.setName('name').setDescription('Category name').setRequired(true))
            .addStringOption((o) => o.setName('emoji').setDescription('Category emoji (default 📋)')))
        .addSubcommand((sc) =>
          sc.setName('category-remove').setDescription('Remove an empty contract category')
            .addStringOption((o) => o.setName('name').setDescription('Category name').setRequired(true).setAutocomplete(true))))
    .addSubcommandGroup((g) =>
      g.setName('shop').setDescription('Shop catalog')
        .addSubcommand((sc) =>
          sc.setName('add').setDescription('Add a shop item')
            .addStringOption((o) => o.setName('name').setDescription('Item name').setRequired(true))
            .addNumberOption((o) => o.setName('price').setDescription('Price in dollars').setRequired(true).setMinValue(0.01))
            .addStringOption((o) => o.setName('type').setDescription('Item type').setRequired(true)
              .addChoices(
                { name: 'Ad Slot', value: 'ad_slot' },
                { name: 'Spotlight', value: 'spotlight' },
                { name: 'Custom Event', value: 'custom_event' },
                { name: 'Role', value: 'role' },
                { name: 'Robux Giveaway', value: 'robux_giveaway' },
                { name: 'Other', value: 'other' }
              ))
            .addStringOption((o) => o.setName('requires-fulfillment').setDescription('Does HiCom deliver manually? (default yes)')
              .addChoices({ name: 'Yes', value: 'yes' }, { name: 'No', value: 'no' }))
            .addStringOption((o) => o.setName('description').setDescription('What the item is')))
        .addSubcommand((sc) =>
          sc.setName('remove').setDescription('Remove a shop item')
            .addStringOption((o) => o.setName('name').setDescription('Item name').setRequired(true).setAutocomplete(true)))
        .addSubcommand((sc) => sc.setName('list').setDescription('List all shop items including inactive'))),

  async autocomplete(interaction) {
    const focusedOption = interaction.options.getFocused(true);
    const focused = (focusedOption.value || '').toLowerCase();
    if (interaction.options.getSubcommandGroup() === 'shop' && focusedOption.name === 'name') {
      const { rows } = await pool.query('SELECT name FROM shop_items WHERE is_active = TRUE ORDER BY name LIMIT 25');
      return interaction.respond(
        rows.filter((r) => r.name.toLowerCase().includes(focused)).slice(0, 25)
          .map((r) => ({ name: r.name, value: r.name }))
      );
    }
    if (['category', 'name'].includes(focusedOption.name)) {
      const cats = await getCategories();
      return interaction.respond(
        cats.filter((c) => c.name.toLowerCase().includes(focused)).slice(0, 25)
          .map((c) => ({ name: c.name, value: c.name }))
      );
    }
    if (focusedOption.name === 'id') {
      // `remove` only works on open contracts; `deadline` can target any live one.
      const statusFilter = interaction.options.getSubcommand() === 'deadline'
        ? "c.status IN ('open', 'partially_claimed', 'fully_claimed')"
        : "c.status = 'open'";
      const { rows } = await pool.query(
        `SELECT c.id, c.number, c.contract_type, cat.name AS category_name
         FROM contracts c JOIN contract_categories cat ON cat.id = c.category_id
         WHERE ${statusFilter} ORDER BY cat.name, c.number LIMIT 25`
      );
      return interaction.respond(
        rows.map((r) => ({ name: `${r.category_name} #${pad(r.number)} — ${r.contract_type}`, value: r.id }))
          .filter((o) => o.name.toLowerCase().includes(focused)).slice(0, 25)
      );
    }
    await interaction.respond([]);
  },

  async execute(interaction) {
    const group = interaction.options.getSubcommandGroup();
    const sub = interaction.options.getSubcommand();
    if (group === 'contract') {
      if (sub === 'add') return contractAdd(interaction);
      if (sub === 'deadline') return contractDeadline(interaction);
      if (sub === 'remove') return contractRemove(interaction);
      if (sub === 'list') return contractList(interaction);
      if (sub === 'category-add') return categoryAdd(interaction);
      if (sub === 'category-remove') return categoryRemove(interaction);
    }
    if (group === 'shop') {
      if (sub === 'add') return shopAdd(interaction);
      if (sub === 'remove') return shopRemove(interaction);
      if (sub === 'list') return shopList(interaction);
    }
  },
};

async function shopAdd(interaction) {
  if (!(await requireTier(interaction, 'hicom'))) return;
  const name = interaction.options.getString('name').trim();
  const price = interaction.options.getNumber('price');
  const type = interaction.options.getString('type');
  const requiresFulfillment = (interaction.options.getString('requires-fulfillment') || 'yes') === 'yes';
  const description = interaction.options.getString('description') || null;

  const { rows: [existing] } = await pool.query(
    'SELECT id FROM shop_items WHERE LOWER(name) = LOWER($1) AND is_active = TRUE',
    [name]
  );
  if (existing) return interaction.reply({ content: `An active shop item named **${name}** already exists.`, ephemeral: true });

  await pool.query(
    'INSERT INTO shop_items (name, description, price, type, requires_fulfillment) VALUES ($1, $2, $3, $4, $5)',
    [name, description, price, type, requiresFulfillment]
  );
  await interaction.reply({
    content: `Shop item **${name}** added at ${money(price)}${requiresFulfillment ? ' (manual fulfillment by HiCom)' : ' (auto-delivered)'}.`,
    ephemeral: true,
  });
}

async function shopRemove(interaction) {
  if (!(await requireTier(interaction, 'hicom'))) return;
  const name = interaction.options.getString('name');
  const { rows: [item] } = await pool.query(
    'SELECT * FROM shop_items WHERE LOWER(name) = LOWER($1) AND is_active = TRUE',
    [name]
  );
  if (!item) return interaction.reply({ content: `No active shop item named **${name}** found.`, ephemeral: true });
  await pool.query('UPDATE shop_items SET is_active = FALSE WHERE id = $1', [item.id]);
  await interaction.reply({ content: `Shop item **${item.name}** removed from the catalog. Purchase history is retained.`, ephemeral: true });
}

async function shopList(interaction) {
  if (!(await requireTier(interaction, 'hicom'))) return;
  const { rows } = await pool.query('SELECT * FROM shop_items ORDER BY is_active DESC, price');
  if (rows.length === 0) return interaction.reply({ content: 'No shop items exist yet.', ephemeral: true });
  const pages = chunk(rows, 8).map((group) =>
    infoEmbed().setTitle('Shop Catalog (Management View)').setDescription(
      group.map((i) =>
        `${i.is_active ? '🟢' : '⚫'} **${i.name}** — ${money(i.price)} · ${i.type} · ${i.requires_fulfillment ? 'manual fulfillment' : 'auto'}${i.description ? `\n${i.description}` : ''}`
      ).join('\n\n')
    )
  );
  await paginate(interaction, pages);
}

async function contractAdd(interaction) {
  if (!(await requireTier(interaction, 'hicom'))) return;
  const categoryName = interaction.options.getString('category');
  const type = interaction.options.getString('type');
  const description = interaction.options.getString('description');
  const reward = interaction.options.getNumber('reward');
  const maxClaims = interaction.options.getInteger('max-claims') ?? 1;
  // null (omitted) → use global default; 0 → no deadline; >0 → that many hours.
  const deadlineHours = interaction.options.getInteger('deadline-hours');

  const { rows: [category] } = await pool.query(
    'SELECT * FROM contract_categories WHERE LOWER(name) = LOWER($1) AND is_active = TRUE',
    [categoryName]
  );
  if (!category) return interaction.reply({ content: `No category named **${categoryName}**. Add it with \`/catalog contract category-add\`.`, ephemeral: true });

  const number = await nextContractNumber(category.id);
  const { rows: [contract] } = await pool.query(
    `INSERT INTO contracts (category_id, number, contract_type, description, reward, max_claims, deadline_hours, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
    [category.id, number, type, description, reward, maxClaims, deadlineHours, interaction.user.id]
  );
  await refreshBoards(interaction.client);

  const deadlineDesc = deadlineHours === null ? 'global default'
    : deadlineHours === 0 ? 'no deadline'
    : `${deadlineHours} hour${deadlineHours === 1 ? '' : 's'}`;
  const label = `${category.name} Contract #${pad(number)}`;
  await postContractLog(interaction.client, {
    embeds: [
      successEmbed().setTitle('New Contract Available')
        .addFields(
          { name: 'Contract', value: `${label} — ${type}` },
          { name: 'Description', value: description },
          { name: 'Reward', value: money(reward), inline: true },
          { name: 'Deadline', value: deadlineDesc, inline: true },
          ...(maxClaims > 1 ? [{ name: 'Multi-Org', value: `Requires ${maxClaims} organizations`, inline: true }] : [])
        ),
    ],
  });
  await interaction.reply({ content: `**${label} — ${type}** created (${money(reward)}${maxClaims > 1 ? `, ${maxClaims}-org` : ''}, deadline: ${deadlineDesc}). It is live on the board.`, ephemeral: true });
}

async function contractDeadline(interaction) {
  if (!(await requireTier(interaction, 'hicom'))) return;
  const id = interaction.options.getString('id');
  const hours = interaction.options.getInteger('hours'); // -1 = default, 0 = none, >0 = hours
  const contract = await getContract(id);
  if (!contract) return interaction.reply({ content: 'Contract not found.', ephemeral: true });

  // -1 stores NULL (use global default); 0 and above store as-is.
  const stored = hours === -1 ? null : hours;
  await pool.query('UPDATE contracts SET deadline_hours = $1 WHERE id = $2', [stored, id]);

  const desc = stored === null ? 'the global default'
    : stored === 0 ? 'no deadline'
    : `${stored} hour${stored === 1 ? '' : 's'} from claim`;
  await interaction.reply({
    content: `Deadline for **${contract.category_name} Contract #${pad(contract.number)}** set to ${desc}. This applies to future claims; existing claims keep the deadline they were given.`,
    ephemeral: true,
  });
}

async function contractRemove(interaction) {
  if (!(await requireTier(interaction, 'hicom'))) return;
  const id = interaction.options.getString('id');
  const contract = await getContract(id);
  if (!contract) return interaction.reply({ content: 'Contract not found.', ephemeral: true });
  if (contract.status !== 'open') {
    return interaction.reply({
      content: `**${contract.category_name} Contract #${pad(contract.number)}** is ${contract.status.replace('_', ' ')} — only open contracts can be removed. Have the claiming org unclaim it first.`,
      ephemeral: true,
    });
  }
  await pool.query("UPDATE contracts SET status = 'removed' WHERE id = $1", [id]);
  await refreshBoards(interaction.client);
  await interaction.reply({ content: `**${contract.category_name} Contract #${pad(contract.number)} — ${contract.contract_type}** removed from the board.`, ephemeral: true });
}

async function contractList(interaction) {
  if (!(await requireTier(interaction, 'leadership'))) return;
  const categoryName = interaction.options.getString('category');
  const statusFilter = interaction.options.getString('status');

  const params = [];
  let where = "c.status != 'removed'";
  if (categoryName) {
    params.push(categoryName);
    where += ` AND LOWER(cat.name) = LOWER($${params.length})`;
  }

  const { rows } = await pool.query(
    `SELECT c.*, cat.name AS category_name, cat.emoji,
       COALESCE(json_agg(json_build_object('org', o.name, 'status', cc.status))
         FILTER (WHERE cc.id IS NOT NULL AND cc.status IN ('claimed','submitted','approved')), '[]') AS claims
     FROM contracts c
     JOIN contract_categories cat ON cat.id = c.category_id
     LEFT JOIN contract_claims cc ON cc.contract_id = c.id
     LEFT JOIN orgs o ON o.id = cc.org_id
     WHERE ${where}
     GROUP BY c.id, cat.name, cat.emoji
     ORDER BY cat.name, c.number`,
    params
  );

  const hicom = isHiCom(interaction.member);
  const org = hicom ? null : await findOrgForMember(interaction.member);

  let visible = rows;
  if (!hicom) {
    // Leaders see open contracts plus their own claimed/submitted ones.
    visible = rows.filter((c) =>
      ['open', 'partially_claimed'].includes(c.status) ||
      (org && c.claims.some((cl) => cl.org === org.name))
    );
  }
  if (statusFilter) {
    visible = visible.filter((c) => {
      if (statusFilter === 'open') return ['open', 'partially_claimed'].includes(c.status);
      if (statusFilter === 'claimed') return c.claims.some((cl) => cl.status === 'claimed');
      if (statusFilter === 'submitted') return c.claims.some((cl) => cl.status === 'submitted');
      if (statusFilter === 'approved') return c.status === 'approved';
      return true;
    });
  }

  if (visible.length === 0) return interaction.reply({ content: 'No contracts match those filters.', ephemeral: true });

  const pages = chunk(visible, 6).map((group) =>
    infoEmbed().setTitle('Contract Catalog').setDescription(
      group.map((c) => {
        const claims = c.claims.length
          ? ` · ${c.claims.map((cl) => `${cl.org} (${cl.status})`).join(', ')}`
          : '';
        const multi = c.max_claims > 1 ? ` · ${c.claims.length}/${c.max_claims} claimed` : '';
        return `${c.emoji} **${c.category_name} #${pad(c.number)} — ${c.contract_type}** · ${money(c.reward)} · ${c.status.replace('_', ' ')}${multi}${claims}`;
      }).join('\n\n')
    )
  );
  await paginate(interaction, pages);
}

async function categoryAdd(interaction) {
  if (!(await requireTier(interaction, 'hicom'))) return;
  const name = interaction.options.getString('name').trim();
  const emoji = interaction.options.getString('emoji') || '📋';
  const { rows: [existing] } = await pool.query('SELECT * FROM contract_categories WHERE LOWER(name) = LOWER($1)', [name]);
  if (existing) {
    if (existing.is_active) return interaction.reply({ content: `Category **${name}** already exists.`, ephemeral: true });
    await pool.query('UPDATE contract_categories SET is_active = TRUE, emoji = $2 WHERE id = $1', [existing.id, emoji]);
  } else {
    await pool.query('INSERT INTO contract_categories (name, emoji) VALUES ($1, $2)', [name, emoji]);
  }
  await refreshBoards(interaction.client);
  await interaction.reply({ content: `Category **${emoji} ${name}** added to the board.`, ephemeral: true });
}

async function categoryRemove(interaction) {
  if (!(await requireTier(interaction, 'hicom'))) return;
  const name = interaction.options.getString('name');
  const { rows: [category] } = await pool.query('SELECT * FROM contract_categories WHERE LOWER(name) = LOWER($1) AND is_active = TRUE', [name]);
  if (!category) return interaction.reply({ content: `No category named **${name}**.`, ephemeral: true });

  const { rows: [{ n }] } = await pool.query(
    `SELECT COUNT(*) AS n FROM contracts WHERE category_id = $1 AND status IN ('open', 'partially_claimed', 'fully_claimed')`,
    [category.id]
  );
  if (Number(n) > 0) {
    return interaction.reply({ content: `**${category.name}** still has ${n} active contract(s). Remove or resolve them first.`, ephemeral: true });
  }
  await pool.query('UPDATE contract_categories SET is_active = FALSE WHERE id = $1', [category.id]);
  await refreshBoards(interaction.client);
  await interaction.reply({ content: `Category **${category.name}** removed from the board.`, ephemeral: true });
}
