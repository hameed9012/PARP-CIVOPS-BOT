// Posting to log/queue channels and DMing users. Every send is fail-soft so a
// missing or misconfigured channel can't crash a command.
async function postToChannel(client, envKey, payload) {
  const channelId = process.env[envKey];
  if (!channelId) return null;
  try {
    const channel = await client.channels.fetch(channelId);
    if (!channel || !channel.isTextBased()) return null;
    return await channel.send(payload);
  } catch (err) {
    console.error(`Failed to post to ${envKey}:`, err.message);
    return null;
  }
}

const postOrgLog = (client, payload) => postToChannel(client, 'CHANNEL_ORG_LOG', payload);
const postAuditLog = (client, payload) => postToChannel(client, 'CHANNEL_AUDIT_LOG', payload);
const postContractLog = (client, payload) => postToChannel(client, 'CHANNEL_CONTRACT_LOG', payload);
const postContractQueue = (client, payload) => postToChannel(client, 'CHANNEL_CONTRACT_QUEUE', payload);
const postActivityQueue = (client, payload) => postToChannel(client, 'CHANNEL_ACTIVITY_QUEUE', payload);
const postFulfillmentQueue = (client, payload) => postToChannel(client, 'CHANNEL_FULFILLMENT_QUEUE', payload);
const postApplications = (client, payload) => postToChannel(client, 'CHANNEL_APPLICATIONS', payload);
const postAnnouncements = (client, payload) => postToChannel(client, 'CHANNEL_ANNOUNCEMENTS', payload);

// Returns false if the user has DMs closed.
async function dmUser(client, userId, payload) {
  if (!userId) return false;
  try {
    const user = await client.users.fetch(userId);
    await user.send(payload);
    return true;
  } catch (err) {
    console.error(`Failed to DM ${userId}:`, err.message);
    return false;
  }
}

module.exports = {
  postToChannel,
  postOrgLog,
  postAuditLog,
  postContractLog,
  postContractQueue,
  postActivityQueue,
  postFulfillmentQueue,
  postApplications,
  postAnnouncements,
  dmUser,
};
