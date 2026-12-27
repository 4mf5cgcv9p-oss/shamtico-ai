const express = require('express');
const fs = require('fs');
const path = require('path');

let makeWASocket, useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion, Browsers;
try {
  const baileys = require('@whiskeysockets/baileys');
  makeWASocket = baileys.default;
  useMultiFileAuthState = baileys.useMultiFileAuthState;
  DisconnectReason = baileys.DisconnectReason;
  fetchLatestBaileysVersion = baileys.fetchLatestBaileysVersion;
  Browsers = baileys.Browsers;
} catch (e) {
  const baileys = require('@adiwajshing/baileys');
  makeWASocket = baileys.default;
  useMultiFileAuthState = baileys.useMultiFileAuthState;
  DisconnectReason = baileys.DisconnectReason;
  fetchLatestBaileysVersion = baileys.fetchLatestBaileysVersion;
  Browsers = baileys.Browsers;
}

let logger;
try {
  logger = require('pino')({ level: 'silent' });
} catch (e) {
  const noop = () => {};
  logger = { level: 'silent', trace: noop, debug: noop, info: noop, warn: noop, error: noop, fatal: noop, child: () => logger };
}

const app = express();
const PORT = process.env.PORT || 10000;
const PHONE = (process.env.PHONE_NUMBER || process.env.WHATSAPP_NUMBER || process.env.BOT_NUMBER || process.env.NUMBER || process.env.PHONE || '').replace(/\D/g, '');
const API_KEY = process.env.OPENROUTER_API_KEY || '';
const PAIR_CODE = 'SHAM2026';
let status = 'starting';

app.get('/', (req, res) => {
  res.send('<h2>Shamtico AI</h2><p>Status: ' + status + '</p><p>الربط كود: ' + PAIR_CODE + '</p>');
});
app.listen(PORT, () => console.log('Server on port ' + PORT));

function findAuthFolder() {
  const candidates = ['auth_info_baileys', 'auth', 'session', 'sessions', 'baileys_auth', '.auth'];
  for (const folder of candidates) {
    if (fs.existsSync(path.join(__dirname, folder, 'creds.json'))) return folder;
  }
  return 'auth_info_baileys';
}

function getText(message) {
  if (!message) return '';
  const m = message.ephemeralMessage?.message
    || message.viewOnceMessage?.message
    || message.viewOnceMessageV2?.message
    || message.documentWithCaptionMessage?.message
    || message;
  return m.conversation
    || m.extendedTextMessage?.text
    || m.imageMessage?.caption
    || m.videoMessage?.caption
    || m.documentMessage?.caption
    || m.buttonsResponseMessage?.selectedDisplayText
    || m.listResponseMessage?.title
    || m.templateButtonReplyMessage?.selectedDisplayText
    || '';
}

async function askAI(text) {
  const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Authorization': 'Bearer ' + API_KEY,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      model: 'openrouter/free',
      messages: [
        { role: 'system', content: 'أنت مساعد ذكي اسمه شامتيكو. رد بنفس لغة المستخدم، بشكل واضح ومختصر ومفيد.' },
        { role: 'user', content: text }
      ]
    })
  });
  const data = await response.json();
  console.log('AI STATUS:', response.status);
  if (!response.ok) {
    console.log('AI ERROR:', JSON.stringify(data));
    throw new Error('AI request failed: ' + response.status);
  }
  return data.choices?.[0]?.message?.content || 'ما وصلني رد، جرّب مرة تانية.';
}

async function startBot() {
  const authFolder = findAuthFolder();
  console.log('AUTH FOLDER:', authFolder);
  const { state, saveCreds } = await useMultiFileAuthState(authFolder);
  let version;
  try {
    const latest = await fetchLatestBaileysVersion();
    version = latest.version;
  } catch (e) {
    console.log('VERSION CHECK FAILED, USING DEFAULT');
  }

  const sock = makeWASocket({
    version,
    auth: state,
    logger,
    browser: Browsers ? Browsers.macOS('Chrome') : ['Mac OS', 'Chrome', '14.4.1'],
    printQRInTerminal: false,
    syncFullHistory: false,
    markOnlineOnConnect: true
  });

  sock.ev.on('creds.update', saveCreds);

  if (!sock.authState.creds.registered) {
    if (PHONE) {
      setTimeout(async () => {
        try {
          const code = await sock.requestPairingCode(PHONE, PAIR_CODE);
          status = 'pairing code: ' + code;
          console.log('PAIRING CODE:', code);
        } catch (e) {
          console.log('PAIRING ERROR:', e.message);
        }
      }, 3000);
    } else {
      console.log('PHONE NUMBER ENV IS MISSING');
    }
  }

  sock.ev.on('connection.update', (update) => {
    const { connection, lastDisconnect } = update;
    if (connection === 'open') {
      status = 'connected';
      console.log('CONNECTED TO WHATSAPP');
    }
    if (connection === 'close') {
      status = 'disconnected';
      const code = lastDisconnect?.error?.output?.statusCode;
      console.log('CLOSE', code);
      if (code !== DisconnectReason.loggedOut) {
        setTimeout(startBot, 5000);
      } else {
        console.log('LOGGED OUT, NEED PAIRING AGAIN');
      }
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;
    for (const msg of messages) {
      try {
        if (!msg.message || msg.key.fromMe) continue;
        const jid = msg.key.remoteJid;
        if (!jid || jid === 'status@broadcast' || jid.endsWith('@newsletter')) continue;
        const text = getText(msg.message).trim();
        console.log('FROM:', jid);
        console.log('TEXT:', text);
        if (!text) continue;
        await sock.sendPresenceUpdate('composing', jid);
        const reply = await askAI(text);
        await sock.sendMessage(jid, { text: reply }, { quoted: msg });
        console.log('REPLIED OK');
      } catch (e) {
        console.log('MESSAGE ERROR:', e.message);
        try {
          await sock.sendMessage(msg.key.remoteJid, { text: 'صار خطأ مؤقت، جرّب بعد شوي.' }, { quoted: msg });
        } catch (err) {}
      }
    }
  });
}

startBot().catch((e) => {
  console.log('START ERROR:', e);
  setTimeout(startBot, 10000);
});
