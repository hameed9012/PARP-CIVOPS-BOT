// Lightweight HTTP server for the Google Forms application webhook.
// A Google Apps Script trigger POSTs each form submission here as JSON:
//   { secret: '...', answers: { '<question title>': '<answer>', ... } }
//
// TODO: WEBSITE API HOOK — this express app is where future website API
// routes (org balances, contract board, ledger, application status) would
// be mounted.
const express = require('express');
const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const { pool } = require('../db/pool');
const { pendingEmbed } = require('../lib/theme');
const { postApplications } = require('../lib/channels');

// Case-insensitive, fuzzy lookup of a form answer by keywords.
function pickAnswer(answers, ...keywords) {
  const entries = Object.entries(answers || {});
  for (const [title, value] of entries) {
    const t = title.toLowerCase();
    if (keywords.every((k) => t.includes(k))) return String(value);
  }
  return null;
}

function start(client) {
  const app = express();
  app.use(express.json({ limit: '64kb' }));

  app.post('/webhook/application', async (req, res) => {
    try {
      const { secret, answers } = req.body || {};
      if (!process.env.WEBHOOK_SECRET || secret !== process.env.WEBHOOK_SECRET) {
        return res.status(401).json({ error: 'invalid secret' });
      }
      if (!answers || typeof answers !== 'object') {
        return res.status(400).json({ error: 'missing answers' });
      }

      const orgName = pickAnswer(answers, 'organization', 'name') || 'Unknown Organization';
      const orgTypeRaw = (pickAnswer(answers, 'type') || 'other').toLowerCase();
      const orgType = orgTypeRaw.includes('business') ? 'business'
        : orgTypeRaw.includes('mafia') ? 'mafia'
        : orgTypeRaw.includes('law') ? 'law_enforcement'
        : 'other';
      const leaderDiscord = pickAnswer(answers, 'discord') || 'unknown';
      const memberCount = pickAnswer(answers, 'member') || 'not stated';
      const description = pickAnswer(answers, 'activities') || pickAnswer(answers, 'description') || 'not stated';
      const reason = pickAnswer(answers, 'why') || 'not stated';

      const { rows: [application] } = await pool.query(
        `INSERT INTO applications (org_name, org_type, leader_discord, member_count, description, reason, raw_answers)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
        [orgName, orgType, leaderDiscord, memberCount, description, reason, JSON.stringify(answers)]
      );

      const embed = pendingEmbed()
        .setTitle('New Organization Application')
        .addFields(
          { name: 'Organization Name', value: orgName, inline: true },
          { name: 'Type', value: orgType.replace('_', ' '), inline: true },
          { name: "Leader's Discord", value: leaderDiscord, inline: true },
          { name: 'Approximate Members', value: memberCount, inline: true },
          { name: 'Activities', value: description.slice(0, 1024) },
          { name: 'Why CivOps?', value: reason.slice(0, 1024) }
        );
      const buttons = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`app_accept:${application.id}`).setLabel('✅ Accept').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(`app_deny:${application.id}`).setLabel('❌ Deny').setStyle(ButtonStyle.Danger)
      );
      const message = await postApplications(client, { embeds: [embed], components: [buttons] });
      if (message) {
        await pool.query('UPDATE applications SET message_id = $1 WHERE id = $2', [message.id, application.id]);
      }
      res.json({ ok: true });
    } catch (err) {
      console.error('Application webhook error:', err);
      res.status(500).json({ error: 'internal error' });
    }
  });

  const port = Number(process.env.WEBHOOK_PORT || 3001);
  const server = app.listen(port, () => console.log(`Application webhook listening on port ${port}.`));
  // Don't let a port conflict (e.g. an old bot instance still running) take the
  // whole bot down — log it and keep the Discord side alive.
  server.on('error', (err) => {
    console.error(`Webhook server could not start on port ${port}: ${err.message}`);
    console.error('If another bot instance is still running, stop it first. The bot keeps running without the application webhook.');
  });
}

module.exports = { start };
