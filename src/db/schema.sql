-- CivOps Economy Bot — full schema
-- Run via `npm run migrate`. Idempotent: safe to re-run.

-- Organizations registered in the economy
CREATE TABLE IF NOT EXISTS orgs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL UNIQUE,
  org_type TEXT NOT NULL, -- 'business' | 'mafia' | 'law_enforcement' | 'other'
  discord_role_id TEXT,
  leader_discord_id TEXT,
  balance DECIMAL(14,2) DEFAULT 0 CHECK (balance >= 0),
  weekly_maintenance DECIMAL(10,2) DEFAULT 500,
  is_active BOOLEAN DEFAULT TRUE,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  closed_at TIMESTAMPTZ
);

-- Full transaction ledger for every org
-- TODO: WEBSITE API HOOK — the future website reads this table for the public ledger view.
CREATE TABLE IF NOT EXISTS transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID REFERENCES orgs(id) ON DELETE CASCADE,
  type TEXT NOT NULL, -- 'contract' | 'activity' | 'purchase' | 'maintenance' | 'manual' | 'transfer'
  direction TEXT NOT NULL, -- 'inflow' | 'outflow'
  amount DECIMAL(12,2) NOT NULL CHECK (amount > 0),
  balance_after DECIMAL(14,2) NOT NULL,
  description TEXT NOT NULL,
  reference_id UUID,
  processed_by TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_transactions_org ON transactions(org_id, created_at DESC);

-- Contract categories
CREATE TABLE IF NOT EXISTS contract_categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL UNIQUE,
  emoji TEXT DEFAULT '📋',
  is_active BOOLEAN DEFAULT TRUE
);

-- Individual contracts on the board
-- TODO: WEBSITE API HOOK — the future website reads open contracts for a public board page.
CREATE TABLE IF NOT EXISTS contracts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  category_id UUID REFERENCES contract_categories(id),
  number INTEGER NOT NULL,
  contract_type TEXT NOT NULL,
  description TEXT NOT NULL,
  reward DECIMAL(10,2) NOT NULL,
  max_claims INTEGER DEFAULT 1, -- 1 = standard, 2 = multi-org contract
  status TEXT DEFAULT 'open', -- 'open'|'partially_claimed'|'fully_claimed'|'approved'|'removed'
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(category_id, number)
);

-- Each org's claim on a contract (supports multi-org contracts)
CREATE TABLE IF NOT EXISTS contract_claims (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  contract_id UUID REFERENCES contracts(id) ON DELETE CASCADE,
  org_id UUID REFERENCES orgs(id) ON DELETE CASCADE,
  claimed_by TEXT NOT NULL,
  claimed_at TIMESTAMPTZ DEFAULT NOW(),
  status TEXT DEFAULT 'claimed', -- 'claimed'|'submitted'|'approved'|'rejected'
  evidence TEXT,
  submitted_at TIMESTAMPTZ,
  reviewed_by TEXT,
  reviewed_at TIMESTAMPTZ,
  rejection_reason TEXT,
  transaction_id UUID REFERENCES transactions(id),
  UNIQUE(contract_id, org_id)
);

-- Where the persistent contract board embed lives
CREATE TABLE IF NOT EXISTS board_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  channel_id TEXT NOT NULL UNIQUE,
  message_id TEXT NOT NULL,
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Activity reward submissions
-- TODO: WEBSITE API HOOK — the future website reads this table for org activity history.
CREATE TABLE IF NOT EXISTS activity_submissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID REFERENCES orgs(id) ON DELETE CASCADE,
  submitted_by TEXT NOT NULL,
  activity_type TEXT NOT NULL, -- 'shift' | 'training' | 'event' | 'other'
  description TEXT NOT NULL,
  week_of DATE NOT NULL,
  status TEXT DEFAULT 'pending', -- 'pending' | 'approved' | 'rejected'
  reviewed_by TEXT,
  review_note TEXT,
  payout_amount DECIMAL(10,2),
  payout_transaction_id UUID REFERENCES transactions(id),
  submitted_at TIMESTAMPTZ DEFAULT NOW(),
  reviewed_at TIMESTAMPTZ,
  UNIQUE(org_id, activity_type, week_of)
);

