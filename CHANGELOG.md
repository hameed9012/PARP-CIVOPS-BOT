# CivOps Economy Bot — Changelog

## v1.1 — payroll and deadlines

two things the server asked for after seeing it live: orgs should earn a weekly check sized to their staff, and contracts shouldn't sit claimed forever. both are in, both tunable, both automatic.

- **weekly payroll by headcount.** every active org now earns a weekly check based on its employee count — 10+ → $10k, 20+ → $25k, 30+ → $35k, 40+ → $45k out of the box. it pays out automatically every week, right before maintenance is charged, so the check helps cover the fee. orgs below the lowest tier earn nothing.
- **the tiers are yours to tune.** `/settings payroll-tier employees:<n> amount:<$>` adds or changes a bracket; setting the amount to 0 removes it. `/settings view` shows the whole table. nothing is hardcoded — add a 50+ tier, retune the numbers, whatever the economy needs.
- **HiCom sets each org's employee count.** `/org create` takes an `employees` count, and the new `/org edit` updates it any time — along with leader, role, or maintenance. `/org balance` now shows an org's headcount and the weekly payroll it earns.
- **contracts have deadlines now.** claim a contract and a timer starts — 12 hours by default, so nobody sits on a contract for days blocking everyone else. the countdown shows on the board browse, in the claim confirmation, and in the leader's DM.
- **miss the deadline, pay the tax.** if the work isn't submitted in time, the bot taxes the org a percentage of the reward (25% by default), releases the contract back to the board, and DMs the leader that they can start over. a contract that's been submitted for review is safe — the clock only runs on work that was never turned in.
- **deadlines are configurable per contract and globally.** `/catalog contract add` takes an optional `deadline-hours` (0 = no deadline), `/catalog contract deadline` changes it on an existing contract, and `/settings deadline-hours` / `/settings deadline-tax` set the global default and the tax rate.
- **`/payroll run` and `/payroll preview`** mirror the maintenance commands — trigger a payout now, or see what the next one pays whom. `/summary` now shows the next weekly payroll total.
- **the weekly job runs payroll then maintenance** on the same schedule; the deadline checker runs every 15 minutes.

## v1.0.1 — first live test, first fix

the bot met the real server, and the real server's database naps when idle. commands now acknowledge Discord instantly instead of racing the 3-second timeout.

- **"the application did not respond" is fixed.** every slash command now defers immediately, then does its database work — Neon's free tier suspends after idle and its wake-up took longer than Discord's 3-second interaction window, so replies were landing on a dead token (the work itself, like org creation, was still going through). the fix is central in the command router, so every current and future command is covered.
- **board buttons got the same treatment.** category browse, page navigation, and the Claim flow all acknowledge up front — claiming does several queries, DMs, and a board refresh, and now none of that races the clock.
- **error messages land properly.** permission denials, pagination, and the global error handler all target the deferred reply instead of leaving the "thinking…" spinner hanging.

## v1.0 — the economy opens for business

the full system, end to end. every civilian org on PARP now banks with CivOps instead of UnbelievaBoat — accounts, contracts, activity pay, the shop, weekly fees, and applications, all in one bot.

### org accounts
- **every organization gets a real account.** balance, type, leader, Discord role, and a weekly maintenance fee — created by HiCom with `/org create`, closed (never deleted) with `/org close`. closures freeze the balance and keep the books.
- **a full ledger behind every dollar.** every payout, purchase, fee, adjustment, and transfer writes a transaction row with the balance after it. `/org history` reads it back, paginated. money never moves without a record.
- **balances never go negative.** enforced in the application layer on top of the database constraint. maintenance that can't be covered deducts what's there and stops at zero.
- **manual controls for HiCom.** `/org adjust` for one-sided corrections, `/org transfer` for org-to-org moves — both legs of a transfer commit atomically, and everything lands in the audit log with who ran it and why.

### the contract board
- **a persistent, interactive job board.** `/contractboard post` puts one embed in a channel with a button per category — Utility, Medical, Security, Infrastructure, Logistics. re-running it refreshes in place instead of duplicating.
- **browse and claim without leaving Discord.** category buttons open a private browse, one contract per page — number, type, description, reward, status — with a Claim button on anything open. claims notify the contract log and DM the org leader.
- **multi-org contracts.** contracts can require two organizations; the board shows 1/2 or 2/2 claimed, each org submits its own evidence, and each receives the full reward.
- **the full lifecycle.** `/contract complete` submits evidence to the review queue; `/contract approve` pays out and closes; `/contract reject` sends the reason by DM and hands the claim back for a re-submit; `/contract unclaim` releases a contract to the board.
- **HiCom runs the catalog.** `/catalog contract add` auto-numbers per category and announces new work; remove only touches open contracts; categories can be added or retired (only when empty).
- **eight seed contracts ship with the deploy** — road work, power restoration, emergency response, and the rest of the starter board, matching the established contract format.

### activity rewards
- **one claim per org, per activity type, per week.** shifts, trainings, events, other — `/activity submit` files the claim, and the week rolls over automatically on the maintenance schedule.
- **supervisors set the payout.** approval takes an amount (discretion based on quality of activity), pays it, logs it, and DMs the leader. rejections carry a reason and allow a corrected re-submit the same week.

### the shop
- **a real catalog.** ad slots, spotlights, custom events — priced, described, browsable by anyone with `/shop list`. HiCom manages it with `/catalog shop`.
- **purchases that settle instantly.** `/shop buy` checks the balance, deducts, logs, and confirms by DM. items needing manual delivery ping HiCom in the fulfillment queue; `/shop fulfill` closes the loop and `/shop pending` shows what's owed.

### weekly maintenance
- **the fee collects itself.** a scheduled job runs every week (day and hour configurable) and charges every active org its maintenance. shortfalls deduct to zero, never below, and get called out in the summary posted to the org log.
- **HiCom can run it by hand.** `/maintenance run` triggers the same cycle immediately; `/maintenance preview` shows exactly what the next run will take from whom — and flags orgs that can't cover it.

### application intake
- **the Google Form wires straight into Discord.** a small webhook server receives each form submission (secret-validated), and posts a clean application card to the applications channel with Accept and Deny buttons.
- **one click decides it.** either button opens a modal for a note. accepting registers the org automatically, announces the welcome, and DMs the applicant their starting balance and maintenance. denying DMs the reason. both land in the audit log.
- **`/application list`** tracks the full history — pending, accepted, rejected.

### everything else
- **`/leaderboard`** — active orgs ranked by balance, public.
- **`/summary`** — HiCom's one-look view: money in circulation, weekly inflows and outflows, and everything awaiting action.
- **`/help`** — command overview with the docs and application form linked.
- **the look** — neutral blue for information, green for money in and approvals, red for money out and rejections, amber for anything pending. every embed signed CivOps — Civilian Operations.
- **permissions are role-gated end to end.** five tiers from HiCom down to Helper, all role IDs in config, nothing hardcoded.
- **`npm run build` passes clean** — every source file checked, every command definition validated.

still owed: the CivOps website — the API hooks are marked throughout the code (`TODO: WEBSITE API HOOK`) so balances, the board, the ledger, and application status can be wired up without restructuring.
