/**
 * AQW Community Bot (single file) - discord.js v14
 *
 * Install:  npm i discord.js@14 @discordjs/voice dotenv      (Node.js 22.13+)
 * .env:     DISCORD_TOKEN=your_bot_token
 *           GUILD_ID=your_server_id
 *           DB_FILE=bot.sqlite          (optional)
 *           PORT=3000                   (optional, HTTP keep-alive)
 * Portal:   enable "Server Members Intent" and "Message Content Intent".
 * Invite:   scopes bot + applications.commands, permission Administrator (simplest).
 * Run:      node index.js   then use /adminpanel
 * Never commit .env or the .sqlite file.
 */
'use strict';
try { require('dotenv').config(); } catch {}
const http = require('node:http');
const { DatabaseSync } = require('node:sqlite');
const D = require('discord.js');
const voice = require('@discordjs/voice');
const {
  Client, GatewayIntentBits: GI, Partials, PermissionFlagsBits: P, ChannelType, ActivityType, MessageFlags,
  EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, UserSelectMenuBuilder,
  RoleSelectMenuBuilder, ChannelSelectMenuBuilder, ModalBuilder, TextInputBuilder, TextInputStyle,
  SlashCommandBuilder, AttachmentBuilder, Events,
} = D;

const EPH = MessageFlags.Ephemeral;
const COLOR = 0x6b2fbf;
const GUILD_ID = process.env.GUILD_ID;

/* ───────────────────────── Database ───────────────────────── */
const db = new DatabaseSync(process.env.DB_FILE || 'bot.sqlite');
db.exec(`
PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS config(key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS warnings(id INTEGER PRIMARY KEY AUTOINCREMENT, user TEXT, mod TEXT, reason TEXT, at INTEGER);
CREATE TABLE IF NOT EXISTS jobs(id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT, at INTEGER, data TEXT);
CREATE TABLE IF NOT EXISTS mutes(user TEXT PRIMARY KEY, until INTEGER);
CREATE TABLE IF NOT EXISTS verifications(user TEXT PRIMARY KEY, username TEXT, ign TEXT, ign_key TEXT, status TEXT, method TEXT, date INTEGER, failure TEXT, reason TEXT, info TEXT);
CREATE TABLE IF NOT EXISTS aqw_tickets(num INTEGER PRIMARY KEY, channel TEXT, user TEXT, cat TEXT, sub TEXT, data TEXT, claimed TEXT, status TEXT, created INTEGER);
CREATE TABLE IF NOT EXISTS srv_tickets(num INTEGER PRIMARY KEY, channel TEXT, user TEXT, cat TEXT, sub TEXT, data TEXT, claimed TEXT, status TEXT, created INTEGER);
CREATE TABLE IF NOT EXISTS aqw_transcripts(id INTEGER PRIMARY KEY AUTOINCREMENT, num INTEGER, content TEXT, at INTEGER);
CREATE TABLE IF NOT EXISTS srv_transcripts(id INTEGER PRIMARY KEY AUTOINCREMENT, num INTEGER, content TEXT, at INTEGER);
CREATE TABLE IF NOT EXISTS giveaways(id INTEGER PRIMARY KEY AUTOINCREMENT, channel TEXT, message TEXT, host TEXT, prize TEXT, winners INTEGER, ends INTEGER, role TEXT, account_days INTEGER, member_days INTEGER, ended INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS entries(giveaway INTEGER, user TEXT, PRIMARY KEY(giveaway,user));
`);
const one = (sql, ...a) => db.prepare(sql).get(...a);
const all = (sql, ...a) => db.prepare(sql).all(...a);
const run = (sql, ...a) => db.prepare(sql).run(...a);

const DEFAULTS = {
  prefix: '!', 'activity.type': 'Watching', 'activity.text': 'the server', 'activity.status': 'online', 'activity.url': '',
  'welcome.title': 'Welcome to {server}!', 'welcome.message': 'Hey {user}, glad to have you. You are member #{count}.', 'welcome.color': '#6b2fbf',
  'leave.title': 'Goodbye', 'leave.message': '**{username}** left. We now have {count} members.',
  'boost.title': 'New Server Boost!', 'boost.message': 'Thank you {user}! The server now has {boosts} boosts.',
  'counter.total.format': 'Watching {count} Members', 'counter.humans.format': 'Humans: {count}', 'counter.bots.format': 'Bots: {count}',
  'verify.enabled': true, 'aqw.limit': 1, 'srv.limit': 1, 'aqw.creatorClose': true, 'srv.creatorClose': true,
  'aqw.files': true, 'srv.files': true,
  'aqw.message': 'A helper will be with you soon.', 'srv.message': 'Staff will be with you soon.',
  'aqw.panel': 'Select a category to request AQW assistance.', 'srv.panel': 'Select a category to contact server staff.',
};
function cfg(key) {
  const r = one('SELECT value FROM config WHERE key=?', key);
  return r ? JSON.parse(r.value) : (DEFAULTS[key] ?? null);
}
function setCfg(key, value) {
  if (value === null || value === '') run('DELETE FROM config WHERE key=?', key);
  else run('INSERT INTO config(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', key, JSON.stringify(value));
}

/* ───────────────────────── Settings schema (admin panel) ───────────────────────── */
const S = (key, label, type, extra = {}) => ({ key, label, type, ...extra });
const ticketSettings = (p, name) => [
  S(`${p}.category`, `${name} ticket category`, 'category'), S(`${p}.roles`, 'Support team roles', 'roles'),
  S(`${p}.transcript`, 'Transcript channel', 'channel'), S(`${p}.log`, 'Ticket log channel', 'channel'),
  S(`${p}.limit`, 'Open tickets per user per category', 'int', { min: 1, max: 10 }), S(`${p}.creatorClose`, 'Creator may close', 'bool'),
  S(`${p}.files`, 'Creator may attach files', 'bool'), S(`${p}.message`, 'Ticket opening message', 'long'), S(`${p}.panel`, 'Panel text', 'long'),
];
const SECTIONS = {
  bot: ['Bot Configuration', [S('prefix', 'Prefix', 'text', { max: 5 }), S('say.roles', 'Roles allowed to /say and announce', 'roles'), S('voice.channel', 'Voice channel', 'voice'),
    S('counter.total', 'Total members counter', 'voice'), S('counter.total.format', 'Total format', 'text'), S('counter.humans', 'Humans counter', 'voice'),
    S('counter.humans.format', 'Humans format', 'text'), S('counter.bots', 'Bots counter', 'voice'), S('counter.bots.format', 'Bots format', 'text')]],
  mod: ['Moderation Configuration', [S('mod.muteRole', 'Muted role (auto-created if unset)', 'role'), S('log.mod', 'Moderation log channel', 'channel')]],
  verify: ['AQW Verification Configuration', [S('verify.enabled', 'Verification enabled', 'bool'), S('verify.unverified', 'Unverified role', 'role'),
    S('verify.verified', 'Verified AQW role', 'role'), S('verify.channel', 'Verification channel', 'channel'), S('verify.review', 'Admin review channel', 'channel'), S('log.verify', 'Verification log channel', 'channel')]],
  aqw: ['AQW Ticket Configuration', ticketSettings('aqw', 'AQW')],
  srv: ['Server Ticket Configuration', ticketSettings('srv', 'Server')],
  welcome: ['Welcome, Leave and Boost', ['welcome', 'leave', 'boost'].flatMap(k => [S(`${k}.channel`, `${k} channel`, 'channel'), S(`${k}.title`, `${k} title`, 'text'),
    S(`${k}.message`, `${k} message`, 'long'), S(`${k}.image`, `${k} image URL`, 'url'), S(`${k}.color`, `${k} color (#hex)`, 'color')])],
  role: ['Role Management', [S('autoroles', 'Automatic roles', 'roles')]],
  giveaway: ['Giveaway Configuration', [S('giveaway.roles', 'Giveaway manager roles', 'roles'), S('log.giveaway', 'Giveaway log channel', 'channel')]],
  log: ['Logging Configuration', [['mod', 'Moderation'], ['join', 'Member join'], ['leave', 'Member leave'], ['msgdel', 'Message deletion'], ['msgedit', 'Message edit'],
    ['role', 'Role update'], ['channel', 'Channel update'], ['verify', 'Verification'], ['giveaway', 'Giveaway'], ['boost', 'Boost']]
    .map(([k, l]) => S(`log.${k}`, `${l} logs`, 'channel')).concat(S('aqw.log', 'AQW ticket logs', 'channel'), S('srv.log', 'Server ticket logs', 'channel'))],
  activity: ['Activity and Status', [S('activity.type', 'Activity type', 'choice', { choices: ['Playing', 'Streaming', 'Listening', 'Watching', 'Competing', 'Custom'] }),
    S('activity.text', 'Activity text / stream title', 'text'), S('activity.url', 'Stream URL (Twitch/YouTube)', 'url'), S('activity.status', 'Status', 'choice', { choices: ['online', 'idle', 'dnd', 'invisible'] })]],
  stats: ['Server Statistics', []],
};
const SETTINGS = new Map(Object.values(SECTIONS).flatMap(([, list]) => list.map(s => [s.key, s])));

/* ───────────────────────── Helpers ───────────────────────── */
const client = new Client({
  intents: [GI.Guilds, GI.GuildMembers, GI.GuildModeration, GI.GuildMessages, GI.MessageContent, GI.GuildVoiceStates],
  partials: [Partials.Message, Partials.Channel, Partials.GuildMember],
  allowedMentions: { parse: [], repliedUser: false },
});
class UserError extends Error {}
const fail = m => { throw new UserError(m); };
const cut = (s, n = 1024) => { s = String(s ?? '') || '-'; return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const ts = (ms = Date.now(), f = 'f') => `<t:${Math.floor(ms / 1000)}:${f}>`;
const emb = (title, desc, fields) => {
  const e = new EmbedBuilder().setColor(COLOR).setTimestamp();
  if (title) e.setTitle(cut(title, 256));
  if (desc) e.setDescription(cut(desc, 4096));
  if (fields) e.addFields(fields.map(([name, value, inline = true]) => ({ name, value: cut(value), inline })));
  return e;
};
const row = (...c) => new ActionRowBuilder().addComponents(...c);
const btn = (id, label, style = ButtonStyle.Secondary) => new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);
const select = (id, placeholder, options) => row(new StringSelectMenuBuilder().setCustomId(id).setPlaceholder(placeholder)
  .addOptions(options.slice(0, 25).map(o => typeof o === 'string' ? { label: o, value: o } : o)));
const userPick = (id, ph) => row(new UserSelectMenuBuilder().setCustomId(id).setPlaceholder(ph));
const rolePick = (id, ph, max = 1) => row(new RoleSelectMenuBuilder().setCustomId(id).setPlaceholder(ph).setMinValues(1).setMaxValues(max));
const chanPick = (id, ph, types = [ChannelType.GuildText, ChannelType.GuildAnnouncement]) => row(new ChannelSelectMenuBuilder().setCustomId(id).setPlaceholder(ph).setChannelTypes(...types));
const modal = (id, title, fields) => new ModalBuilder().setCustomId(id).setTitle(cut(title, 45)).addComponents(fields.map(f => {
  const t = new TextInputBuilder().setCustomId(f.id).setLabel(cut(f.label, 45)).setStyle(f.long ? TextInputStyle.Paragraph : TextInputStyle.Short)
    .setRequired(f.req ?? true).setMaxLength(f.max || (f.long ? 1000 : 100));
  if (f.value) t.setValue(String(f.value).slice(0, f.max || (f.long ? 1000 : 100)));
  if (f.ph) t.setPlaceholder(f.ph);
  return row(t);
}));
const isUrl = u => { try { return ['http:', 'https:'].includes(new URL(u).protocol); } catch { return false; } };
const isStreamUrl = u => /^https:\/\/(www\.)?(twitch\.tv\/\w+|youtube\.com\/(watch\?v=[\w-]+|live\/[\w-]+)|youtu\.be\/[\w-]+)/i.test(u || '');
const parseColor = c => /^#?[0-9a-f]{6}$/i.test(c || '') ? parseInt(c.replace('#', ''), 16) : null;
const UNIT = { s: 1e3, m: 6e4, h: 36e5, d: 864e5, w: 6048e5 };
function duration(s) {
  if (!/^(\d+[smhdw])+$/i.test(s || '')) return null;
  const ms = [...s.matchAll(/(\d+)([smhdw])/gi)].reduce((t, m) => t + Number(m[1]) * UNIT[m[2].toLowerCase()], 0);
  return ms > 0 && ms <= 365 * UNIT.d ? ms : null;
}
const isAdmin = m => m.permissions.has(P.Administrator);
const hasRole = (m, key) => (cfg(key) || []).some(id => m.roles.cache.has(id));
const locks = new Set();
async function locked(key, fn) {
  if (locks.has(key)) fail('That action is already being processed.');
  locks.add(key);
  try { return await fn(); } finally { locks.delete(key); }
}
async function chan(id) { return id ? client.channels.fetch(id).catch(() => null) : null; }
async function send(id, payload) {
  const c = await chan(id);
  return c?.isTextBased() ? c.send(payload).catch(e => { console.error('send failed:', e.message); return null; }) : null;
}
const log = (key, title, desc, fields, files) => send(cfg(key), { embeds: [emb(title, desc, fields)], files });
async function dm(user, payload) { try { await user.send(payload); return true; } catch { return false; } }