-- Purchasable items/perks catalog
CREATE TABLE IF NOT EXISTS shop_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  description TEXT,
  price DECIMAL(10,2) NOT NULL,
  type TEXT NOT NULL, -- 'ad_slot' | 'spotlight' | 'custom_event' | 'role' | 'robux_giveaway' | 'other'
  requires_fulfillment BOOLEAN DEFAULT TRUE,
  is_active BOOLEAN DEFAULT TRUE,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Purchase history
CREATE TABLE IF NOT EXISTS purchases (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID REFERENCES orgs(id) ON DELETE CASCADE,
  shop_item_id UUID REFERENCES shop_items(id),
  purchased_by TEXT NOT NULL,
  transaction_id UUID REFERENCES transactions(id),
  fulfillment_status TEXT DEFAULT 'pending', -- 'pending' | 'fulfilled'
  fulfilled_by TEXT,
  fulfilled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Weekly maintenance log
CREATE TABLE IF NOT EXISTS maintenance_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_at TIMESTAMPTZ DEFAULT NOW(),
  orgs_processed INTEGER,
  total_deducted DECIMAL(14,2),
  notes TEXT
);

-- Organization applications received from the Google Form webhook
-- TODO: WEBSITE API HOOK — the future website reads application status here.
CREATE TABLE IF NOT EXISTS applications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_name TEXT NOT NULL,
  org_type TEXT NOT NULL,
  leader_discord TEXT NOT NULL,
  member_count TEXT,
  description TEXT,
  reason TEXT,
  raw_answers JSONB,
  status TEXT DEFAULT 'pending', -- 'pending' | 'accepted' | 'rejected'
  reviewed_by TEXT,
  review_note TEXT,
  message_id TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  reviewed_at TIMESTAMPTZ
);

-- === v1.1 additions: weekly payroll + contract deadlines ===

-- Headcount drives the weekly payroll tier. HiCom keeps it current.
ALTER TABLE orgs ADD COLUMN IF NOT EXISTS employee_count INTEGER DEFAULT 0;

-- Per-contract deadline override. NULL = use the global default setting,
-- 0 = no deadline, > 0 = that many hours from claim.
ALTER TABLE contracts ADD COLUMN IF NOT EXISTS deadline_hours INTEGER;

-- When a claim's work is due. NULL = no deadline on this claim.
ALTER TABLE contract_claims ADD COLUMN IF NOT EXISTS deadline_at TIMESTAMPTZ;
-- contract_claims.status may now also be 'expired' (deadline missed, slot released).

-- Tunable key/value settings (deadline default, deadline tax %, etc.)
CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TIMESTAMPTZ DEFAULT NOW()
);
INSERT INTO app_settings (key, value) VALUES
  ('default_deadline_hours', '12'),
  ('deadline_tax_percent', '25')
ON CONFLICT (key) DO NOTHING;

-- Weekly payroll tiers: an org earns the highest tier whose threshold its
-- employee_count meets or exceeds. Editable via /settings payroll-tier.
CREATE TABLE IF NOT EXISTS payroll_tiers (
  min_employees INTEGER PRIMARY KEY,
  weekly_amount DECIMAL(12,2) NOT NULL
);
INSERT INTO payroll_tiers (min_employees, weekly_amount) VALUES
  (10, 10000),
  (20, 25000),
  (30, 35000),
  (40, 45000)
ON CONFLICT (min_employees) DO NOTHING;

-- Weekly payroll log, mirroring maintenance_runs for auditing.
CREATE TABLE IF NOT EXISTS payroll_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_at TIMESTAMPTZ DEFAULT NOW(),
  orgs_paid INTEGER,
  total_paid DECIMAL(14,2),
  notes TEXT
);
