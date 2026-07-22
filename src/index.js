// CivOps Economy Bot — entrypoint.
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { Client, Collection, GatewayIntentBits, MessageFlags } = require('discord.js');
const { pool } = require('./db/pool');

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers],
});

// Load slash commands from src/commands
client.commands = new Collection();
const commandsDir = path.join(__dirname, 'commands');
for (const file of fs.readdirSync(commandsDir).filter((f) => f.endsWith('.js'))) {
  const command = require(path.join(commandsDir, file));
  if (command.data && command.execute) client.commands.set(command.data.name, command);
}

// Load component (button/modal) handlers from src/interactions
const componentHandlers = [];
const interactionsDir = path.join(__dirname, 'interactions');
if (fs.existsSync(interactionsDir)) {
  for (const file of fs.readdirSync(interactionsDir).filter((f) => f.endsWith('.js'))) {
    componentHandlers.push(require(path.join(interactionsDir, file)));
  }
}

// Commands whose primary reply is public; everything else defers ephemerally.
const PUBLIC_COMMANDS = new Set(['leaderboard']);

/**
 * Acknowledge a slash command immediately, then route the command's own
 * reply calls to the deferred message. Discord only allows 3 seconds to
 * acknowledge, and our first DB query can take longer than that when the
 * Neon database is waking from idle — deferring up front makes the timing
 * safe for every command without each one handling it individually.
 */
async function deferAndAdapt(interaction, ephemeral) {
  await interaction.deferReply(ephemeral ? { flags: MessageFlags.Ephemeral } : undefined);
  let initialConsumed = false;
  interaction.reply = (options) => {
    if (typeof options === 'string') options = { content: options };
    if (!initialConsumed) {
      initialConsumed = true;
      return interaction.editReply(options);
    }
    return interaction.followUp(options);
  };
  interaction.deferReply = async () => {}; // already deferred
}

client.on('interactionCreate', async (interaction) => {
  try {
    if (interaction.isChatInputCommand()) {
      const command = client.commands.get(interaction.commandName);
      if (!command) return;
      await deferAndAdapt(interaction, !PUBLIC_COMMANDS.has(interaction.commandName));
      await command.execute(interaction);
      return;
    }
    if (interaction.isAutocomplete()) {
      const command = client.commands.get(interaction.commandName);
      if (command && command.autocomplete) {
        // Autocomplete can't be deferred and has a hard 3s limit. If the query
        // errors or times out, respond with an empty list so Discord shows
        // "no options" (type it manually) instead of "Loading options failed".
        try {
          await command.autocomplete(interaction);
        } catch (err) {
          console.error(`Autocomplete error (${interaction.commandName}):`, err.message);
          try { if (!interaction.responded) await interaction.respond([]); } catch (_) { /* too late */ }
        }
      }
      return;
    }
    if (interaction.isButton() || interaction.isModalSubmit()) {
      for (const handler of componentHandlers) {
        if (handler.matches && handler.matches(interaction)) {
          await handler.execute(interaction);
          return;
        }
      }
    }
  } catch (err) {
    console.error('Interaction error:', err);
    const payload = {
      content: 'Something went wrong processing that. If this keeps happening, contact HiCom.',
      flags: MessageFlags.Ephemeral,
    };
    try {
      if (interaction.deferred && !interaction.replied) await interaction.editReply(payload);
      else if (interaction.replied) await interaction.followUp(payload);
      else if (interaction.isRepliable()) await interaction.reply(payload);
    } catch (_) { /* interaction expired */ }
  }
});

client.once('clientReady', () => {
  console.log(`Logged in as ${client.user.tag}`);
  // Keep the Neon database warm. Its free tier suspends after ~5 minutes idle,
  // and a cold-start query can exceed Discord's 3-second autocomplete limit —
  // which is why autocomplete showed "Loading options failed" when the DB was
  // asleep. A cheap ping every 4 minutes keeps it responsive.
  setInterval(() => {
    pool.query('SELECT 1').catch((err) => console.error('DB keep-alive failed:', err.message));
  }, 4 * 60 * 1000);

  // Weekly payroll + maintenance cron
  require('./jobs/maintenance').schedule(client);
  // Contract deadline enforcement (every 15 minutes)
  require('./jobs/deadlines').schedule(client);
  // Application intake webhook server
  require('./web/server').start(client);
});

client.login(process.env.DISCORD_TOKEN);
