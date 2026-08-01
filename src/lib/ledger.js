// Every dollar that moves goes through applyTransaction so the balance change
// and its ledger row stay atomic, and balances can never go negative.
//
// TODO: WEBSITE API HOOK — a future website API would call this same module
// (or read the transactions table) rather than reimplementing ledger logic.
const { withTransaction } = require('../db/pool');

class InsufficientFundsError extends Error {
  constructor(balance, amount) {
    super(`Insufficient funds: balance ${balance}, required ${amount}`);
    this.name = 'InsufficientFundsError';
    this.balance = balance;
    this.amount = amount;
  }
}

// Apply one inflow/outflow to an org. Pass opts.client to run inside a caller's
// transaction (e.g. a transfer's two legs); allowPartial deducts what's there
// and floors at 0 for maintenance. Returns { transaction, balanceAfter }.
async function applyTransaction(opts) {
  const run = async (client) => {
    const { rows: [org] } = await client.query(
      'SELECT id, name, balance, is_active FROM orgs WHERE id = $1 FOR UPDATE',
      [opts.orgId]
    );
    if (!org) throw new Error('Org not found');
    if (!org.is_active) throw new Error(`${org.name} is closed — its balance is frozen.`);

    const balance = Number(org.balance);
    let amount = Number(opts.amount);
    if (!(amount > 0)) throw new Error('Amount must be positive');

    let balanceAfter;
    if (opts.direction === 'inflow') {
      balanceAfter = balance + amount;
    } else {
      if (amount > balance) {
        if (opts.allowPartial) {
          amount = balance; // deduct what's available, leave balance at 0
          if (amount <= 0) return { transaction: null, balanceAfter: balance, partial: true };
        } else {
          throw new InsufficientFundsError(balance, amount);
        }
      }
      balanceAfter = balance - amount;
    }

    await client.query('UPDATE orgs SET balance = $1 WHERE id = $2', [balanceAfter, opts.orgId]);
    const { rows: [tx] } = await client.query(
      `INSERT INTO transactions (org_id, type, direction, amount, balance_after, description, reference_id, processed_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
      [opts.orgId, opts.type, opts.direction, amount, balanceAfter, opts.description, opts.referenceId || null, opts.processedBy || null]
    );
    return { transaction: tx, balanceAfter, partial: amount !== Number(opts.amount) };
  };

  return opts.client ? run(opts.client) : withTransaction(run);
}

module.exports = { applyTransaction, InsufficientFundsError };