/* ───────────────────────── Presence, voice, counters ───────────────────────── */
function applyPresence() {
  const type = cfg('activity.type'), text = String(cfg('activity.text')).slice(0, 128), url = cfg('activity.url');
  let activity = { name: text, type: ActivityType[type] };
  if (type === 'Custom') activity = { name: 'Custom Status', state: text, type: ActivityType.Custom };
  if (type === 'Streaming') activity = isStreamUrl(url) ? { name: text, type: ActivityType.Streaming, url } : { name: text, type: ActivityType.Playing };
  client.user.setPresence({ status: cfg('activity.status'), activities: [activity] });
}
async function joinVoice(guild) {
  const c = await chan(cfg('voice.channel'));
  if (!c?.isVoiceBased()) fail('Set a voice channel first with /voiceset.');
  if (!c.permissionsFor(guild.members.me).has([P.ViewChannel, P.Connect])) fail('I cannot connect to that channel.');
  const conn = voice.joinVoiceChannel({ channelId: c.id, guildId: guild.id, adapterCreator: guild.voiceAdapterCreator, selfDeaf: true, selfMute: true });
  if (!conn.listenerCount(voice.VoiceConnectionStatus.Disconnected)) {
    conn.on(voice.VoiceConnectionStatus.Disconnected, async () => {
      try {
        await Promise.race([voice.entersState(conn, voice.VoiceConnectionStatus.Signalling, 5000), voice.entersState(conn, voice.VoiceConnectionStatus.Connecting, 5000)]);
      } catch { if (conn.state.status !== voice.VoiceConnectionStatus.Destroyed) conn.destroy(); }
    });
    conn.on('error', e => console.error('voice:', e.message));
  }
  setCfg('voice.on', true);
  return c;
}
const renamed = new Map(); // Discord allows about 2 channel renames per 10 minutes
async function updateCounters(guild) {
  const bots = guild.members.cache.filter(m => m.user.bot).size;
  const counts = { total: guild.memberCount, humans: guild.memberCount - bots, bots };
  for (const [kind, n] of Object.entries(counts)) {
    const c = await chan(cfg(`counter.${kind}`));
    if (!c) continue;
    const name = cfg(`counter.${kind}.format`).replace('{count}', n).slice(0, 100);
    if (c.name === name || Date.now() - (renamed.get(c.id) || 0) < 310000) continue;
    renamed.set(c.id, Date.now());
    c.setName(name).catch(e => console.error('counter:', e.message));
  }
}

/* ───────────────────────── Moderation ───────────────────────── */
function canAct(actor, target) {
  if (!target) return;
  const g = actor.guild;
  if (target.id === actor.id) fail('You cannot target yourself.');
  if (target.id === g.ownerId) fail('You cannot target the server owner.');
  if (actor.id !== g.ownerId && actor.roles.highest.comparePositionTo(target.roles.highest) <= 0) fail('That member has an equal or higher role than you.');
  if (g.members.me.roles.highest.comparePositionTo(target.roles.highest) <= 0) fail('That member has an equal or higher role than me.');
}
function canRole(actor, role) {
  if (!role || role.id === actor.guild.id || role.managed) fail('That role cannot be managed.');
  if (actor.id !== actor.guild.ownerId && actor.roles.highest.comparePositionTo(role) <= 0) fail('That role is not below your highest role.');
  if (!role.editable) fail('That role is not below my highest role, or I lack Manage Roles.');
}
async function modLog(ctx, action, target, reason, extra = []) {
  const e = emb(`Moderation: ${action}`, null, [['Target', target ? `${target} (${target.id})` : '-'], ['Moderator', `${ctx.user} (${ctx.user.id})`], ['Reason', reason || 'No reason given', false], ...extra]);
  await send(cfg('log.mod'), { embeds: [e] });
  return ctx.reply({ embeds: [e] });
}
const addJob = (type, at, data) => run('INSERT INTO jobs(type,at,data) VALUES(?,?,?)', type, at, JSON.stringify(data));
const dropJobs = (type, user) => all('SELECT * FROM jobs WHERE type=?', type).filter(j => JSON.parse(j.data).user === user).forEach(j => run('DELETE FROM jobs WHERE id=?', j.id));
const MUTE_DENY = { SendMessages: false, SendMessagesInThreads: false, CreatePublicThreads: false, AddReactions: false, Speak: false };
async function muteRole(guild) {
  let role = guild.roles.cache.get(cfg('mod.muteRole'));
  if (!role) {
    role = await guild.roles.create({ name: 'Muted', permissions: [] });
    setCfg('mod.muteRole', role.id);
    for (const c of guild.channels.cache.values()) {
      await c.permissionOverwrites?.edit(role, MUTE_DENY).catch(() => {});
    }
  }
  return role;
}
const reasonOpt = { n: 'reason', t: 'text', d: 'Reason' };
const memberOpt = { n: 'member', t: 'user', d: 'Member', req: true };
const getMember = async (ctx, required = true) => {
  const u = ctx.get('member');
  const m = u && await ctx.guild.members.fetch(u.id).catch(() => null);
  if (!m && required) fail('That user is not in this server.');
  return m;
};

/* ───────────────────────── Commands ───────────────────────── */
const COMMANDS = new Map();
const cmd = (name, desc, perm, opts, fn, more = {}) => COMMANDS.set(name, { name, desc, perm, opts, fn, ...more });

cmd('prefix', 'Change the text command prefix', 'admin', [{ n: 'prefix', t: 'str', d: 'New prefix', req: true }], async c => {
  const p = c.get('prefix');
  if (p.length > 5 || /\s|^\/|^<|^@/.test(p)) fail('Prefix must be 1-5 characters, without spaces, and not start with / < or @.');
  setCfg('prefix', p);
  return c.reply(`Prefix set to \`${p}\``);
});
cmd('activity', 'Set bot activity and status', 'admin', [
  { n: 'type', t: 'str', d: 'Activity type', req: true, choices: SETTINGS.get('activity.type').choices },
  { n: 'status', t: 'str', d: 'Status', req: true, choices: SETTINGS.get('activity.status').choices },
  { n: 'url', t: 'url', d: 'Twitch/YouTube URL (streaming)' }, { n: 'text', t: 'text', d: 'Activity text', req: false }], async c => {
  const type = c.get('type'), url = c.get('url') || cfg('activity.url');
  if (type === 'Streaming' && !isStreamUrl(url)) fail('Provide a valid https Twitch or YouTube stream URL.');
  setCfg('activity.type', type); setCfg('activity.status', c.get('status'));
  if (c.get('url')) setCfg('activity.url', url);
  if (c.get('text')) setCfg('activity.text', c.get('text').slice(0, 128));
  applyPresence();
  return c.reply('Presence updated and saved.');
});

cmd('ban', 'Ban a user (optional temporary duration)', P.BanMembers, [memberOpt, { n: 'duration', t: 'dur', d: 'e.g. 7d' }, reasonOpt], async c => {
  const u = c.get('member'), ms = duration(c.get('duration')), reason = c.get('reason');
  canAct(c.member, await getMember(c, false));
  await dm(u, `You were banned from **${c.guild.name}**. Reason: ${reason || 'none'}`);
  await c.guild.members.ban(u.id, { reason: `${c.user.tag}: ${reason || 'No reason'}` });
  dropJobs('unban', u.id);
  if (ms) addJob('unban', Date.now() + ms, { user: u.id });
  return modLog(c, 'Ban', u, reason, [['Duration', ms ? `until ${ts(Date.now() + ms)}` : 'Permanent']]);
});
cmd('unban', 'Unban a user by ID', P.BanMembers, [{ n: 'user_id', t: 'str', d: 'User ID', req: true }, reasonOpt], async c => {
  const id = c.get('user_id').replace(/\D/g, '');
  const ban = await c.guild.bans.fetch(id).catch(() => null);
  if (!ban) fail('That user is not banned.');
  await c.guild.members.unban(id, c.get('reason') || undefined);
  dropJobs('unban', id);
  return modLog(c, 'Unban', ban.user, c.get('reason'));
});
cmd('kick', 'Kick a member', P.KickMembers, [memberOpt, reasonOpt], async c => {
  const m = await getMember(c); canAct(c.member, m);
  await dm(m.user, `You were kicked from **${c.guild.name}**. Reason: ${c.get('reason') || 'none'}`);
  await m.kick(c.get('reason') || undefined);
  return modLog(c, 'Kick', m.user, c.get('reason'));
});
cmd('timeout', 'Time out a member (max 28d)', P.ModerateMembers, [memberOpt, { n: 'duration', t: 'dur', d: 'e.g. 10m, 2h', req: true }, reasonOpt], async c => {
  const m = await getMember(c), ms = duration(c.get('duration')); canAct(c.member, m);
  if (!ms || ms > 28 * UNIT.d) fail('Duration must be like 10m, 2h or 7d (max 28d).');
  if (!m.moderatable) fail('I cannot time out that member.');
  await m.timeout(ms, c.get('reason') || undefined);
  return modLog(c, 'Timeout', m.user, c.get('reason'), [['Ends', ts(Date.now() + ms)]]);
});
cmd('removetimeout', 'Remove a timeout', P.ModerateMembers, [memberOpt, reasonOpt], async c => {
  const m = await getMember(c); canAct(c.member, m);
  await m.timeout(null, c.get('reason') || undefined);
  return modLog(c, 'Remove timeout', m.user, c.get('reason'));
});
cmd('mute', 'Mute a member with the Muted role', P.ModerateMembers, [memberOpt, { n: 'duration', t: 'dur', d: 'e.g. 1h' }, reasonOpt], async c => {
  const m = await getMember(c), ms = duration(c.get('duration')); canAct(c.member, m);
  const role = await muteRole(c.guild);
  if (!role.editable) fail('Move my role above the Muted role.');
  await m.roles.add(role, c.get('reason') || undefined);
  run('INSERT OR REPLACE INTO mutes(user,until) VALUES(?,?)', m.id, ms ? Date.now() + ms : null);
  dropJobs('unmute', m.id);
  if (ms) addJob('unmute', Date.now() + ms, { user: m.id });
  return modLog(c, 'Mute', m.user, c.get('reason'), [['Duration', ms ? `until ${ts(Date.now() + ms)}` : 'Until unmuted']]);
});
cmd('unmute', 'Unmute a member', P.ModerateMembers, [memberOpt, reasonOpt], async c => {
  const m = await getMember(c); canAct(c.member, m);
  await m.roles.remove(await muteRole(c.guild));
  run('DELETE FROM mutes WHERE user=?', m.id); dropJobs('unmute', m.id);
  return modLog(c, 'Unmute', m.user, c.get('reason'));
});
cmd('warn', 'Warn a member', P.ModerateMembers, [memberOpt, { ...reasonOpt, req: true }], async c => {
  const m = await getMember(c); canAct(c.member, m);
  run('INSERT INTO warnings(user,mod,reason,at) VALUES(?,?,?,?)', m.id, c.user.id, c.get('reason'), Date.now());
  await dm(m.user, `You were warned in **${c.guild.name}**: ${c.get('reason')}`);
  return modLog(c, 'Warn', m.user, c.get('reason'), [['Total warnings', one('SELECT COUNT(*) n FROM warnings WHERE user=?', m.id).n]]);
});
cmd('warnings', 'View warning history', P.ModerateMembers, [memberOpt], async c => {
  const u = c.get('member'), list = all('SELECT * FROM warnings WHERE user=? ORDER BY at DESC LIMIT 20', u.id);
  return c.reply({ embeds: [emb(`Warnings for ${u.tag}`, list.map(w => `**#${w.id}** ${ts(w.at)} by <@${w.mod}>\n${cut(w.reason, 150)}`).join('\n') || 'No warnings.')] });
}, { slashOnly: true });
cmd('clearwarnings', 'Clear all warnings of a member', P.ModerateMembers, [memberOpt, reasonOpt], async c => {
  const u = c.get('member'); canAct(c.member, await getMember(c, false));
  run('DELETE FROM warnings WHERE user=?', u.id);
  return modLog(c, 'Clear warnings', u, c.get('reason'));
});
cmd('purge', 'Bulk delete messages (under 14 days old)', P.ManageMessages, [{ n: 'amount', t: 'int', d: '1-100', req: true, min: 1, max: 100 }, { n: 'member', t: 'user', d: 'Only from this user' }], async c => {
  const n = c.get('amount'), u = c.get('member');
  if (n < 1 || n > 100) fail('Amount must be 1-100.');
  let msgs = await c.channel.messages.fetch({ limit: u ? 100 : n, before: c.invocationId });
  if (u) msgs = [...msgs.values()].filter(m => m.author.id === u.id).slice(0, n);
  const done = await c.channel.bulkDelete(msgs, true);
  await log('log.mod', 'Moderation: Purge', `${c.user} deleted ${done.size} messages in ${c.channel}`);
  return c.reply(`Deleted ${done.size} messages.`);
});
cmd('slowmode', 'Set channel slowmode', P.ManageChannels, [{ n: 'seconds', t: 'int', d: '0-21600', req: true, min: 0, max: 21600 }, reasonOpt], async c => {
  const s = c.get('seconds');
  if (s < 0 || s > 21600) fail('Seconds must be 0-21600.');
  await c.channel.setRateLimitPerUser(s, c.get('reason') || undefined);
  return modLog(c, 'Slowmode', null, c.get('reason'), [['Channel', `${c.channel}`], ['Seconds', s]]);
});
for (const [name, value] of [['lock', false], ['unlock', null]]) {
  cmd(name, `${name === 'lock' ? 'Lock' : 'Unlock'} this channel`, P.ManageChannels, [reasonOpt], async c => {
    if (!c.channel.permissionOverwrites) fail('This channel cannot be locked.');
    await c.channel.permissionOverwrites.edit(c.guild.roles.everyone, { SendMessages: value });
    return modLog(c, name, null, c.get('reason'), [['Channel', `${c.channel}`]]);
  });
}
for (const [name, state] of [['deafen', true], ['undeafen', false]]) {
  cmd(name, `Server ${name} a member in voice`, P.DeafenMembers, [memberOpt, reasonOpt], async c => {
    const m = await getMember(c); canAct(c.member, m);
    if (!m.voice.channel) fail('That member is not in a voice channel.');
    await m.voice.setDeaf(state, c.get('reason') || undefined);
    return modLog(c, name, m.user, c.get('reason'));
  });
}
cmd('nickname', 'Change a nickname (empty resets)', P.ManageNicknames, [memberOpt, { n: 'nickname', t: 'text', d: 'New nickname' }], async c => {
  const m = await getMember(c);
  if (m.id !== c.member.id) canAct(c.member, m);
  await m.setNickname(c.get('nickname')?.slice(0, 32) || null);
  return modLog(c, 'Nickname', m.user, null, [['Nickname', c.get('nickname') || '(reset)']]);
});

