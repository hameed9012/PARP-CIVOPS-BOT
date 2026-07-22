// Shared contract-board logic: fetching, status math, the persistent board
// embed, and the ephemeral category browse pages.
//
// TODO: WEBSITE API HOOK — the future website's public contract board would
// read via these same queries (open contracts per category, claim status).
const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const { pool } = require('../db/pool');
const { infoEmbed, money } = require('./theme');
const { resolveDeadlineHours } = require('./settings');

/** Claims that currently occupy a slot on a contract. */
const ACTIVE_CLAIM_STATUSES = ['claimed', 'submitted', 'approved'];

async function getCategories() {
  const { rows } = await pool.query(
    'SELECT * FROM contract_categories WHERE is_active = TRUE ORDER BY name'
  );
  return rows;
}

async function getContract(id) {
  const { rows } = await pool.query(
    `SELECT c.*, cat.name AS category_name, cat.emoji AS category_emoji
     FROM contracts c JOIN contract_categories cat ON cat.id = c.category_id
     WHERE c.id = $1`,
    [id]
  );
  return rows[0] || null;
}

async function getActiveClaims(contractId) {
  const { rows } = await pool.query(
    `SELECT cc.*, o.name AS org_name FROM contract_claims cc
     JOIN orgs o ON o.id = cc.org_id
     WHERE cc.contract_id = $1 AND cc.status = ANY($2) ORDER BY cc.claimed_at`,
    [contractId, ACTIVE_CLAIM_STATUSES]
  );
  return rows;
}

/** Recompute a contract's status from its claims. */
async function recomputeContractStatus(contractId) {
  const contract = await getContract(contractId);
  if (!contract || contract.status === 'removed') return contract;
  const claims = await getActiveClaims(contractId);
  const approved = claims.filter((c) => c.status === 'approved');
  let status;
  if (claims.length === 0) status = 'open';
  else if (approved.length >= contract.max_claims) status = 'approved';
  else if (claims.length >= contract.max_claims) status = 'fully_claimed';
  else status = 'partially_claimed';
  if (status !== contract.status) {
    await pool.query('UPDATE contracts SET status = $1 WHERE id = $2', [status, contractId]);
    contract.status = status;
  }
  return contract;
}

/** Contracts visible on the board for a category (not approved/removed). */
async function getBoardContracts(categoryId) {
  const { rows } = await pool.query(
    `SELECT * FROM contracts
     WHERE category_id = $1 AND status IN ('open', 'partially_claimed', 'fully_claimed')
     ORDER BY number`,
    [categoryId]
  );
  return rows;
}

/** Next sequential contract number within a category. */
async function nextContractNumber(categoryId) {
  const { rows: [{ next }] } = await pool.query(
    'SELECT COALESCE(MAX(number), 0) + 1 AS next FROM contracts WHERE category_id = $1',
    [categoryId]
  );
  return Number(next);
}

const pad = (n) => String(n).padStart(2, '0');

/** Build the persistent board embed + one button per category. */
async function buildBoardMessage() {
  const categories = await getCategories();
  const counts = {};
  for (const cat of categories) {
    const { rows: [{ n }] } = await pool.query(
      `SELECT COUNT(*) AS n FROM contracts
       WHERE category_id = $1 AND status IN ('open', 'partially_claimed')`,
      [cat.id]
    );
    counts[cat.id] = Number(n);
  }

  const totalOpen = Object.values(counts).reduce((a, b) => a + b, 0);
  const embed = infoEmbed()
    .setTitle('📋 CivOps Contract Board')
    .setDescription(
      'Contracts posted by CivOps High Command.\n\n' +
      '**How it works**\n' +
      '`1.` Select a category below to browse available work\n' +
      '`2.` Press **Claim** on a contract your organization will take\n' +
      '`3.` Complete the work, then submit proof with `/contract complete`\n' +
      '`4.` A Supervisor reviews it and the reward is paid to your org\n​'
    )
    .addFields(
      categories.map((cat) => ({
        name: `${cat.emoji} ${cat.name}`,
        value: counts[cat.id] === 1 ? '`1` contract open' : `\`${counts[cat.id]}\` contracts open`,
        inline: true,
      }))
    )
    .setFooter({ text: `CivOps — Civilian Operations • ${totalOpen} contract${totalOpen === 1 ? '' : 's'} open across the board` });

  const rows = [];
  for (let i = 0; i < categories.length; i += 5) {
    rows.push(
      new ActionRowBuilder().addComponents(
        categories.slice(i, i + 5).map((cat) =>
          new ButtonBuilder()
            .setCustomId(`cboard_cat:${cat.id}`)
            .setLabel(`${cat.name} Contracts`)
            .setEmoji(cat.emoji)
            .setStyle(ButtonStyle.Secondary)
        )
      )
    );
  }
  return { embeds: [embed], components: rows };
}

/**
 * Refresh every posted board message (after claims, approvals, catalog edits).
 * Fail-soft per message — a deleted board message just gets dropped.
 */
