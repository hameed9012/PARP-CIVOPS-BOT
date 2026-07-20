const { SlashCommandBuilder, ChannelType } = require('discord.js');
const { pool } = require('../db/pool');
const { requireTier } = require('../lib/permissions');
const { buildBoardMessage } = require('../lib/contracts');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('contractboard')
    .setDescription('Contract board management (HiCom)')
    .addSubcommand((sc) =>
      sc.setName('post').setDescription('Post or refresh the contract board in a channel')
        .addChannelOption((o) =>
          o.setName('channel').setDescription('Channel for the board').setRequired(true)
            .addChannelTypes(ChannelType.GuildText))),

  async execute(interaction) {
    if (!(await requireTier(interaction, 'hicom'))) return;
    const channel = interaction.options.getChannel('channel');
    await interaction.deferReply({ ephemeral: true });

    const payload = await buildBoardMessage();
    const { rows: [existing] } = await pool.query(
      'SELECT * FROM board_messages WHERE channel_id = $1',
      [channel.id]
    );

    // Update in place if the board already lives in this channel; otherwise post fresh.
    if (existing) {
      try {
        const message = await channel.messages.fetch(existing.message_id);
        await message.edit(payload);
        await pool.query('UPDATE board_messages SET updated_at = NOW() WHERE id = $1', [existing.id]);
        return interaction.editReply(`Contract board refreshed in ${channel}.`);
      } catch (_) {
        // original message was deleted — fall through and repost
        await pool.query('DELETE FROM board_messages WHERE id = $1', [existing.id]);
      }
    }

    const message = await channel.send(payload);
    await pool.query(
      `INSERT INTO board_messages (channel_id, message_id) VALUES ($1, $2)
       ON CONFLICT (channel_id) DO UPDATE SET message_id = $2, updated_at = NOW()`,
      [channel.id, message.id]
    );
    await interaction.editReply(`Contract board posted in ${channel}.`);
  },
};