const roleOpt = { n: 'role', t: 'role', d: 'Role', req: true };
async function changeRole(c, add) {
  const m = await getMember(c), r = c.get('role');
  canRole(c.member, r);
  if (m.id !== c.member.id) canAct(c.member, m);
  await m.roles[add ? 'add' : 'remove'](r);
  return modLog(c, add ? 'Role added' : 'Role removed', m.user, null, [['Role', `${r}`]]);
}
const roleInfo = r => emb(`Role: ${r.name}`, null, [['ID', r.id], ['Color', r.hexColor], ['Members', r.members.size], ['Mentionable', r.mentionable ? 'Yes' : 'No'],
  ['Hoisted', r.hoist ? 'Yes' : 'No'], ['Position', r.position], ['Permissions', r.permissions.toArray().join(', ') || 'None', false]]);
const rolePanel = () => ({ embeds: [emb('Role Panel', 'Choose an action.')], components: [select('rp:act', 'Role action', ['Create Role', 'Delete Role', 'Assign Role', 'Remove Role', 'Edit Role', 'Change Role Color', 'Set Permissions', 'View Role Information', 'View Members With Role'])] });
cmd('role', 'Manage roles', P.ManageRoles, [], async c => {
  const s = c.sub;
  if (s === 'panel') return c.reply(rolePanel());
  if (s === 'list') return c.reply({ embeds: [emb('Roles', c.guild.roles.cache.sort((a, b) => b.position - a.position).filter(r => r.id !== c.guild.id).map(r => `${r} (${r.members.size})`).join('\n'))] });
  if (s === 'add' || s === 'remove') return changeRole(c, s === 'add');
  if (s === 'info') return c.reply({ embeds: [roleInfo(c.get('role'))] });
  if (s === 'create') {
    const color = c.get('color');
    if (color && parseColor(color) === null) fail('Color must be #RRGGBB.');
    const r = await c.guild.roles.create({ name: c.get('name').slice(0, 100), colors: color ? { primaryColor: parseColor(color) } : undefined, permissions: [] });
    return modLog(c, 'Role created', null, null, [['Role', `${r}`]]);
  }
  const r = c.get('role'); canRole(c.member, r);
  if (s === 'delete') { const name = r.name; await r.delete(); return modLog(c, 'Role deleted', null, null, [['Role', name]]); }
  if (s === 'color') {
    const color = parseColor(c.get('color'));
    if (color === null) fail('Color must be #RRGGBB.');
    await r.setColors({ primaryColor: color });
  }
  if (s === 'rename') await r.setName(c.get('name').slice(0, 100));
  return modLog(c, `Role ${s}`, null, null, [['Role', `${r}`]]);
}, { subs: {
  create: ['Create a role', [{ n: 'name', t: 'str', d: 'Name', req: true }, { n: 'color', t: 'str', d: '#RRGGBB' }]],
  delete: ['Delete a role', [roleOpt]], add: ['Give a role', [memberOpt, roleOpt]], remove: ['Remove a role', [memberOpt, roleOpt]],
  info: ['Role information', [roleOpt]], list: ['List roles', []], panel: ['Interactive role panel', []],
  color: ['Change color', [roleOpt, { n: 'color', t: 'str', d: '#RRGGBB', req: true }]], rename: ['Rename a role', [roleOpt, { n: 'name', t: 'text', d: 'New name', req: true }]],
} });
cmd('unrole', 'Remove a role from a member', P.ManageRoles, [memberOpt, roleOpt], c => changeRole(c, false));

cmd('userinfo', 'Information about a user', null, [{ n: 'member', t: 'user', d: 'User' }], async c => {
  const u = c.get('member') || c.user, m = await c.guild.members.fetch(u.id).catch(() => null);
  return c.reply({ embeds: [emb(u.tag, null, [['ID', u.id], ['Created', ts(u.createdTimestamp, 'D')], ['Joined', m ? ts(m.joinedTimestamp, 'D') : 'Not a member'],
    ['Roles', m ? m.roles.cache.filter(r => r.id !== c.guild.id).map(String).join(' ') : '-', false]]).setThumbnail(u.displayAvatarURL())] });
}, { public: true });
const statsEmbed = async g => emb(g.name, null, [['Owner', `<@${g.ownerId}>`], ['Members', g.memberCount], ['Bots', g.members.cache.filter(m => m.user.bot).size],
  ['Channels', g.channels.cache.size], ['Roles', g.roles.cache.size], ['Boosts', g.premiumSubscriptionCount || 0], ['Created', ts(g.createdTimestamp, 'D')],
  ['Open AQW tickets', one("SELECT COUNT(*) n FROM aqw_tickets WHERE status='open'").n], ['Open server tickets', one("SELECT COUNT(*) n FROM srv_tickets WHERE status='open'").n]]);
for (const n of ['serverinfo', 'serverstats']) cmd(n, 'Server statistics', null, [], async c => c.reply({ embeds: [await statsEmbed(c.guild)] }), { public: true });
cmd('membercount', 'Member count', null, [], c => c.reply(`**${c.guild.memberCount}** members`), { public: true });
cmd('avatar', 'Show an avatar', null, [{ n: 'member', t: 'user', d: 'User' }], c => {
  const u = c.get('member') || c.user;
  return c.reply({ embeds: [emb(`${u.tag}'s avatar`).setImage(u.displayAvatarURL({ size: 1024 }))] });
}, { public: true });
cmd('banner', 'Show a banner', null, [{ n: 'member', t: 'user', d: 'User' }], async c => {
  const u = await (c.get('member') || c.user).fetch(true);
  if (!u.banner) fail('That user has no banner.');
  return c.reply({ embeds: [emb(`${u.tag}'s banner`).setImage(u.bannerURL({ size: 1024 }))] });
}, { public: true });
cmd('botinfo', 'Bot information', null, [], c => c.reply({ embeds: [emb(client.user.username, null, [['Uptime', ts(Date.now() - client.uptime, 'R')], ['Ping', `${client.ws.ping} ms`], ['discord.js', D.version], ['Node', process.version]])] }), { public: true });

cmd('voiceset', 'Set the voice channel', 'admin', [{ n: 'channel', t: 'channel', d: 'Voice channel', req: true }], c => {
  const ch = c.get('channel');
  if (!ch.isVoiceBased()) fail('Choose a voice channel.');
  setCfg('voice.channel', ch.id);
  return c.reply(`Voice channel set to ${ch}.`);
});
cmd('voicejoin', 'Join the configured voice channel', 'admin', [], async c => c.reply(`Joined ${await joinVoice(c.guild)}.`));
cmd('voiceleave', 'Leave voice', 'admin', [], c => {
  setCfg('voice.on', false);
  voice.getVoiceConnection(c.guild.id)?.destroy();
  return c.reply('Left the voice channel.');
});

cmd('say', 'Send a message as the bot', 'say', [{ n: 'channel', t: 'channel', d: 'Target', req: true }, { n: 'message', t: 'text', d: 'Message', req: true }], async c => {
  const ch = sendable(c, c.get('channel'));
  await ch.send(cut(c.get('message'), 2000));
  await log('log.mod', 'Say used', `${c.user} sent a message in ${ch}`);
  return c.reply('Sent.');
});
cmd('sayembed', 'Send an embed as the bot', 'say', [{ n: 'channel', t: 'channel', d: 'Target', req: true }, { n: 'title', t: 'str', d: 'Title', req: true },
  { n: 'color', t: 'color', d: '#RRGGBB' }, { n: 'image', t: 'url', d: 'Image URL' }, { n: 'message', t: 'text', d: 'Description', req: true }], async c => {
  const ch = sendable(c, c.get('channel')), e = emb(c.get('title'), c.get('message'));
  if (c.get('color')) e.setColor(parseColor(c.get('color')) ?? COLOR);
  if (c.get('image')) { if (!isUrl(c.get('image'))) fail('Invalid image URL.'); e.setImage(c.get('image')); }
  await ch.send({ embeds: [e] });
  await log('log.mod', 'Say embed used', `${c.user} sent an embed in ${ch}`);
  return c.reply('Sent.');
});
function sendable(c, ch) {
  if (!ch?.isTextBased()) fail('Choose a text channel.');
  if (!ch.permissionsFor(c.member).has([P.ViewChannel, P.SendMessages])) fail('You cannot post in that channel.');
  if (!ch.permissionsFor(c.guild.members.me).has([P.ViewChannel, P.SendMessages, P.EmbedLinks])) fail('I cannot post in that channel.');
  return ch;
}
cmd('announce', 'Post an announcement', 'say', [{ n: 'channel', t: 'channel', d: 'Target', req: true }, { n: 'title', t: 'str', d: 'Title', req: true },
  { n: 'ping', t: 'bool', d: 'Ping @everyone' }, { n: 'message', t: 'text', d: 'Message', req: true }], async c => {
  const ch = sendable(c, c.get('channel')), ping = !!c.get('ping');
  if (ping && !ch.permissionsFor(c.member).has(P.MentionEveryone)) fail('You lack permission to ping everyone.');
  await ch.send({ content: ping ? '@everyone' : undefined, embeds: [emb(c.get('title'), c.get('message'))], allowedMentions: { parse: ping ? ['everyone'] : [] } });
  return c.reply('Announced.');
});
cmd('poll', 'Create a poll', P.ManageMessages, [{ n: 'question', t: 'str', d: 'Question', req: true }, { n: 'options', t: 'text', d: 'Separate with |', req: true }], async c => {
  const answers = c.get('options').split('|').map(s => s.trim()).filter(Boolean);
  if (answers.length < 2 || answers.length > 10) fail('Give 2-10 options separated by |');
  await c.channel.send({ poll: { question: { text: cut(c.get('question'), 300) }, answers: answers.map(a => ({ text: cut(a, 55) })), duration: 24, allowMultiselect: false } });
  return c.reply('Poll created (24 hours).');
});
cmd('remind', 'Set a reminder', null, [{ n: 'duration', t: 'dur', d: 'e.g. 30m, 2d', req: true }, { n: 'message', t: 'text', d: 'What', req: true }], c => {
  const ms = duration(c.get('duration'));
  if (!ms) fail('Duration must be like 30m, 2h or 1d.');
  addJob('remind', Date.now() + ms, { user: c.user.id, channel: c.channel.id, text: cut(c.get('message'), 1000) });
  return c.reply(`I will remind you ${ts(Date.now() + ms, 'R')}.`);
});

const HELP = {
  Moderation: ['ban', 'unban', 'kick', 'timeout', 'removetimeout', 'mute', 'unmute', 'warn', 'warnings', 'clearwarnings', 'purge', 'slowmode', 'lock', 'unlock', 'deafen', 'undeafen', 'nickname'],
  'Server Management': ['role', 'unrole', 'embed', 'say', 'sayembed', 'announce', 'poll', 'voiceset', 'voicejoin', 'voiceleave'],
  'AQW Verification': ['verification-panel', 'verifypanel', 'aqwsearch'], 'AQW Tickets': ['aqwticket-panel'], 'Server Support Tickets': ['serverticket-panel'],
  Giveaways: ['giveaway'], Utility: ['userinfo', 'serverinfo', 'serverstats', 'membercount', 'avatar', 'banner', 'botinfo', 'remind', 'help'],
  Administration: ['adminpanel', 'prefix', 'activity'],
};
cmd('help', 'Help menu', null, [], c => c.reply({ embeds: [emb('Help', `Pick a category. Slash commands or prefix \`${cfg('prefix')}\`.`)], components: [select('help:cat', 'Category', Object.keys(HELP))] }), { public: true });

