// Embed theming — consistent across the whole bot.
// Neutral blue for info, green for inflows/approvals, red for outflows/rejections,
// amber for pending states.
const { EmbedBuilder } = require('discord.js');

const COLORS = {
  info: 0x3b6ea5,
  success: 0x3f9e58,
  danger: 0xc4453d,
  pending: 0xd9a03f,
};

function baseEmbed(color) {
  return new EmbedBuilder()
    .setColor(color)
    .setFooter({ text: 'CivOps — Civilian Operations' })
    .setTimestamp();
}

const infoEmbed = () => baseEmbed(COLORS.info);
const successEmbed = () => baseEmbed(COLORS.success);
const dangerEmbed = () => baseEmbed(COLORS.danger);
const pendingEmbed = () => baseEmbed(COLORS.pending);

/** Format a decimal/number as $X,XXX.XX (drops cents when whole). */
function money(value) {
  const n = Number(value);
  const opts = Number.isInteger(n)
    ? { minimumFractionDigits: 0, maximumFractionDigits: 0 }
    : { minimumFractionDigits: 2, maximumFractionDigits: 2 };
  return '$' + n.toLocaleString('en-US', opts);
}

/** Status → colored dot badge, used everywhere a status is listed. */
const STATUS_BADGES = {
  pending: '🟡',
  approved: '🟢',
  accepted: '🟢',
  rejected: '🔴',
  open: '🟢',
  claimed: '🟠',
  submitted: '🟡',
  partially_claimed: '🟠',
  fully_claimed: '🟠',
  removed: '⚫',
  active: '🟢',
  closed: '⚫',
  fulfilled: '🟢',
};
const badge = (status) => STATUS_BADGES[status] || '⚪';

/** Thin divider line for embed descriptions. */
const DIVIDER = '─'.repeat(28);

module.exports = { COLORS, infoEmbed, successEmbed, dangerEmbed, pendingEmbed, money, badge, DIVIDER };
