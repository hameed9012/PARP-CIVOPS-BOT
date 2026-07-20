// Accept/Deny buttons on application embeds. Either button opens a modal for
// a short note; submitting the modal finalizes the decision.
//   Buttons: app_accept:<applicationId> / app_deny:<applicationId>
//   Modals:  app_modal:accept:<applicationId> / app_modal:deny:<applicationId>
const {
  ModalBuilder, TextInputBuilder, TextInputStyle, ActionRowBuilder, MessageFlags,
} = require('discord.js');
const { pool } = require('../db/pool');
const { isSupervisor } = require('../lib/permissions');
const { successEmbed, dangerEmbed, money } = require('../lib/theme');
const { postAnnouncements, postAuditLog, dmUser } = require('../lib/channels');

module.exports = {
  matches: (interaction) =>
    (interaction.isButton() && (interaction.customId.startsWith('app_accept:') || interaction.customId.startsWith('app_deny:'))) ||
    (interaction.isModalSubmit() && interaction.customId.startsWith('app_modal:')),

  async execute(interaction) {
    if (!isSupervisor(interaction.member)) {
      return interaction.reply({ content: 'Only Supervisors and HiCom can decide applications.', flags: MessageFlags.Ephemeral });
    }

    if (interaction.isButton()) {
      const accept = interaction.customId.startsWith('app_accept:');
      const applicationId = interaction.customId.split(':')[1];
      const modal = new ModalBuilder()
        .setCustomId(`app_modal:${accept ? 'accept' : 'deny'}:${applicationId}`)
        .setTitle(accept ? 'Accept Application' : 'Deny Application')
        .addComponents(
          new ActionRowBuilder().addComponents(
            new TextInputBuilder()
              .setCustomId('note')
              .setLabel(accept ? 'Acceptance note (sent to the applicant)' : 'Rejection reason (sent to the applicant)')
              .setStyle(TextInputStyle.Paragraph)
              .setRequired(!accept)
              .setMaxLength(1000)
          )
        );
      return interaction.showModal(modal);
    }

    // Modal submit
    const [, decision, applicationId] = interaction.customId.split(':');
    const note = interaction.fields.getTextInputValue('note') || '';
    await interaction.deferReply({ ephemeral: true });

    const { rows: [application] } = await pool.query('SELECT * FROM applications WHERE id = $1', [applicationId]);
    if (!application) return interaction.editReply('Application not found.');
    if (application.status !== 'pending') {
      return interaction.editReply(`This application has already been ${application.status}.`);
    }

    // Resolve the applicant's Discord account from the username they gave.
    let applicantId = null;
    const username = application.leader_discord.replace(/^@/, '').trim();
    try {
      const matches = await interaction.guild.members.fetch({ query: username, limit: 5 });
      const exact = matches.find((m) => m.user.username.toLowerCase() === username.toLowerCase());
      applicantId = (exact || matches.first())?.id || null;
    } catch (_) { /* leave null */ }

    if (decision === 'accept') {
      // Auto-create the org account (same path as /org create).
      const { rows: [existing] } = await pool.query('SELECT id FROM orgs WHERE LOWER(name) = LOWER($1)', [application.org_name]);
      if (existing) {
        return interaction.editReply(`An organization named **${application.org_name}** already exists — resolve the name conflict, then accept again.`);
      }
      const { rows: [org] } = await pool.query(
        `INSERT INTO orgs (name, org_type, leader_discord_id) VALUES ($1, $2, $3) RETURNING *`,
        [application.org_name, application.org_type, applicantId]
      );
      await pool.query(
        `UPDATE applications SET status = 'accepted', reviewed_by = $1, review_note = $2, reviewed_at = NOW() WHERE id = $3`,
        [interaction.user.id, note || null, applicationId]
      );

      await postAnnouncements(interaction.client, {
        content: `CivOps is pleased to welcome **${org.name}** to the roster.`,
      });
      const dmOk = await dmUser(interaction.client, applicantId, {
        embeds: [
          successEmbed()
            .setTitle('Application Approved')
            .setDescription(
              `Your application to CivOps has been approved. Your organization **${org.name}** has been registered. Welcome aboard.` +
              (note ? `\n\n${note}` : '')
            )
            .addFields(
              { name: 'Starting Balance', value: money(org.balance), inline: true },
              { name: 'Weekly Maintenance', value: money(org.weekly_maintenance), inline: true }
            ),
        ],
      });
      await postAuditLog(interaction.client, {
        embeds: [
          successEmbed()
            .setTitle('Application Accepted')
            .setDescription(`**${org.name}** accepted by <@${interaction.user.id}>.${note ? `\nNote: ${note}` : ''}`)
            .addFields({ name: 'Applicant', value: applicantId ? `<@${applicantId}>` : `\`${application.leader_discord}\` (could not resolve to a member — DM not sent, and no leader is set on the org yet)` }),
        ],
      });

      await disableButtons(interaction, '✅ Accepted');
      return interaction.editReply(
        `**${org.name}** accepted and registered.` +
        (applicantId
          ? dmOk ? ' The applicant has been notified by DM.' : ' Could not DM the applicant (DMs closed).'
          : ` Could not resolve Discord user \`${application.leader_discord}\` — set the leader manually and assign the org role.`)
      );
    }

    // Deny
    await pool.query(
      `UPDATE applications SET status = 'rejected', reviewed_by = $1, review_note = $2, reviewed_at = NOW() WHERE id = $3`,
      [interaction.user.id, note, applicationId]
    );
    const dmOk = await dmUser(interaction.client, applicantId, {
      embeds: [
        dangerEmbed()
          .setTitle('Application Reviewed')
          .setDescription(`Your application to CivOps has been reviewed. Unfortunately, ${note}`),
      ],
    });
    await postAuditLog(interaction.client, {
      embeds: [
        dangerEmbed()
          .setTitle('Application Denied')
          .setDescription(`**${application.org_name}** denied by <@${interaction.user.id}>.\nReason: ${note}`),
      ],
    });
    await disableButtons(interaction, '❌ Denied');
    return interaction.editReply(
      `**${application.org_name}** denied.` +
      (applicantId ? (dmOk ? ' The applicant has been notified by DM.' : ' Could not DM the applicant.') : ` Could not resolve Discord user \`${application.leader_discord}\` — no DM sent.`)
    );
  },
};

// Replace the Accept/Deny row with a single disabled status button.
async function disableButtons(interaction, label) {
  try {
    const { ButtonBuilder, ButtonStyle, ActionRowBuilder: Row } = require('discord.js');
    await interaction.message.edit({
      components: [
        new Row().addComponents(
          new ButtonBuilder().setCustomId('app_done').setLabel(label).setStyle(ButtonStyle.Secondary).setDisabled(true)
        ),
      ],
    });
  } catch (_) { /* message may be gone */ }
}
