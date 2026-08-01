require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { Client, Collection, GatewayIntentBits, MessageFlags } = require('discord.js');
const { pool } = require('./db/pool');

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers],
});

client.commands = new Collection();
const commandsDir = path.join(__dirname, 'commands');
for (const file of fs.readdirSync(commandsDir).filter((f) => f.endsWith('.js'))) {
  const command = require(path.join(commandsDir, file));
  if (command.data && command.execute) client.commands.set(command.data.name, command);
}

const componentHandlers = [];
const interactionsDir = path.join(__dirname, 'interactions');
if (fs.existsSync(interactionsDir)) {
  for (const file of fs.readdirSync(interactionsDir).filter((f) => f.endsWith('.js'))) {
    componentHandlers.push(require(path.join(interactionsDir, file)));
  }
}

const PUBLIC_COMMANDS = new Set(['leaderboard']);

// Ack the command right away, then point its reply() at the deferred message.
// Discord only gives us 3s to ack and a cold DB query can blow past that.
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
  interaction.deferReply = async () => {};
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
        // Autocomplete can't be deferred and dies at 3s — fall back to an empty
        // list instead of showing "Loading options failed".
        try {
          await command.autocomplete(interaction);
        } catch (err) {
          console.error(`Autocomplete error (${interaction.commandName}):`, err.message);
          try { if (!interaction.responded) await interaction.respond([]); } catch (_) {}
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
    } catch (_) {}
  }
});

client.once('clientReady', () => {
  console.log(`Logged in as ${client.user.tag}`);

  // Neon's free tier sleeps after ~5 min idle; ping it so it stays responsive.
  setInterval(() => {
    pool.query('SELECT 1').catch((err) => console.error('DB keep-alive failed:', err.message));
  }, 4 * 60 * 1000);

  require('./jobs/maintenance').schedule(client);
  require('./jobs/deadlines').schedule(client);
  require('./web/server').start(client);
});

client.login(process.env.DISCORD_TOKEN);
