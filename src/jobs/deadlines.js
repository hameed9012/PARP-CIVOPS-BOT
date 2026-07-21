// Contract deadline enforcement. Runs on an interval; any claim whose deadline
// has passed while still unfulfilled (claimed, never submitted) is expired:
// the org is taxed a percentage of the contract's reward, the claim is
// released back to the board, and the org leader is notified. A claim that has
// been submitted at least once is left alone — the org engaged, so review, not
// the clock, decides it.
const cron = require('node-cron');
const { pool } = require('../db/pool');
const { applyTransaction } = require('../lib/ledger');
const { dangerEmbed, money } = require('../lib/theme');
const { postContractLog, dmUser } = require('../lib/channels');
const { getNumberSetting } = require('../lib/settings');
const { recomputeContractStatus, refreshBoards, pad } = require('../lib/contracts');

/** Check for and process any expired claims. Returns the number expired. */
async function checkDeadlines(client) {
  const { rows: expired } = await pool.query(
    `SELECT cc.id, cc.org_id, cc.deadline_at, o.name AS org_name, o.leader_discord_id,
            c.id AS contract_id, c.number, c.contract_type, c.reward,
            cat.name AS category_name
     FROM contract_claims cc
     JOIN orgs o ON o.id = cc.org_id
     JOIN contracts c ON c.id = cc.contract_id
     JOIN contract_categories cat ON cat.id = c.category_id
     WHERE cc.status = 'claimed'
       AND cc.submitted_at IS NULL
       AND cc.deadline_at IS NOT NULL
       AND cc.deadline_at < NOW()`
  );
  if (expired.length === 0) return 0;

  const taxPercent = await getNumberSetting('deadline_tax_percent');

  for (const claim of expired) {
    const tax = Math.round(Number(claim.reward) * (taxPercent / 100) * 100) / 100;
    let taxResult = { transaction: null, balanceAfter: null };
    if (tax > 0) {
      taxResult = await applyTransaction({
        orgId: claim.org_id,
        type: 'deadline_tax',
        direction: 'outflow',
        amount: tax,
        description: `Missed deadline tax — ${claim.category_name} Contract #${pad(claim.number)}`,
        referenceId: claim.contract_id,
        processedBy: 'deadline-cron',
        allowPartial: true,
      });
    }

    // Release the claim (status 'expired' keeps it for audit; the slot frees
    // because active-claim queries exclude 'expired').
    await pool.query(
      `UPDATE contract_claims SET status = 'expired', reviewed_at = NOW() WHERE id = $1`,
      [claim.id]
    );
    await recomputeContractStatus(claim.contract_id);

    const label = `${claim.category_name} Contract #${pad(claim.number)} — ${claim.contract_type}`;
    const taxedAmount = taxResult.transaction ? Number(taxResult.transaction.amount) : 0;
    await postContractLog(client, {
      content: `⏰ **${claim.org_name}** missed the deadline on ${label}. Taxed ${money(taxedAmount)} (${taxPercent}% of reward). The contract is back on the board.`,
    });
    await dmUser(client, claim.leader_discord_id, {
      embeds: [
        dangerEmbed()
          .setTitle('Contract Deadline Missed')
          .setDescription(
            `**${claim.org_name}** did not complete **${label}** in time.\n\n` +
            `A deadline tax of **${money(taxedAmount)}** (${taxPercent}% of the ${money(claim.reward)} reward) has been applied, ` +
            'and the contract has been released back to the board. You may claim it again and start over.'
          ),
      ],
    });
  }

  await refreshBoards(client);
  return expired.length;
}

/** Schedule the deadline check every 15 minutes. */
function schedule(client) {
  cron.schedule('*/15 * * * *', async () => {
    try {
      const n = await checkDeadlines(client);
      if (n > 0) console.log(`Deadline check: expired ${n} claim(s).`);
    } catch (err) {
      console.error('Deadline check failed:', err);
    }
  });
  console.log('Deadline enforcement scheduled: every 15 minutes.');
}

module.exports = { checkDeadlines, schedule };