/* ───────────────────────── Embed builder ───────────────────────── */
const drafts = new Map(); // builder sessions (temporary by design), keyed by user id
function buildEmbed(d) {
  const e = new EmbedBuilder().setColor(d.color ?? COLOR);
  if (d.title) e.setTitle(d.title);
  if (d.description) e.setDescription(d.description);
  if (d.author) e.setAuthor({ name: d.author, iconURL: d.authorIcon || undefined });
  if (d.image) e.setImage(d.image);
  if (d.thumbnail) e.setThumbnail(d.thumbnail);
  if (d.footer) e.setFooter({ text: d.footer, iconURL: d.footerIcon || undefined });
  if (d.timestamp) e.setTimestamp();
  if (d.fields.length) e.addFields(d.fields);
  return e;
}
const linkRows = d => d.links.length ? [row(...d.links.map(l => new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(l.label).setURL(l.url)))] : [];
const embedLength = d => [d.title, d.description, d.author, d.footer, ...d.fields.flatMap(f => [f.name, f.value])].reduce((n, s) => n + (s?.length || 0), 0);
const hasContent = d => d.title || d.description || d.author || d.image || d.thumbnail || d.footer || d.fields.length;
const builderView = d => ({
  content: `**Embed builder** • ${d.fields.length}/25 fields • ${d.links.length}/3 links • timestamp ${d.timestamp ? 'on' : 'off'}`,
  embeds: [hasContent(d) ? buildEmbed(d) : emb(null, '*Empty embed. Use the menu below.*')],
  components: [select('eb:act', 'Edit embed', ['Edit Title', 'Edit Description', 'Edit Author', 'Edit Color', 'Add Field', 'Remove Last Field', 'Edit Image', 'Edit Thumbnail', 'Add Links', 'Edit Footer', 'Toggle Timestamp', 'Preview', 'Publish', 'Cancel']), ...linkRows(d)],
});
cmd('embed', 'Interactive embed builder', 'admin', [], c => {
  const d = { fields: [], links: [] };
  drafts.set(c.user.id, d);
  return c.reply(builderView(d));
});

/* ───────────────────────── Giveaways ───────────────────────── */
const gwCount = id => one('SELECT COUNT(*) n FROM entries WHERE giveaway=?', id).n;
function gwView(g, winners) {
  const e = emb(`🎉 ${g.prize}`, g.ended ? 'Giveaway ended.' : `Ends ${ts(g.ends, 'R')}`, [['Winners', g.winners], ['Participants', gwCount(g.id)], ['Host', `<@${g.host}>`],
    ['Requirements', [g.role && `Role <@&${g.role}>`, g.account_days && `Account ${g.account_days}+ days`, g.member_days && `Member ${g.member_days}+ days`].filter(Boolean).join('\n') || 'None', false]]).setFooter({ text: `Giveaway ID ${g.id}` });
  if (winners) e.addFields({ name: 'Result', value: winners });
  return { embeds: [e], components: [row(btn(`gw:join:${g.id}`, 'Join Giveaway', ButtonStyle.Success).setDisabled(!!g.ended))] };
}
async function drawGiveaway(guild, id, reroll = false) {
  return locked(`gw${id}`, async () => {
    const g = one('SELECT * FROM giveaways WHERE id=?', id);
    if (!g) fail('Giveaway not found.');
    if (reroll ? !g.ended : g.ended) fail(reroll ? 'That giveaway has not ended.' : 'That giveaway already ended.');
    const pool = [];
    for (const { user } of all('SELECT user FROM entries WHERE giveaway=?', id)) {
      const m = guild.members.cache.get(user);
      if (m && (!g.role || m.roles.cache.has(g.role))) pool.push(user);
    }
    const win = [];
    while (pool.length && win.length < g.winners) win.push(pool.splice(require('node:crypto').randomInt(pool.length), 1)[0]);
    run('UPDATE giveaways SET ended=1 WHERE id=?', id);
    g.ended = 1;
    const text = win.length ? win.map(u => `<@${u}>`).join(', ') : 'No valid entries.';
    const ch = await chan(g.channel);
    const msg = await ch?.messages.fetch(g.message).catch(() => null);
    await msg?.edit(gwView(g, text)).catch(() => {});
    await ch?.send({ content: `${reroll ? 'Reroll' : 'Winner(s)'} for **${g.prize}**: ${text}`, allowedMentions: { users: win } }).catch(() => {});
    await log('log.giveaway', reroll ? 'Giveaway rerolled' : 'Giveaway ended', `#${id} ${g.prize}\n${text}`);
  });
}
const idOpt = { n: 'id', t: 'int', d: 'Giveaway ID', req: true };
cmd('giveaway', 'Manage giveaways', 'giveaway', [], async c => {
  if (c.sub === 'list') return c.reply({ embeds: [emb('Active giveaways', all('SELECT * FROM giveaways WHERE ended=0').map(g => `**#${g.id}** ${g.prize} in <#${g.channel}>, ends ${ts(g.ends, 'R')}, ${gwCount(g.id)} entries`).join('\n') || 'None.')] });
  if (c.sub === 'end' || c.sub === 'reroll') { await drawGiveaway(c.guild, c.get('id'), c.sub === 'reroll'); return c.reply('Done.'); }
  const ms = duration(c.get('duration')), winners = c.get('winners');
  if (!ms || ms < 10000) fail('Duration must be like 10m, 2h or 3d.');
  if (winners < 1 || winners > 20) fail('Winners must be 1-20.');
  const g = { channel: c.channel.id, host: c.user.id, prize: cut(c.get('prize'), 200), winners, ends: Date.now() + ms, role: c.get('required_role')?.id || null,
    account_days: c.get('account_days') || 0, member_days: c.get('member_days') || 0, ended: 0 };
  g.id = Number(run('INSERT INTO giveaways(channel,host,prize,winners,ends,role,account_days,member_days) VALUES(?,?,?,?,?,?,?,?)', g.channel, g.host, g.prize, g.winners, g.ends, g.role, g.account_days, g.member_days).lastInsertRowid);
  const msg = await c.channel.send(gwView(g)).catch(e => { run('DELETE FROM giveaways WHERE id=?', g.id); throw e; });
  run('UPDATE giveaways SET message=? WHERE id=?', msg.id, g.id);
  await log('log.giveaway', 'Giveaway started', `#${g.id} ${g.prize} by ${c.user}`);
  return c.reply(`Giveaway #${g.id} started.`);
}, { subs: {
  start: ['Start a giveaway', [{ n: 'prize', t: 'str', d: 'Prize', req: true }, { n: 'duration', t: 'dur', d: 'e.g. 1d', req: true }, { n: 'winners', t: 'int', d: 'Winners', req: true, min: 1, max: 20 },
    { n: 'required_role', t: 'role', d: 'Required role' }, { n: 'account_days', t: 'int', d: 'Minimum account age (days)', min: 0 }, { n: 'member_days', t: 'int', d: 'Minimum membership (days)', min: 0 }]],
  end: ['End early', [idOpt]], reroll: ['Reroll winners', [idOpt]], list: ['List active giveaways', []],
} });

/* ───────────────────────── AQW verification ───────────────────────── */
const charUrl = ign => `https://account.aq.com/CharPage?id=${encodeURIComponent(ign)}`;
const ignKey = s => String(s).trim().replace(/\s+/g, ' ').toLowerCase();
const decode = s => s.replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
  .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
