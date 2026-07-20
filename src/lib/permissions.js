// Permission tier middleware. Role IDs come from .env — never hardcoded.
// Tiers are cumulative: HiCom passes every check, Supervisor passes
// supervisor-and-below, and so on.

const TIER_ROLES = {
  hicom: [
    'ROLE_CIVILIAN_DIRECTOR',
    'ROLE_CIVILIAN_DEPUTY_DIRECTOR',
    'ROLE_CIVILIAN_ASSISTANT_DIRECTOR',
    'ROLE_HICOM_ADVISOR',
  ],
  supervisor: ['ROLE_CIVILIAN_MANAGER', 'ROLE_CIVILIAN_SUPERVISOR'],
  leadership: ['ROLE_BUSINESS_OWNER', 'ROLE_MAFIA_BOSS', 'ROLE_ORGANIZATION_HR'],
  member: ['ROLE_BUSINESS_EMPLOYEE', 'ROLE_MAFIA_MEMBER'],
  helper: ['ROLE_SERVER_HELPER'],
};

function roleIds(tier) {
  return TIER_ROLES[tier].map((k) => process.env[k]).filter(Boolean);
}

function memberHasTier(member, tier) {
  if (!member || !member.roles) return false;
  return roleIds(tier).some((id) => member.roles.cache.has(id));
}

const isHiCom = (m) => memberHasTier(m, 'hicom');
const isSupervisor = (m) => isHiCom(m) || memberHasTier(m, 'supervisor');
const isLeadership = (m) => isSupervisor(m) || memberHasTier(m, 'leadership');
const isMember = (m) => isLeadership(m) || memberHasTier(m, 'member');
const isHelper = (m) => isMember(m) || memberHasTier(m, 'helper');

/**
 * Gate an interaction to a minimum tier. Replies ephemerally and returns false
 * if the user doesn't qualify; returns true otherwise.
 */
async function requireTier(interaction, tier) {
  const checks = {
    hicom: isHiCom,
    supervisor: isSupervisor,
    leadership: isLeadership,
    member: isMember,
    helper: isHelper,
  };
  if (checks[tier](interaction.member)) return true;
  const labels = {
    hicom: 'HiCom',
    supervisor: 'Supervisor or above',
    leadership: 'Org Leadership or above',
    member: 'an org member or above',
    helper: 'a Server Helper or above',
  };
  const payload = {
    content: `This command requires ${labels[tier]} permissions.`,
    ephemeral: true,
  };
  if (interaction.deferred && !interaction.replied) await interaction.editReply(payload);
  else if (interaction.replied) await interaction.followUp(payload);
  else await interaction.reply(payload);
  return false;
}

module.exports = { requireTier, isHiCom, isSupervisor, isLeadership, isMember, isHelper };