async function refreshBoards(client) {
  const { rows: boards } = await pool.query('SELECT * FROM board_messages');
  if (boards.length === 0) return;
  const payload = await buildBoardMessage();
  for (const board of boards) {
    try {
      const channel = await client.channels.fetch(board.channel_id);
      const message = await channel.messages.fetch(board.message_id);
      await message.edit(payload);
      await pool.query('UPDATE board_messages SET updated_at = NOW() WHERE id = $1', [board.id]);
    } catch (err) {
      console.error(`Board refresh failed for channel ${board.channel_id}:`, err.message);
      if (err.code === 10008) {
        // message deleted — forget it
        await pool.query('DELETE FROM board_messages WHERE id = $1', [board.id]);
      }
    }
  }
}

/**
 * Build one page of the ephemeral category browse: a single contract with
 * navigation and (when claimable) a Claim button. `index` is 0-based.
 */
async function buildBrowsePage(categoryId, index) {
  const { rows: [category] } = await pool.query('SELECT * FROM contract_categories WHERE id = $1', [categoryId]);
  const contracts = await getBoardContracts(categoryId);
  if (!category || contracts.length === 0) {
    return {
      embeds: [infoEmbed().setTitle(category ? `${category.emoji} ${category.name} Contracts` : 'Contracts')
        .setDescription('No contracts are currently available in this category. Check back later.')],
      components: [],
    };
  }

  index = Math.max(0, Math.min(contracts.length - 1, index));
  const contract = contracts[index];
  const claims = await getActiveClaims(contract.id);
  const slotsLeft = contract.max_claims - claims.length;

  const statusLine =
    contract.max_claims > 1
      ? `${claims.length}/${contract.max_claims} claimed${slotsLeft > 0 ? ' — open for claims' : ''}`
      : claims.length > 0
        ? `Claimed by **${claims[0].org_name}** <t:${Math.floor(new Date(claims[0].claimed_at).getTime() / 1000)}:R>${claims[0].status === 'submitted' ? ' — completion under review' : ''}`
        : 'Open';

  // Deadline: show the active claim's actual due time for single-org claimed
  // contracts, otherwise the deadline that would apply on claim.
  const defaultHours = await resolveDeadlineHours(contract.deadline_hours);
  let deadlineValue;
  if (contract.max_claims === 1 && claims.length > 0 && claims[0].deadline_at) {
    deadlineValue = `Due <t:${Math.floor(new Date(claims[0].deadline_at).getTime() / 1000)}:R>`;
  } else if (defaultHours > 0) {
    deadlineValue = `${defaultHours} hour${defaultHours === 1 ? '' : 's'} after claiming`;
  } else {
    deadlineValue = 'No deadline';
  }

  const embed = infoEmbed()
    .setTitle(`${category.emoji} ${category.name} Contract #${pad(contract.number)}`)
    .addFields(
      { name: 'Contract Type', value: contract.contract_type },
      { name: 'Description', value: contract.description },
      { name: 'Contract Reward', value: money(contract.reward), inline: true },
      { name: 'Status', value: statusLine, inline: true },
      { name: 'Deadline', value: deadlineValue, inline: true }
    );
  if (contract.max_claims > 1) {
    embed.addFields({
      name: 'Multi-Org Contract',
      value: claims.length > 0
        ? `Requires ${contract.max_claims} organizations. Claimed so far: ${claims.map((c) => `**${c.org_name}**`).join(', ')}. Each org submits its own evidence and receives the full reward.`
        : `Requires ${contract.max_claims} organizations working together. Each org submits its own evidence and receives the full reward.`,
    });
  }
  embed.setFooter({ text: `CivOps — Civilian Operations • Contract ${index + 1}/${contracts.length}` });

  const nav = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`cbrowse:${categoryId}:${index - 1}`).setLabel('◀').setStyle(ButtonStyle.Secondary).setDisabled(index === 0),
    new ButtonBuilder().setCustomId(`cbrowse:${categoryId}:${index + 1}`).setLabel('▶').setStyle(ButtonStyle.Secondary).setDisabled(index === contracts.length - 1)
  );
  if (slotsLeft > 0) {
    nav.addComponents(
      new ButtonBuilder().setCustomId(`cclaim:${contract.id}:${categoryId}:${index}`).setLabel('Claim').setStyle(ButtonStyle.Success)
    );
  }
  return { embeds: [embed], components: [nav] };
}

/** "Utility Contract #04" style label. */
function contractLabel(contract) {
  return `${contract.category_name} Contract #${pad(contract.number)} — ${contract.contract_type}`;
}

module.exports = {
  ACTIVE_CLAIM_STATUSES,
  getCategories,
  getContract,
  getActiveClaims,
  recomputeContractStatus,
  getBoardContracts,
  nextContractNumber,
  buildBoardMessage,
  refreshBoards,
  buildBrowsePage,
  contractLabel,
  pad,
};
