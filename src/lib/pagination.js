// Reusable button pagination for embeds. Pages are prebuilt EmbedBuilders;
// the paginator owns Previous/Next buttons scoped to the invoking user.
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType } = require('discord.js');

/**
 * Reply to an interaction with a paginated set of embeds.
 * @param {import('discord.js').RepliableInteraction} interaction
 * @param {import('discord.js').EmbedBuilder[]} pages
 * @param {{ephemeral?: boolean}} [opts]
 */
async function paginate(interaction, pages, opts = {}) {
  const ephemeral = opts.ephemeral !== false;
  if (pages.length === 0) return;
  const withPageFooter = (embed, i) =>
    embed.setFooter({ text: `CivOps — Civilian Operations • Page ${i + 1}/${pages.length}` });

  // Send into the deferred reply when one exists, otherwise reply fresh.
  const send = (payload) => {
    if (interaction.deferred && !interaction.replied) return interaction.editReply(payload);
    if (interaction.replied) return interaction.followUp(payload);
    return interaction.reply({ ...payload, fetchReply: true });
  };

  if (pages.length === 1) {
    return send({ embeds: [pages[0]], ephemeral });
  }

  let index = 0;
  const row = () =>
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('page_prev').setLabel('◀').setStyle(ButtonStyle.Secondary).setDisabled(index === 0),
      new ButtonBuilder().setCustomId('page_next').setLabel('▶').setStyle(ButtonStyle.Secondary).setDisabled(index === pages.length - 1)
    );

  const message = await send({
    embeds: [withPageFooter(pages[index], index)],
    components: [row()],
    ephemeral,
  });

  const collector = message.createMessageComponentCollector({
    componentType: ComponentType.Button,
    filter: (i) => ['page_prev', 'page_next'].includes(i.customId) && i.user.id === interaction.user.id,
    time: 5 * 60 * 1000,
  });

  collector.on('collect', async (i) => {
    index += i.customId === 'page_next' ? 1 : -1;
    index = Math.max(0, Math.min(pages.length - 1, index));
    await i.update({ embeds: [withPageFooter(pages[index], index)], components: [row()] });
  });

  collector.on('end', async () => {
    try {
      await message.edit({ components: [] });
    } catch (_) { /* message may be gone */ }
  });
}

/** Split an array into chunks of `size`. */
function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

module.exports = { paginate, chunk };
