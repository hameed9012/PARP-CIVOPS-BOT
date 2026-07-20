// CivOps Economy Bot — entrypoint.
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { Client, Collection, GatewayIntentBits, MessageFlags } = require('discord.js');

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

client.on('interactionCreate', async (interaction) => {
  try {
    if (interaction.isChatInputCommand()) {
      const command = client.commands.get(interaction.commandName);
      if (command) await command.execute(interaction);
      return;
    }
    if (interaction.isAutocomplete()) {
      const command = client.commands.get(interaction.commandName);
      if (command && command.autocomplete) await command.autocomplete(interaction);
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
      if (interaction.deferred || interaction.replied) await interaction.followUp(payload);
      else if (interaction.isRepliable()) await interaction.reply(payload);
    } catch (_) { /* interaction expired */ }
  }
});

client.once('clientReady', () => {
  console.log(`Logged in as ${client.user.tag}`);
  // Weekly maintenance cron
  require('./jobs/maintenance').schedule(client);
  // Application intake webhook server
  require('./web/server').start(client);
});

client.login(process.env.DISCORD_TOKEN);