let aqwQueue = Promise.resolve();
function lookupCharacter(ign) { // one request at a time, 3s apart
  const job = aqwQueue.then(async () => {
    try {
      const res = await fetch(charUrl(ign), { headers: { 'User-Agent': 'AQW-Community-Discord-Bot/1.0 (member verification)' }, signal: AbortSignal.timeout(10000) });
      if (!res.ok) return { error: `Character page returned HTTP ${res.status}` };
      const html = await res.text();
      const h1 = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
      const name = h1 && decode(h1[1].replace(/<[^>]+>/g, '')).trim();
      const text = html.replace(/<[^>]+>/g, ' ');
      if (/wandering in the Void|is currently Locked/i.test(text)) return { error: 'That character is inactive or locked' };
      if (!name || !/Level\s*:/i.test(text)) return { error: 'No character found on the page (not found, unavailable, or page layout changed)' };
      return { name };
    } catch (e) { return { error: `Could not reach the character page (${e.name})` }; }
  });
  aqwQueue = job.then(() => new Promise(r => setTimeout(r, 3000)));
  return job;
}
const getV = user => one('SELECT * FROM verifications WHERE user=?', user);
const duplicateOf = (key, user) => one("SELECT * FROM verifications WHERE ign_key=? AND user<>? AND status IN ('verified','pending','info')", key, user);
const cooldowns = new Map();
async function approve(guild, userId, method, by) {
  const m = await guild.members.fetch(userId).catch(() => null);
  if (!m) fail('That member is no longer in the server.');
  const verified = guild.roles.cache.get(cfg('verify.verified'));
  if (!verified?.editable) fail('The Verified role is missing or above my role. Ask an administrator to fix it.');
  await m.roles.add(verified);
  if (cfg('verify.unverified')) await m.roles.remove(cfg('verify.unverified')).catch(() => {});
  await giveAutoroles(m);
  run("UPDATE verifications SET status='verified', method=?, date=?, reason=NULL WHERE user=?", method, Date.now(), userId);
  await log('log.verify', 'Member verified', `<@${userId}> • ${getV(userId).ign} • ${method}${by ? ` • by ${by}` : ''}`);
  return m;
}
const reviewButtons = id => row(btn(`vf:approve:${id}`, 'Approve', ButtonStyle.Success), btn(`vf:reject:${id}`, 'Reject', ButtonStyle.Danger), btn(`vf:ask:${id}`, 'Request More Information'));
function application(v) {
  return emb('AQW verification application', null, [['Discord user', `${v.username} (<@${v.user}>)`], ['User ID', v.user], ['Submitted IGN', v.ign],
    ['Character page', charUrl(v.ign), false], ['Failure reason', v.failure, false], ['Submitted', ts(v.date)], ...(v.info ? [['Additional information', v.info, false]] : [])]);
}
async function submitIgn(i) {
  const ign = i.fields.getTextInputValue('ign').trim().replace(/\s+/g, ' ');
  if (!/^[\w .'\-!?]{1,30}$/u.test(ign)) fail('That does not look like a valid AQW IGN.');
  await i.deferReply({ flags: EPH });
  return locked(`vf${i.user.id}`, async () => {
    const old = getV(i.user.id);
    if (old?.status === 'verified') { await approve(i.guild, i.user.id, old.method); return i.editReply(`You are already verified as **${old.ign}**.`); }
    if (old && ['pending', 'info'].includes(old.status)) fail('Your application is already awaiting review.');
    if (Date.now() - (cooldowns.get(i.user.id) || 0) < 60000) fail('Please wait a minute before trying again.');
    cooldowns.set(i.user.id, Date.now());
    const res = await lookupCharacter(ign);
    let failure = res.error || (ignKey(res.name) !== ignKey(ign) ? `Name mismatch: page shows "${res.name}"` : null);
    if (!failure && duplicateOf(ignKey(ign), i.user.id)) failure = 'This IGN is already registered or pending for another Discord account';
    if (!failure && old?.status === 'rejected') failure = 'Previously rejected by an administrator';
    run(`INSERT OR REPLACE INTO verifications(user,username,ign,ign_key,status,method,date,failure,reason,info) VALUES(?,?,?,?,'pending',NULL,?,?,NULL,NULL)`,
      i.user.id, i.user.tag, ign, ignKey(ign), Date.now(), failure);
    if (!failure) {
      await approve(i.guild, i.user.id, 'Automatic');
      return i.editReply({ embeds: [emb('Verification successful', `Character found: **${res.name}**. Welcome!`)] });
    }
    const sent = await send(cfg('verify.review'), { embeds: [application(getV(i.user.id))], components: [reviewButtons(i.user.id)] });
    if (!sent) { run('DELETE FROM verifications WHERE user=?', i.user.id); fail('Automatic verification failed and no review channel is set up. Please contact an administrator.'); }
    await log('log.verify', 'Manual review needed', `${i.user} • ${ign}\n${failure}`);
    return i.editReply(`I could not verify automatically: ${failure}.\nYour application was sent to the administrators.`);
  });
}
async function notifyApplicant(guild, userId, text, components = []) {
  const u = await client.users.fetch(userId).catch(() => null);
  if (u && await dm(u, { content: `**${guild.name}:** ${text}`, components })) return;
  await send(cfg('verify.channel'), { content: `<@${userId}> ${text}`, components, allowedMentions: { users: [userId] } });
}
function recordView(userId) {
  const v = getV(userId);
  if (!v) return { content: 'No verification record for that member.', embeds: [], components: [] };
  return { content: '', embeds: [emb('Verification record', null, [['Submitted IGN', v.ign], ['Discord account', `${v.username} (<@${v.user}>)`], ['Date', ts(v.date)], ['Method', v.method || '-'], ['Status', v.status]])],
    components: [row(btn(`vf:recheck:${userId}`, 'Recheck Character', ButtonStyle.Primary), btn(`vf:approve:${userId}`, 'Manually Approve', ButtonStyle.Success), btn(`vf:reject:${userId}`, 'Manually Reject', ButtonStyle.Danger))] };
}
function searchRecords(q) {
  const id = q.match(/\d{15,22}/)?.[0], like = `%${q.replace(/[%_]/g, '')}%`;
  const list = id ? all('SELECT * FROM verifications WHERE user=?', id) : all('SELECT * FROM verifications WHERE ign LIKE ? OR username LIKE ? LIMIT 15', like, like);
  return emb('Verification search', list.map(v => `**${v.ign}** • <@${v.user}> (${v.username}) • ${v.status} • ${v.method || '-'} • ${ts(v.date, 'd')}`).join('\n') || 'No records.');
}
cmd('aqwsearch', 'Search verification records', 'admin', [{ n: 'query', t: 'text', d: 'IGN, username or Discord ID', req: true }], c => c.reply({ embeds: [searchRecords(c.get('query'))] }), { slashOnly: true });
const verifyDashboard = () => ({ embeds: [emb('AQW Verification Dashboard', 'Choose an option.')], components: [select('vp:act', 'Option', ['Pending Verification', 'Verified Members', 'Rejected Applications', 'Search AQW IGN', 'Search Discord Member', 'View Verification Information', 'Recheck Character', 'Manually Approve', 'Manually Reject'])] });
cmd('verifypanel', 'Verification dashboard', 'admin', [], c => c.reply(verifyDashboard()), { slashOnly: true });
const verifyPanelMessage = () => ({ embeds: [emb('Verify your AQW character', 'Click below and enter your AQW IGN to unlock the server.')], components: [row(btn('vf:start', 'Verify AQW Character', ButtonStyle.Primary))] });
cmd('verification-panel', 'Publish the verification panel', 'admin', [], async c => {
  const ch = await chan(cfg('verify.channel')) || c.channel;
  await ch.send(verifyPanelMessage());
  return c.reply(`Panel published in ${ch}.`);
});
async function lockdownChannel(ch) {
  const unverified = cfg('verify.unverified');
  if (!unverified || !ch.permissionOverwrites || ch.isThread?.()) return;
  const open = ch.id === cfg('verify.channel');
  await ch.permissionOverwrites.edit(unverified, open ? { ViewChannel: true, ReadMessageHistory: true, SendMessages: false } : { ViewChannel: false }, { reason: 'Verification gate' }).catch(e => console.error('lockdown:', ch.name, e.message));
}

/* ───────────────────────── Tickets (two independent systems) ───────────────────────── */
const AQW_CATS = {
  'Ultra Dailies': ['Ultra Dage', 'Ultra Nulgath', 'Ultra Darkon', 'Ultra Ezrajal', 'Ultra Warden', 'Ultra Engineer', 'Ultra Speaker', 'Ultra Tyndarius', 'Ultra Drago', 'Ultra Alteon', 'Other Ultra Daily'],
  'Ultra Weekly': ['Ultra Tyndarius', 'Ultra Speaker', 'Ultra Drago', 'Ultra Malgor', 'Ultra Darkon', 'Other Ultra Weekly'],
  'Storyline / Quests': ['Main Story', 'Side Quests', 'Chaos Saga', 'Queen of Monsters Saga', 'Malgor Saga', 'Other Quests'],
  Farming: ['Void Highlord', 'Legion Revenant', 'ArchFiend', 'Hollowborn', 'Nation Farming', 'Legion Farming', 'Miscellaneous Farming'],
  'Class Farming': ['Reputation Classes', 'Nation Classes', 'Legion Classes', 'Endgame Classes', 'Other Classes'],
  Enhancement: ['Forge Enhancements', 'Awe Enhancements', "Arcana's Concerto", 'Elysium', 'Dauntless', 'Valiance', 'Praxis', 'Ravenous', 'Other Enhancements'],
  Reputation: ['Yokai', 'Arcangrove', 'Mythsong', 'Good', 'Evil', 'Chaos', 'Other Reputation'],
  'Gold Farming': ['Daily Gold', 'Weekly Gold', 'Boss Gold', 'Quest Gold'],
  'Experience Farming': ['Leveling', 'Daily EXP', 'Boss EXP', 'Quest EXP'],
  'Item Assistance': ['Rare Items', 'Limited-Time Items', 'Merge Shop Items', 'Quest Rewards', 'Cosmetic Items'],
  'Boss Assistance': ['Story Bosses', 'Farming Bosses', 'Challenge Bosses', 'Other Bosses'],
  'DoomKnight / Endgame': ['DoomKnight', 'Endgame Farming', 'Endgame Enhancements', 'Other Endgame Assistance'],
  'Other AQW Assistance': ['General AQW Questions', 'Character Assistance', 'Other Requests'],
};
const SRV_CATS = {
  'General Questions': ['Server Information', 'Rules Clarification', 'Community Questions', 'Other Questions'],
  'Report a Member': ['Harassment', 'Spam', 'Inappropriate Behavior', 'Rule Violation', 'Other Reports'],
  'Staff Complaint': ['Moderator Complaint', 'Administrator Complaint', 'Staff Misconduct', 'Other Staff Concerns'],
  Partnership: ['Server Partnership', 'Community Collaboration', 'Advertising Inquiry'],
  'Server Appeal': ['Ban Appeal', 'Timeout Appeal', 'Warning Appeal', 'Other Appeals'],
  'Role Request': ['Member Role', 'Special Role', 'Event Role', 'Other Role Requests'],
  'Technical Support': ['Bot Issues', 'Server Permissions', 'Channel Access', 'Discord Issues', 'Other Technical Problems'],
  Suggestions: ['Server Improvement', 'New Features', 'Events', 'Other Suggestions'],
  'Account Issues': ['Verification Problems', 'Account Access', 'Username Issues', 'Other Account Concerns'],
  'Other Concerns': ['General Support', 'Private Concern', 'Other Requests'],
};
const TYPES = {
  aqw: { name: 'AQW Support', code: 'AQW', table: 'aqw_tickets', scripts: 'aqw_transcripts', cats: AQW_CATS,
    fields: [{ id: 'ign', label: 'AQW IGN', max: 30 }, { id: 'server', label: 'AQW server (Artix, Yorumi...)', max: 30 }, { id: 'description', label: 'Request description', long: true },
      { id: 'schedule', label: 'Preferred assistance schedule' }, { id: 'party', label: 'Party size (optional)', req: false, max: 10 }] },
  srv: { name: 'Server Support', code: 'SRV', table: 'srv_tickets', scripts: 'srv_transcripts', cats: SRV_CATS,
    fields: [{ id: 'username', label: 'Discord username', max: 40 }, { id: 'description', label: 'Description of the concern', long: true }, { id: 'support', label: 'Supporting information (optional)', long: true, req: false }] },
};
const ticketPanel = k => ({ embeds: [emb(`${TYPES[k].name} Tickets`, cfg(`${k}.panel`))], components: [select(`tp:main:${k}`, 'Choose a category', Object.keys(TYPES[k].cats))] });
for (const [name, k] of [['aqwticket-panel', 'aqw'], ['serverticket-panel', 'srv']]) {
  cmd(name, `Publish the ${TYPES[k].name} ticket panel`, 'admin', [], async c => { await c.channel.send(ticketPanel(k)); return c.reply('Panel published.'); });
}
const tname = (k, num) => `${TYPES[k].code}-${String(num).padStart(3, '0')}`;
const ticketByNum = (k, num) => one(`SELECT * FROM ${TYPES[k].table} WHERE num=?`, num);
const ticketLog = (k, action, t, actor, files) => log(`${k}.log`, `${tname(k, t.num)}: ${action}`, null, [['Creator', `<@${t.user}>`], ['By', `${actor}`], ['Category', `${t.cat} / ${t.sub}`, false]], files);
const ticketButtons = (k, num) => {
  const b = (a, label, style) => btn(`tk:${k}:${a}:${num}`, label, style);
  return [row(b('claim', 'Claim Ticket', ButtonStyle.Success), b('unclaim', 'Unclaim Ticket'), b('add', 'Add Member'), b('remove', 'Remove Member')),
    row(b('close', 'Close Ticket', ButtonStyle.Danger), b('reopen', 'Reopen Ticket', ButtonStyle.Primary), b('delete', 'Delete Ticket', ButtonStyle.Danger), b('transcript', 'Transcript'))];
};
async function createTicket(i, k, ci, si) {
  const T = TYPES[k], cat = Object.keys(T.cats)[ci], sub = T.cats[cat]?.[si];
  if (!sub) fail('That option no longer exists.');
  await i.deferReply({ flags: EPH });
  return locked(`new:${k}:${i.user.id}`, async () => {
    const open = one(`SELECT COUNT(*) n FROM ${T.table} WHERE user=? AND cat=? AND status<>'deleted' AND status<>'closed'`, i.user.id, cat).n;
    if (open >= cfg(`${k}.limit`)) fail('You already have the maximum number of open tickets in this category.');
    const data = Object.fromEntries(T.fields.map(f => [f.id, i.fields.getTextInputValue(f.id).trim()]));
    const num = (cfg(`${k}.counter`) || 0) + 1;
    setCfg(`${k}.counter`, num);
    const roles = (cfg(`${k}.roles`) || []).filter(id => i.guild.roles.cache.has(id));
    const see = [P.ViewChannel, P.SendMessages, P.ReadMessageHistory];
    const parent = i.guild.channels.cache.get(cfg(`${k}.category`));
    const ch = await i.guild.channels.create({
      name: tname(k, num).toLowerCase(), type: ChannelType.GuildText, parent: parent?.id,
      permissionOverwrites: [
        { id: i.guild.id, deny: [P.ViewChannel] },
        { id: i.user.id, allow: cfg(`${k}.files`) ? [...see, P.AttachFiles, P.EmbedLinks] : see, deny: cfg(`${k}.files`) ? [] : [P.AttachFiles] },
        { id: client.user.id, allow: [...see, P.AttachFiles, P.EmbedLinks, P.ManageChannels] },
        ...roles.map(id => ({ id, allow: [...see, P.AttachFiles] })),
      ],
    });
    run(`INSERT INTO ${T.table}(num,channel,user,cat,sub,data,claimed,status,created) VALUES(?,?,?,?,?,?,NULL,'open',?)`, num, ch.id, i.user.id, cat, sub, JSON.stringify(data), Date.now());
    await ch.send({
      content: `${i.user} ${roles.map(r => `<@&${r}>`).join(' ')}`, allowedMentions: { users: [i.user.id], roles },
      embeds: [emb(`Ticket ${tname(k, num)}`, cfg(`${k}.message`), [['Main category', cat], ['Subcategory', sub], ['Ticket creator', `${i.user}`], ...T.fields.map(f => [f.label.replace(' (optional)', ''), data[f.id] || '-', !f.long])])],
      components: ticketButtons(k, num),
    });
    await ticketLog(k, 'Created', ticketByNum(k, num), i.user);
    return i.editReply(`Your ticket is ready: ${ch}`);
  });
}
async function transcript(k, t, channel) {
  const msgs = [];
  for (let before; msgs.length < 5000;) {
    const batch = await channel.messages.fetch({ limit: 100, before });
    msgs.push(...batch.values());
    if (batch.size < 100) break;
    before = batch.last().id;
  }
  const text = `${tname(k, t.num)} | ${t.cat} / ${t.sub} | creator ${t.user}\n\n` + msgs.reverse().map(m => [
    `[${m.createdAt.toISOString()}] ${m.author.tag}: ${m.content}`,
    ...m.embeds.map(e => `  [embed] ${e.title || ''} ${e.description || ''} ${e.fields.map(f => `${f.name}: ${f.value}`).join(' | ')}`),
    ...m.attachments.map(a => `  [file] ${a.url}`)].join('\n')).join('\n');
  run(`INSERT INTO ${TYPES[k].scripts}(num,content,at) VALUES(?,?,?)`, t.num, text, Date.now());
  const file = () => new AttachmentBuilder(Buffer.from(text), { name: `${tname(k, t.num)}.txt` });
  await send(cfg(`${k}.transcript`), { content: `Transcript ${tname(k, t.num)} (creator <@${t.user}>)`, files: [file()] });
  return file();
}
async function ticketAction(i, k, action, num) {
  const T = TYPES[k], t = ticketByNum(k, num);
  if (!t || t.status === 'deleted' || t.channel !== i.channelId) fail('This ticket record is not available.');
  const staff = isAdmin(i.member) || hasRole(i.member, `${k}.roles`);
  if (!staff && !(action === 'close' && i.user.id === t.user && cfg(`${k}.creatorClose`))) fail('Only the support team can do that.');
  if (action === 'add' || action === 'remove') return i.reply({ flags: EPH, content: `Choose a member to ${action}.`, components: [userPick(`tk:${k}:do${action}:${num}`, 'Member')] });
  if (action === 'doadd' || action === 'doremove') {
    const id = i.values[0];
    if (id === t.user || id === client.user.id) fail('That member cannot be changed.');
    if (action === 'doadd') await i.channel.permissionOverwrites.edit(id, { ViewChannel: true, SendMessages: true, ReadMessageHistory: true });
    else await i.channel.permissionOverwrites.delete(id);
    await ticketLog(k, `${action === 'doadd' ? 'Added' : 'Removed'} <@${id}>`, t, i.user);
    return i.update({ content: 'Done.', components: [] });
  }
  if (action === 'delete') return i.reply({ flags: EPH, content: 'Delete this ticket permanently? A transcript is saved first.', components: [row(btn(`tk:${k}:confirm:${num}`, 'Confirm delete', ButtonStyle.Danger))] });
  await i.deferReply({ flags: EPH });
  return locked(`tk:${k}:${num}`, async () => {
    const t = ticketByNum(k, num); // re-read inside the lock so two clicks cannot overwrite each other
    if (t.status === 'deleted') fail('This ticket was already deleted.');
    if (action === 'claim') {
      if (t.claimed) fail(`Already claimed by <@${t.claimed}>.`);
      run(`UPDATE ${T.table} SET claimed=? WHERE num=?`, i.user.id, num);
      await i.channel.send(`${i.user} claimed this ticket.`);
    } else if (action === 'unclaim') {
      if (!t.claimed) fail('This ticket is not claimed.');
      if (t.claimed !== i.user.id && !isAdmin(i.member)) fail('Only the claimer or an admin can unclaim.');
      run(`UPDATE ${T.table} SET claimed=NULL WHERE num=?`, num);
      await i.channel.send('This ticket is unclaimed.');
    } else if (action === 'close' || action === 'reopen') {
      const closing = action === 'close';
      if ((t.status === 'closed') === closing) fail(`Ticket is already ${closing ? 'closed' : 'open'}.`);
      if (!closing && one(`SELECT COUNT(*) n FROM ${T.table} WHERE user=? AND cat=? AND status='open'`, t.user, t.cat).n >= cfg(`${k}.limit`)) fail('The creator is at the open ticket limit for this category.');
      await i.channel.permissionOverwrites.edit(t.user, { SendMessages: !closing, ViewChannel: true });
      run(`UPDATE ${T.table} SET status=? WHERE num=?`, closing ? 'closed' : 'open', num);
      await i.channel.send(`Ticket ${closing ? 'closed' : 'reopened'} by ${i.user}.`);
      if (closing) {
        const u = await client.users.fetch(t.user).catch(() => null);
        if (u) await dm(u, `Your ticket ${tname(k, num)} in **${i.guild.name}** was closed.`);
      }
    } else if (action === 'transcript') {
      const file = await transcript(k, t, i.channel);
      await ticketLog(k, 'Transcript generated', t, i.user);
      return i.editReply({ content: 'Transcript saved.', files: [file] });
    } else if (action === 'confirm') {
      await transcript(k, t, i.channel);
      run(`UPDATE ${T.table} SET status='deleted' WHERE num=?`, num);
      await ticketLog(k, 'Deleted', t, i.user);
      await i.editReply('Deleting...');
      return i.channel.delete();
    } else fail('Unknown action.');
    await ticketLog(k, action, t, i.user);
    return i.editReply('Done.');
  });
}

/* ───────────────────────── Admin panel ───────────────────────── */
function showValue(s) {
  const v = cfg(s.key);
  if (v === null || v === '' || (Array.isArray(v) && !v.length)) return '*not set*';
  if (s.type === 'roles') return v.map(id => `<@&${id}>`).join(' ');
  if (s.type === 'role') return `<@&${v}>`;
  if (['channel', 'voice', 'category'].includes(s.type)) return `<#${v}>`;
  if (s.type === 'bool') return v ? 'Yes' : 'No';
  return cut(v, 80);
}
const sectionMenu = () => select('adm:sec', 'Dashboard section', Object.entries(SECTIONS).map(([value, [label]]) => ({ label, value })));
async function sectionView(guild, id) {
  const [title, list] = SECTIONS[id];
  const components = [sectionMenu()];
  if (list.length > 0) components.push(select(`adm:set:${id}`, 'Change a setting', list.map(s => ({ label: s.label.slice(0, 100), value: s.key }))));
  const extra = { verify: [btn('adm:do:vpublish', 'Publish verify panel', ButtonStyle.Primary), btn('adm:do:lockdown', 'Apply channel lockdown', ButtonStyle.Danger), btn('adm:do:dashboard', 'Records dashboard')],
    aqw: [btn('adm:do:aqwpanel', 'Publish panel here', ButtonStyle.Primary)], srv: [btn('adm:do:srvpanel', 'Publish panel here', ButtonStyle.Primary)], role: [btn('adm:do:roles', 'Open role panel', ButtonStyle.Primary)] }[id];
  if (extra) components.push(row(...extra));
  const embed = id === 'stats' ? await statsEmbed(guild) : emb(title, list.map(s => `**${s.label}:** ${showValue(s)}`).join('\n'));
  return { embeds: [embed], components };
}
cmd('adminpanel', 'Administrator dashboard', 'admin', [], c => c.reply({ embeds: [emb('Administrator Dashboard', 'Choose a section.')], components: [sectionMenu()] }), { slashOnly: true });
function saveSetting(s, value) {
  const p = s.key.split('.')[0];
  if (p === 'aqw' || p === 'srv') { // the two ticket systems may never share roles or channels
    const other = p === 'aqw' ? 'srv' : 'aqw';
    if (s.type === 'roles' && (value || []).some(r => (cfg(`${other}.roles`) || []).includes(r))) fail('AQW and server ticket systems cannot share support roles.');
    if (['channel', 'category'].includes(s.type) && value && [cfg(`${other}.category`), cfg(`${other}.log`), cfg(`${other}.transcript`)].includes(value)) fail('That channel is already used by the other ticket system.');
  }
  if (value !== null) {
    if (s.type === 'int') { value = Number(value); if (!Number.isInteger(value) || value < s.min || value > s.max) fail(`Enter a number from ${s.min} to ${s.max}.`); }
    if (s.type === 'url' && value && !(s.key === 'activity.url' ? isStreamUrl(value) : isUrl(value))) fail('Invalid URL.');
    if (s.type === 'color' && value && parseColor(value) === null) fail('Use #RRGGBB.');
    if (s.key === 'prefix' && (!value || /\s|^\/|^<|^@/.test(value))) fail('Invalid prefix.');
    if (s.key.endsWith('.format') && value && !value.includes('{count}')) fail('The format must include {count}.');
  }
  setCfg(s.key, value);
  if (s.key.startsWith('activity.')) applyPresence();
}
async function adminComponent(i, [, act, id]) {
  if (!isAdmin(i.member)) fail('Administrators only.');
  if (act === 'sec') return i.update(await sectionView(i.guild, i.values[0]));
  const section = Object.keys(SECTIONS).find(k => SECTIONS[k][1].some(s => s.key === id));
  if (act === 'set') {
    const s = SETTINGS.get(i.values[0]);
    if (s.type === 'bool') { saveSetting(s, !cfg(s.key)); return i.update(await sectionView(i.guild, id)); }
    if (['text', 'long', 'int', 'url', 'color'].includes(s.type)) return i.showModal(modal(`adm:mod:${s.key}`, s.label, [{ id: 'v', label: 'Value (empty = default)', long: s.type === 'long', req: false, value: cfg(s.key), max: s.max && s.type === 'text' ? s.max : s.type === 'long' ? 2000 : 200 }]));
    const vid = `adm:val:${s.key}`;
    const picker = s.type === 'choice' ? select(vid, s.label, s.choices) : s.type === 'role' ? rolePick(vid, s.label) : s.type === 'roles' ? rolePick(vid, s.label, 10)
      : chanPick(vid, s.label, s.type === 'voice' ? [ChannelType.GuildVoice] : s.type === 'category' ? [ChannelType.GuildCategory] : undefined);
    return i.update({ embeds: [emb(s.label, `Current: ${showValue(s)}`)], components: [sectionMenu(), picker, row(btn(`adm:clr:${s.key}`, 'Clear'))] });
  }
  if (act === 'val' || act === 'clr' || act === 'mod') {
    const s = SETTINGS.get(id);
    let value = null;
    if (act === 'val') value = s.type === 'roles' ? i.values : i.values[0];
    if (act === 'mod') value = i.fields.getTextInputValue('v').trim() || null;
    if (value && ['role', 'roles'].includes(s.type) && ['autoroles', 'verify.verified', 'verify.unverified', 'mod.muteRole'].includes(s.key)) {
      for (const r of [].concat(value)) canRole(i.member, i.guild.roles.cache.get(r));
    }
    saveSetting(s, value);
    return i.update(await sectionView(i.guild, section));
  }
  if (act === 'do') {
    if (id === 'dashboard') return i.reply({ flags: EPH, ...verifyDashboard() });
    if (id === 'roles') return i.reply({ flags: EPH, ...rolePanel() });
    await i.deferReply({ flags: EPH });
    if (id === 'aqwpanel' || id === 'srvpanel') { await i.channel.send(ticketPanel(id.slice(0, 3))); return i.editReply('Panel published.'); }
    if (!cfg('verify.unverified') || !cfg('verify.channel')) fail('Set the Unverified role and verification channel first.');
    if (id === 'vpublish') { await (await chan(cfg('verify.channel'))).send(verifyPanelMessage()); return i.editReply('Panel published.'); }
    for (const ch of i.guild.channels.cache.values()) await lockdownChannel(ch);
    return i.editReply('Unverified members can now only see the verification channel. (Roles with Administrator bypass this.)');
  }
}

/* ───────────────────────── Component and modal router ───────────────────────── */
const PERM_CHOICES = ['ViewChannel', 'SendMessages', 'EmbedLinks', 'AttachFiles', 'ReadMessageHistory', 'AddReactions', 'Connect', 'Speak', 'ChangeNickname', 'ManageNicknames',
  'ManageMessages', 'ManageChannels', 'ManageRoles', 'KickMembers', 'BanMembers', 'ModerateMembers', 'MuteMembers', 'DeafenMembers', 'MoveMembers', 'ViewAuditLog', 'MentionEveryone', 'CreateInstantInvite'];
const handlers = {
  help: i => i.update({ embeds: [emb(i.values[0], HELP[i.values[0]].map(n => `**/${n}** - ${COMMANDS.get(n).desc}`).join('\n'))] }),
  adm: adminComponent,

  tp: async (i, [, step, k, ci, si]) => {
    const T = TYPES[k];
    if (step === 'main') {
      const idx = Object.keys(T.cats).indexOf(i.values[0]);
      await i.reply({ flags: EPH, content: `**${i.values[0]}**`, components: [select(`tp:sub:${k}:${idx}`, 'Choose a subcategory', T.cats[i.values[0]].map((s, n) => ({ label: s, value: String(n) })))] });
      return i.message.edit({ components: ticketPanel(k).components }).catch(() => {});
    }
    if (step === 'sub') {
      const fields = T.fields.map(f => f.id === 'username' ? { ...f, value: i.user.username } : f);
      return i.showModal(modal(`tp:modal:${k}:${ci}:${i.values[0]}`, `${T.name} request`, fields));
    }
    if (step === 'modal') return createTicket(i, k, Number(ci), Number(si));
  },
  tk: (i, [, k, action, num]) => ticketAction(i, k, action, Number(num)),

  gw: async (i, [, , id]) => {
    const g = one('SELECT * FROM giveaways WHERE id=?', Number(id));
    if (!g || g.ended || g.ends <= Date.now()) fail('This giveaway has ended.');
    const age = ms => (Date.now() - ms) / UNIT.d;
    if (g.role && !i.member.roles.cache.has(g.role)) fail('You do not have the required role.');
    if (age(i.user.createdTimestamp) < g.account_days) fail(`Your account must be at least ${g.account_days} days old.`);
    if (age(i.member.joinedTimestamp) < g.member_days) fail(`You must be a member for at least ${g.member_days} days.`);
    if (!run('INSERT OR IGNORE INTO entries(giveaway,user) VALUES(?,?)', g.id, i.user.id).changes) fail('You already joined.');
    await i.update(gwView(g));
    return i.followUp({ flags: EPH, content: 'You joined the giveaway. Good luck!' });
  },

  vf: async (i, [, action, userId]) => {
    if (action === 'start') return i.showModal(modal('vf:ign', 'Verify AQW Character', [{ id: 'ign', label: 'Your AQW IGN', max: 30 }]));
    if (action === 'ign') return submitIgn(i);
    if (action === 'reply' || action === 'replied') { // applicant side (works in DM)
      const v = getV(i.user.id);
      if (!v || v.status !== 'info') fail('No information request is waiting for you.');
      if (action === 'reply') return i.showModal(modal('vf:replied', 'Additional information', [{ id: 'info', label: 'Your answer', long: true }]));
      run("UPDATE verifications SET status='pending', info=? WHERE user=?", i.fields.getTextInputValue('info'), i.user.id);
      await send(cfg('verify.review'), { embeds: [application(getV(i.user.id))], components: [reviewButtons(i.user.id)] });
      return i.reply({ flags: EPH, content: 'Sent to the administrators.' });
    }
    if (!i.inCachedGuild() || !isAdmin(i.member)) fail('Administrators only.');
    const v = getV(userId);
    if (!v) fail('Record not found.');
    if (action === 'reject') return i.showModal(modal(`vf:rejected:${userId}`, 'Reject application', [{ id: 'reason', label: 'Rejection reason', long: true }]));
    if (action === 'ask') return i.showModal(modal(`vf:asked:${userId}`, 'Request more information', [{ id: 'q', label: 'What do you need?', long: true }]));
    await i.deferReply({ flags: EPH });
    return locked(`vf${userId}`, async () => {
      if (action === 'recheck') {
        const res = await lookupCharacter(v.ign);
        return i.editReply(res.error || (ignKey(res.name) === v.ign_key ? `Character found and name matches: **${res.name}**` : `Name mismatch: page shows **${res.name}**`));
      }
      if (action === 'approve') { // an administrator approving also authorizes a duplicate IGN
        if (getV(userId)?.status === 'verified') fail('Already verified.');
        const dup = duplicateOf(v.ign_key, userId);
        await approve(i.guild, userId, dup ? 'Manual (duplicate authorized)' : 'Manual', i.user.tag);
        await notifyApplicant(i.guild, userId, 'Your verification was approved.');
        await i.message.edit({ components: [] }).catch(() => {});
        return i.editReply(dup ? `Approved. Note: this IGN is also registered to <@${dup.user}>.` : 'Approved.');
      }
    });
  },

  vp: async (i, [, act]) => {
    if (!isAdmin(i.member)) fail('Administrators only.');
    if (act === 'act') {
      const choice = i.values[0];
      const status = { 'Pending Verification': "'pending','info'", 'Verified Members': "'verified'", 'Rejected Applications': "'rejected'" }[choice];
      if (status) {
        const list = all(`SELECT * FROM verifications WHERE status IN (${status}) ORDER BY date DESC LIMIT 25`);
        return i.update({ embeds: [emb(choice, list.map(v => `**${v.ign}** • <@${v.user}> • ${ts(v.date, 'd')}${v.reason ? ` • ${cut(v.reason, 60)}` : ''}`).join('\n') || 'None.')], components: verifyDashboard().components });
      }
      if (choice === 'Search AQW IGN') return i.showModal(modal('vp:search', 'Search', [{ id: 'q', label: 'AQW IGN' }]));
      return i.update({ embeds: [emb(choice, 'Select a member.')], components: [...verifyDashboard().components, userPick('vp:user', 'Member')] });
    }
    if (act === 'search') return i.reply({ flags: EPH, embeds: [searchRecords(i.fields.getTextInputValue('q'))] });
    if (act === 'user') return i.reply({ flags: EPH, ...recordView(i.values[0]) });
  },

  eb: async (i, [, act, what]) => {
    if (!isAdmin(i.member)) fail('Administrators only.');
    const d = drafts.get(i.user.id);
    if (!d) fail('This builder session expired. Run /embed again.');
    const F = (id, label, more = {}) => ({ id, label, req: false, ...more });
    if (act === 'act') {
      const c = i.values[0];
      const forms = {
        'Edit Title': ['title', [F('title', 'Title', { max: 256, value: d.title })]],
        'Edit Description': ['desc', [F('description', 'Description', { long: true, max: 4000, value: d.description })]],
        'Edit Author': ['author', [F('author', 'Author name', { max: 256, value: d.author }), F('authorIcon', 'Author icon URL', { max: 500, value: d.authorIcon })]],
        'Edit Color': ['color', [F('color', 'Color (#RRGGBB)', { max: 7 })]],
        'Add Field': ['field', [{ id: 'name', label: 'Field name', max: 256 }, { id: 'value', label: 'Field value', long: true, max: 1024 }, F('inline', 'Inline? yes/no', { max: 3 })]],
        'Edit Image': ['image', [F('image', 'Image URL', { max: 500, value: d.image })]],
        'Edit Thumbnail': ['thumb', [F('thumbnail', 'Thumbnail URL', { max: 500, value: d.thumbnail })]],
        'Add Links': ['links', [0, 1, 2].map(n => F(`l${n}`, `Link ${n + 1}: Label | URL`, { max: 500, value: d.links[n] && `${d.links[n].label} | ${d.links[n].url}` }))],
        'Edit Footer': ['footer', [F('footer', 'Footer text', { long: true, max: 2048, value: d.footer }), F('footerIcon', 'Footer icon URL', { max: 500, value: d.footerIcon })]],
      };
      if (forms[c]) return i.showModal(modal(`eb:save:${forms[c][0]}`, c, forms[c][1]));
      if (c === 'Cancel') { drafts.delete(i.user.id); return i.update({ content: 'Cancelled.', embeds: [], components: [] }); }
      if (c === 'Toggle Timestamp') d.timestamp = !d.timestamp;
      if (c === 'Remove Last Field') d.fields.pop();
      if (c === 'Preview' || c === 'Publish') {
        if (!hasContent(d)) fail('The embed is empty.');
        if (c === 'Preview') return i.reply({ flags: EPH, embeds: [buildEmbed(d)], components: linkRows(d) });
        return i.reply({ flags: EPH, content: 'Publish to which channel?', components: [chanPick('eb:publish', 'Channel')] });
      }
      return i.update(builderView(d));
    }
    if (act === 'publish') {
      const ch = sendable(i, await i.guild.channels.fetch(i.values[0]));
      await ch.send({ embeds: [buildEmbed(d)], components: linkRows(d) });
      return i.update({ content: `Published in ${ch}.`, components: [] });
    }
    const get = id => i.fields.getTextInputValue(id).trim();
    const url = id => { const v = get(id); if (v && !isUrl(v)) fail('Invalid URL.'); return v; };
    const n = structuredClone(d);
    if (what === 'title') n.title = get('title');
    if (what === 'desc') n.description = get('description');
    if (what === 'author') { n.author = get('author'); n.authorIcon = url('authorIcon'); }
    if (what === 'color') { n.color = parseColor(get('color')); if (get('color') && n.color === null) fail('Use #RRGGBB.'); }
    if (what === 'field') { if (n.fields.length >= 25) fail('Maximum 25 fields.'); if (!get('name') || !get('value')) fail('Name and value are required.'); n.fields.push({ name: get('name'), value: get('value'), inline: /^y/i.test(get('inline')) }); }
    if (what === 'image') n.image = url('image');
    if (what === 'thumb') n.thumbnail = url('thumbnail');
    if (what === 'footer') { n.footer = get('footer'); n.footerIcon = url('footerIcon'); }
    if (what === 'links') n.links = [0, 1, 2].map(x => get(`l${x}`)).filter(Boolean).map(line => {
      const [label, u] = line.split('|').map(s => s.trim());
      if (!label || !u || !isUrl(u) || label.length > 80 || u.length > 512) fail('Each link must be: Label | https://...');
      return { label, url: u };
    });
    if (embedLength(n) > 6000) fail('Embeds are limited to 6000 characters in total.');
    drafts.set(i.user.id, n);
    return i.update(builderView(n));
  },

  rp: async (i, [, step, action, roleId]) => {
    if (!i.member.permissions.has(P.ManageRoles)) fail('You need Manage Roles.');
    const role = roleId && i.guild.roles.cache.get(roleId);
    const yes = v => /^y/i.test(v.trim());
    const form = r => [{ id: 'name', label: 'Role name', value: r?.name }, { id: 'color', label: 'Color (#RRGGBB)', req: false, max: 7, value: r?.hexColor },
      { id: 'hoist', label: 'Show separately? yes/no', value: r?.hoist ? 'yes' : 'no', max: 3 }, { id: 'mention', label: 'Mentionable? yes/no', value: r?.mentionable ? 'yes' : 'no', max: 3 }];
    if (step === 'act') {
      const a = i.values[0];
      if (a === 'Create Role') return i.showModal(modal('rp:save:create', a, form()));
      return i.reply({ flags: EPH, content: `${a}: pick a role.`, components: [rolePick(`rp:pick:${a}`, 'Role')] });
    }
    if (step === 'pick') {
      const r = i.guild.roles.cache.get(i.values[0]);
      if (action === 'View Role Information') return i.update({ content: '', embeds: [roleInfo(r)], components: [] });
      if (action === 'View Members With Role') return i.update({ content: '', embeds: [emb(r.name, r.members.map(String).join(' ') || 'No members.')], components: [] });
      canRole(i.member, r);
      if (action === 'Delete Role') return i.update({ content: `Delete ${r}?`, components: [row(btn(`rp:del:x:${r.id}`, 'Confirm', ButtonStyle.Danger))] });
      if (action === 'Assign Role' || action === 'Remove Role') return i.update({ content: `Member for ${r}:`, components: [userPick(`rp:user:${action === 'Assign Role' ? 'add' : 'remove'}:${r.id}`, 'Member')] });
      if (action === 'Edit Role') return i.showModal(modal(`rp:save:edit:${r.id}`, action, form(r)));
      if (action === 'Change Role Color') return i.showModal(modal(`rp:save:color:${r.id}`, action, [{ id: 'color', label: 'Color (#RRGGBB)', max: 7 }]));
      const opts = PERM_CHOICES.map(p => ({ label: p, value: p, default: r.permissions.has(P[p]) }));
      return i.update({ content: `Permissions for ${r} (selection replaces these):`, components: [row(new StringSelectMenuBuilder().setCustomId(`rp:perms:x:${r.id}`).setMinValues(0).setMaxValues(opts.length).addOptions(opts))] });
    }
    if (step === 'save' && action === 'create') {
      const color = parseColor(i.fields.getTextInputValue('color'));
      const r = await i.guild.roles.create({ name: i.fields.getTextInputValue('name'), colors: color === null ? undefined : { primaryColor: color }, hoist: yes(i.fields.getTextInputValue('hoist')), mentionable: yes(i.fields.getTextInputValue('mention')), permissions: [] });
      return i.reply({ flags: EPH, content: `Created ${r}.` });
    }
    canRole(i.member, role);
    if (step === 'del') { await role.delete(); return i.update({ content: 'Deleted.', components: [] }); }
    if (step === 'user') {
      const m = await i.guild.members.fetch(i.values[0]);
      if (m.id !== i.user.id) canAct(i.member, m);
      await m.roles[action](role);
      return i.update({ content: `Updated ${m}.`, components: [] });
    }
    if (step === 'perms') {
      const missing = i.values.filter(p => !i.member.permissions.has(P[p]) || !i.guild.members.me.permissions.has(P[p]));
      if (missing.length) fail(`You or I lack: ${missing.join(', ')}`);
      await role.setPermissions(i.values.map(p => P[p]));
      return i.update({ content: `Permissions of ${role} updated.`, components: [] });
    }
    const colorText = i.fields.getTextInputValue('color'), color = parseColor(colorText);
    if (colorText && color === null) fail('Use #RRGGBB.');
    const edit = color === null ? {} : { colors: { primaryColor: color } };
    if (action === 'edit') Object.assign(edit, { name: i.fields.getTextInputValue('name'), hoist: yes(i.fields.getTextInputValue('hoist')), mentionable: yes(i.fields.getTextInputValue('mention')) });
    await role.edit(edit);
    return i.reply({ flags: EPH, content: `Updated ${role}.` });
  },
};
// Modal-only branches that share a prefix with buttons
const baseVf = handlers.vf;
handlers.vf = async (i, parts) => {
  const [, action, userId] = parts;
  if (action !== 'rejected' && action !== 'asked') return baseVf(i, parts);
  if (!isAdmin(i.member)) fail('Administrators only.');
  await i.deferReply({ flags: EPH });
  return locked(`vf${userId}`, async () => {
    if (!getV(userId)) fail('Record not found.');
    if (action === 'rejected') {
      const reason = i.fields.getTextInputValue('reason');
      run("UPDATE verifications SET status='rejected', method='Manual', reason=?, date=? WHERE user=?", reason, Date.now(), userId);
      const m = await i.guild.members.fetch(userId).catch(() => null);
      if (m) {
        if (cfg('verify.verified')) await m.roles.remove(cfg('verify.verified')).catch(() => {});
        if (cfg('verify.unverified')) await m.roles.add(cfg('verify.unverified')).catch(() => {});
      }
      await notifyApplicant(i.guild, userId, `Your verification was rejected: ${reason}`);
      await log('log.verify', 'Application rejected', `<@${userId}> by ${i.user}\n${reason}`);
    } else {
      run("UPDATE verifications SET status='info' WHERE user=?", userId);
      await notifyApplicant(i.guild, userId, `An administrator needs more information: ${i.fields.getTextInputValue('q')}`, [row(btn('vf:reply', 'Provide information', ButtonStyle.Primary))]);
    }
    await i.message?.edit({ components: [] }).catch(() => {});
    return i.editReply('Done.');
  });
};

/* ───────────────────────── Command execution (slash + prefix) ───────────────────────── */
function authorize(c, member) {
  if (!c.perm) return true;
  if (isAdmin(member)) return true;
  if (c.perm === 'admin') return false;
  if (c.perm === 'say') return hasRole(member, 'say.roles');
  if (c.perm === 'giveaway') return hasRole(member, 'giveaway.roles') || member.permissions.has(P.ManageGuild);
  return member.permissions.has(c.perm);
}
const OPT_METHOD = { user: 'addUserOption', channel: 'addChannelOption', role: 'addRoleOption', int: 'addIntegerOption', bool: 'addBooleanOption' };
function addOptions(builder, opts) {
  // Discord requires required options to come first
  for (const o of [...opts].sort((a, b) => !!b.req - !!a.req)) {
    builder[OPT_METHOD[o.t] || 'addStringOption'](x => {
      x.setName(o.n).setDescription(o.d).setRequired(!!o.req);
      if (o.choices) x.addChoices(...o.choices.map(v => ({ name: v, value: v })));
      if (o.min !== undefined) x.setMinValue(o.min);
      if (o.max !== undefined) x.setMaxValue(o.max);
      return x;
    });
  }
}
const slashData = [...COMMANDS.values()].map(c => {
  const b = new SlashCommandBuilder().setName(c.name).setDescription(c.desc.slice(0, 100));
  if (c.subs) for (const [n, [d, opts]] of Object.entries(c.subs)) b.addSubcommand(s => { s.setName(n).setDescription(d); addOptions(s, opts); return s; });
  else addOptions(b, c.opts);
  return b.toJSON();
});
async function slashCommand(i) {
  const c = COMMANDS.get(i.commandName);
  if (!c) return;
  if (!authorize(c, i.member)) fail('You do not have permission to use this command.');
  await i.deferReply(c.public ? {} : { flags: EPH });
  const sub = c.subs ? i.options.getSubcommand() : null;
  const opts = sub ? c.subs[sub][1] : c.opts;
  const values = {};
  for (const o of opts) {
    const get = { user: 'getUser', channel: 'getChannel', role: 'getRole', int: 'getInteger', bool: 'getBoolean' }[o.t] || 'getString';
    values[o.n] = i.options[get](o.n);
  }
  return c.fn({ guild: i.guild, channel: i.channel, member: i.member, user: i.user, sub, get: n => values[n], invocationId: undefined,
    reply: p => i.editReply(typeof p === 'string' ? { content: p } : p) });
}
async function parseArgs(message, opts, text) {
  const values = {};
  let rest = text.trim();
  const take = () => { const m = rest.match(/^(?:"([^"]*)"|(\S+))\s*/); return m ? { v: m[1] ?? m[2], len: m[0].length } : null; };
  for (const o of opts) {
    if (!rest) { if (o.req) fail(`Missing: ${o.n}`); continue; }
    if (o.t === 'text') { values[o.n] = rest; rest = ''; continue; }
    const tok = take();
    const id = tok.v.match(/\d{15,22}/)?.[0];
    let v = null;
    if (o.t === 'user') v = id && await client.users.fetch(id).catch(() => null);
    else if (o.t === 'role') v = id && message.guild.roles.cache.get(id);
    else if (o.t === 'channel') v = id && message.guild.channels.cache.get(id);
    else if (o.t === 'int') v = /^\d+$/.test(tok.v) ? Number(tok.v) : null;
    else if (o.t === 'bool') v = /^(yes|true)$/i.test(tok.v) ? true : /^(no|false)$/i.test(tok.v) ? false : null;
    else if (o.t === 'dur') v = duration(tok.v) ? tok.v : null;
    else if (o.t === 'url') v = isUrl(tok.v) ? tok.v : null;
    else if (o.t === 'color') v = /^#[0-9a-f]{6}$/i.test(tok.v) ? tok.v : null;
    else v = o.choices ? o.choices.find(x => x.toLowerCase() === tok.v.toLowerCase()) ?? null : tok.v;
    if (v === null || v === undefined) { if (o.req) fail(`Invalid ${o.n}: ${cut(tok.v, 50)}`); continue; }
    values[o.n] = v;
    rest = rest.slice(tok.len);
  }
  return values;
}
client.on(Events.MessageCreate, async message => {
  if (message.author.bot || message.guildId !== GUILD_ID) return;
  const prefix = cfg('prefix');
  if (!message.content.startsWith(prefix)) return;
  const m = message.content.slice(prefix.length).match(/^(\S+)\s*([\s\S]*)$/);
  const c = m && COMMANDS.get(m[1].toLowerCase());
  if (!c) return;
  try {
    if (c.slashOnly) fail(`Use /${c.name} (it shows private information).`);
    const member = message.member || await message.guild.members.fetch(message.author.id);
    if (!authorize(c, member)) fail('You do not have permission to use this command.');
    let args = m[2], sub = null, opts = c.opts;
    if (c.subs) {
      sub = args.split(/\s+/)[0]?.toLowerCase();
      if (!Object.hasOwn(c.subs, sub)) fail(`Usage: ${prefix}${c.name} <${Object.keys(c.subs).join('|')}>`);
      args = args.slice(sub.length); opts = c.subs[sub][1];
    }
    const values = await parseArgs(message, opts, args);
    await c.fn({ guild: message.guild, channel: message.channel, member, user: message.author, sub, get: n => values[n] ?? null, invocationId: message.id,
      reply: p => message.channel.send(typeof p === 'string' ? { content: p } : p) });
  } catch (e) {
    if (!(e instanceof UserError)) console.error(e);
    await message.reply(e instanceof UserError ? e.message : 'Something went wrong. Check my permissions and role position.').catch(() => {});
  }
});
client.on(Events.InteractionCreate, async i => {
  try {
    if (i.guildId && i.guildId !== GUILD_ID) return;
    if (i.isChatInputCommand()) return await slashCommand(i);
    if (i.isMessageComponent() || i.isModalSubmit()) {
      const parts = i.customId.split(':');
      if (!i.guildId) { // DM: only the applicant information flow
        if (parts[0] !== 'vf' || !['reply', 'replied'].includes(parts[1])) return;
      }
      if (Object.hasOwn(handlers, parts[0])) return await handlers[parts[0]](i, parts);
    }
  } catch (e) {
    if (e.code === 10062) return; // interaction expired
    if (!(e instanceof UserError)) console.error(e);
    const content = e instanceof UserError ? e.message : 'Something went wrong. Check my permissions and role position.';
    const reply = i.deferred && !i.replied ? i.editReply({ content }) : i.replied ? i.followUp({ content, flags: EPH }) : i.reply({ content, flags: EPH });
    await reply.catch(() => {});
  }
});

/* ───────────────────────── Server events ───────────────────────── */
const fill = (text, m) => String(text).replaceAll('{user}', `${m}`).replaceAll('{username}', m.user?.username || 'Someone').replaceAll('{server}', m.guild.name)
  .replaceAll('{count}', m.guild.memberCount).replaceAll('{boosts}', m.guild.premiumSubscriptionCount || 0);
async function announceMember(kind, m) {
  if (!cfg(`${kind}.channel`)) return;
  const e = emb(fill(cfg(`${kind}.title`), m), fill(cfg(`${kind}.message`), m), [['Username', m.user.username], ['Member count', m.guild.memberCount]])
    .setThumbnail(m.user.displayAvatarURL()).setColor(parseColor(cfg(`${kind}.color`)) ?? COLOR);
  if (cfg(`${kind}.image`)) e.setImage(cfg(`${kind}.image`));
  await send(cfg(`${kind}.channel`), { content: kind === 'leave' ? undefined : `${m}`, embeds: [e], allowedMentions: { users: [m.id] } });
}
async function giveAutoroles(m) {
  const roles = (cfg('autoroles') || []).filter(id => m.guild.roles.cache.get(id)?.editable);
  if (roles.length) await m.roles.add(roles).catch(e => console.error('autorole:', e.message));
}
const mine = x => x.guild?.id === GUILD_ID;
client.on(Events.GuildMemberAdd, async m => {
  if (!mine(m)) return;
  await log('log.join', 'Member joined', `${m} (${m.user.tag})`, [['Account created', ts(m.user.createdTimestamp, 'R')]]);
  const mute = one('SELECT * FROM mutes WHERE user=?', m.id);
  if (mute && (!mute.until || mute.until > Date.now())) await m.roles.add(await muteRole(m.guild)).catch(() => {});
  if (!m.user.bot && cfg('verify.enabled') && cfg('verify.unverified')) {
    if (getV(m.id)?.status === 'verified') await approve(m.guild, m.id, getV(m.id).method).catch(e => console.error(e.message));
    else {
      await m.roles.add(cfg('verify.unverified')).catch(e => console.error('unverified role:', e.message));
      const sent = await send(cfg('verify.channel'), { content: `${m} welcome! Verify below to access the server.`, ...verifyPanelMessage(), allowedMentions: { users: [m.id] } });
      if (sent) setTimeout(() => sent.delete().catch(() => {}), 10 * 60000);
    }
  } else await giveAutoroles(m);
  await announceMember('welcome', m);
  await updateCounters(m.guild);
});
client.on(Events.GuildMemberRemove, async m => {
  if (!mine(m) || !m.user) return;
  await log('log.leave', 'Member left', `${m.user.tag} (${m.id})`);
  run("DELETE FROM verifications WHERE user=? AND status IN ('pending','info')", m.id);
  await announceMember('leave', m);
  await updateCounters(m.guild);
});
client.on(Events.GuildMemberUpdate, async (before, after) => {
  if (!mine(after) || before.partial) return;
  if (!before.premiumSinceTimestamp && after.premiumSinceTimestamp) {
    await announceMember('boost', after);
    await log('log.boost', 'Server boosted', `${after} • ${after.guild.premiumSubscriptionCount} boosts`);
  }
  const added = after.roles.cache.filter(r => !before.roles.cache.has(r.id)), removed = before.roles.cache.filter(r => !after.roles.cache.has(r.id));
  if (added.size || removed.size) await log('log.role', 'Member roles updated', `${after}`, [['Added', added.map(String).join(' ')], ['Removed', removed.map(String).join(' ')]]);
});
const inTicket = id => one('SELECT 1 x FROM aqw_tickets WHERE channel=? UNION SELECT 1 FROM srv_tickets WHERE channel=?', id, id);
const privateChannel = id => inTicket(id) || id === cfg('verify.review');
client.on(Events.MessageDelete, async m => {
  if (!mine(m) || m.author?.bot || privateChannel(m.channelId)) return;
  await log('log.msgdel', 'Message deleted', `<#${m.channelId}> • ${m.author || 'Unknown author (not cached)'}`, [['Content', m.content || '(not cached or no text)', false]]);
});
client.on(Events.MessageUpdate, async (a, b) => {
  if (!mine(b) || b.author?.bot || privateChannel(b.channelId) || a.partial || a.content === b.content) return;
  await log('log.msgedit', 'Message edited', `<#${b.channelId}> • ${b.author} • [jump](${b.url})`, [['Before', a.content, false], ['After', b.content, false]]);
});
client.on(Events.GuildRoleCreate, r => mine(r) && log('log.role', 'Role created', `${r} (${r.name})`));
client.on(Events.GuildRoleDelete, r => mine(r) && log('log.role', 'Role deleted', r.name));
client.on(Events.GuildRoleUpdate, (a, b) => {
  if (mine(b) && (a.name !== b.name || a.hexColor !== b.hexColor || a.permissions.bitfield !== b.permissions.bitfield)) log('log.role', 'Role updated', `${b}`, [['Name', `${a.name} → ${b.name}`], ['Color', `${a.hexColor} → ${b.hexColor}`]]);
});
client.on(Events.ChannelCreate, async c => {
  if (!mine(c)) return;
  const muted = cfg('mod.muteRole');
  if (muted && c.permissionOverwrites) await c.permissionOverwrites.edit(muted, MUTE_DENY).catch(() => {});
  if (cfg('verify.enabled') && !c.name.match(/^(aqw|srv)-\d+$/)) await lockdownChannel(c);
  await log('log.channel', 'Channel created', `${c} (${c.name})`);
});
client.on(Events.ChannelDelete, async c => {
  if (!mine(c)) return;
  run("UPDATE aqw_tickets SET status='deleted' WHERE channel=?", c.id);
  run("UPDATE srv_tickets SET status='deleted' WHERE channel=?", c.id);
  await log('log.channel', 'Channel deleted', c.name);
});
client.on(Events.ChannelUpdate, (a, b) => {
  if (mine(b) && (a.name !== b.name || a.parentId !== b.parentId) && !['counter.total', 'counter.humans', 'counter.bots'].some(k => cfg(k) === b.id)) {
    log('log.channel', 'Channel updated', `${b}`, [['Name', `${a.name} → ${b.name}`]]);
  }
});

/* ───────────────────────── Scheduler and startup ───────────────────────── */
let ticking = false;
async function tick(guild) {
  if (ticking) return;
  ticking = true;
  try {
    for (const j of all('SELECT * FROM jobs WHERE at<=?', Date.now())) {
      const d = JSON.parse(j.data);
      try {
        if (j.type === 'unban') await guild.members.unban(d.user, 'Temporary ban expired');
        if (j.type === 'unmute') {
          run('DELETE FROM mutes WHERE user=?', d.user);
          const m = await guild.members.fetch(d.user).catch(() => null);
          if (m && cfg('mod.muteRole')) await m.roles.remove(cfg('mod.muteRole'));
        }
        if (j.type === 'remind') await send(d.channel, { content: `<@${d.user}> reminder: ${d.text}`, allowedMentions: { users: [d.user] } });
      } catch (e) { console.error('job:', j.type, e.message); }
      run('DELETE FROM jobs WHERE id=?', j.id);
    }
    for (const g of all('SELECT id FROM giveaways WHERE ended=0 AND ends<=?', Date.now())) await drawGiveaway(guild, g.id).catch(e => console.error('giveaway:', e.message));
    await updateCounters(guild);
    const conn = voice.getVoiceConnection(guild.id);
    if (cfg('voice.on') && !conn) await joinVoice(guild).catch(e => console.error('voice:', e.message));
  } finally { ticking = false; }
}
client.once(Events.ClientReady, async () => {
  const guild = await client.guilds.fetch(GUILD_ID);
  await guild.channels.fetch();
  await guild.roles.fetch();
  await guild.members.fetch();
  await guild.commands.set(slashData);
  applyPresence();
  await tick(guild);
  setInterval(() => tick(guild).catch(console.error), 10000);
  console.log(`Ready as ${client.user.tag} (${slashData.length} commands)`);
});
client.on(Events.Error, e => console.error(e));
process.on('unhandledRejection', e => console.error('Unhandled:', e));

if (!process.env.DISCORD_TOKEN || !GUILD_ID) { console.error('Set DISCORD_TOKEN and GUILD_ID in your environment.'); process.exit(1); }

// --- HTTP SERVER FOR KEEP-ALIVE ---
http.createServer((req, res) => {
  res.write('Bot is alive!');
  res.end();
}).listen(process.env.PORT || 3000);

client.login(process.env.DISCORD_TOKEN);
