import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  Browsers
} from '@whiskeysockets/baileys';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

let logger;
try {
  const pino = (await import('pino')).default;
  logger = pino({ level: 'silent' });
} catch {
  const noop = () => {};
  logger = { level: 'silent', trace: noop, debug: noop, info: noop, warn: noop, error: noop, fatal: noop, child: () => logger };
}

const app = express();
const PORT = process.env.PORT || 10000;
const PHONE = (process.env.PHONE_NUMBER || '').replace(/\D/g, '');
const API_KEY = process.env.OPENROUTER_API_KEY || '';
const PAIR_CODE = process.env.PAIR_CODE || 'SHAM2026';
let status = 'starting';

app.disable('x-powered-by');
app.get('/', (req, res) => {
  res.send('<h2>SHAMTICO AI</h2><p>Status: ' + status + '</p>');
});
app.listen(PORT, () => console.log('Server on port ' + PORT));

const memory = new Map();
const lastMessageAt = new Map();
const MODELS = [
  'openrouter/free',
  'meta-llama/llama-3.3-70b-instruct:free',
  'deepseek/deepseek-chat-v3-0324:free'
];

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
    || '';
}

async function askAI(jid, text) {
  const history = memory.get(jid) || [];
  const messages = [
    {
      role: 'system',
      content: 'أنت SHAMTICO AI، مساعد ودود ولطيف. رد بنفس لغة المستخدم وبلهجتو إذا أمكن، بشكل واضح ومختصر ومفيد. كن طبيعي ومرح شوي بدون مبالغة، ولا تكرر إنك ذكاء اصطناعي إلا إذا انسألت.'
    },
    ...history,
    { role: 'user', content: text }
  ];

  let lastError;
  for (const model of MODELS) {
    try {
      const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Authorization': 'Bearer ' + API_KEY,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ model, messages })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(model + ' failed: ' + response.status);
      const reply = data.choices?.[0]?.message?.content?.trim();
      if (!reply) throw new Error(model + ' empty reply');

      history.push({ role: 'user', content: text });
      history.push({ role: 'assistant', content: reply });
      memory.set(jid, history.slice(-10));
      return reply;
    } catch (e) {
      console.log('AI ERROR:', e.message);
      lastError = e;
    }
  }
  throw lastError || new Error('All AI models failed');
}

async function startBot() {
  const authFolder = findAuthFolder();
  const { state, saveCreds } = await useMultiFileAuthState(path.join(__dirname, authFolder));

  let version;
  try {
    version = (await fetchLatestBaileysVersion()).version;
  } catch {
    console.log('VERSION CHECK FAILED');
  }

  const sock = makeWASocket({
    version,
    auth: state,
    logger,
    browser: Browsers.macOS('Chrome'),
    printQRInTerminal: false,
    syncFullHistory: false,
    markOnlineOnConnect: true
  });

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('call', async (calls) => {
    for (const call of calls) {
      if (call.status !== 'offer') continue;
      try {
        await sock.rejectCall(call.id, call.from);
        await sock.sendMessage(call.from, {
          text: 'أهلاً فيك 🌿 أنا SHAMTICO AI، ما بستقبل مكالمات صوتية أو فيديو. اكتبلي هون وبرد عليك فوراً.'
        });
      } catch (e) {
        console.log('CALL REJECT ERROR:', e.message);
      }
    }
  });

  if (!sock.authState.creds.registered && PHONE) {
    setTimeout(async () => {
      try {
        const code = await sock.requestPairingCode(PHONE, PAIR_CODE);
        status = 'waiting for pairing';
        console.log('PAIRING CODE:', code);
      } catch (e) {
        console.log('PAIRING ERROR:', e.message);
      }
    }, 3000);
  }

  sock.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect } = update;
    if (connection === 'open') {
      status = 'connected';
      console.log('CONNECTED TO WHATSAPP');
      try {
        await sock.updateProfileName('SHAMTICO AI');
        await sock.updateProfileStatus('مساعدك الذكي 🌿 اكتبلي أي شي وبساعدك');
      } catch (e) {
        console.log('PROFILE ERROR:', e.message);
      }
    }
    if (connection === 'close') {
      status = 'disconnected';
      const code = lastDisconnect?.error?.output?.statusCode;
      console.log('CLOSE', code);
      if (code !== DisconnectReason.loggedOut) {
        setTimeout(startBot, 5000);
      }
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;

    for (const msg of messages) {
      const jid = msg.key.remoteJid;
      try {
        if (!msg.message || msg.key.fromMe || !jid) continue;
        if (jid === 'status@broadcast' || jid.endsWith('@newsletter') || jid.endsWith('@g.us')) continue;

        const text = getText(msg.message).trim().slice(0, 2000);
        if (!text) {
          await sock.sendMessage(jid, { text: 'وصلتني رسالتك 🌿 اكتبلي سؤالك كتابة وبساعدك.' }, { quoted: msg });
          continue;
        }

        const now = Date.now();
        if (now - (lastMessageAt.get(jid) || 0) < 2000) continue;
        lastMessageAt.set(jid, now);

        if (['مساعدة', '/help', 'help'].includes(text.toLowerCase())) {
          await sock.sendMessage(jid, {
            text: 'أهلاً فيك عند SHAMTICO AI 🌿\n\nاكتبلي أي سؤال وبرد عليك.\nاكتب: امسح\nإذا بدك نبدأ محادثة جديدة.\n\nالمكالمات الصوتية والفيديو غير متاحة، بس الكتابة شغالة دائماً.'
          }, { quoted: msg });
          continue;
        }

        if (['امسح', 'ابدأ من جديد', '/reset'].includes(text.toLowerCase())) {
          memory.delete(jid);
          await sock.sendMessage(jid, { text: 'تمام، نسينا اللي قبل 🌿 شو حابب نحكي هلئ؟' }, { quoted: msg });
          continue;
        }

        await sock.sendPresenceUpdate('composing', jid);
        const reply = await askAI(jid, text);
        await sock.sendMessage(jid, { text: reply }, { quoted: msg });
        await sock.sendPresenceUpdate('paused', jid);
      } catch (e) {
        console.log('MESSAGE ERROR:', e.message);
        try {
          await sock.sendMessage(jid, { text: 'صار ضغط بسيط عليي 😅 جرّب تبعت رسالتك مرة تانية بعد شوي.' }, { quoted: msg });
        } catch {}
      }
    }
  });
}

startBot().catch((e) => console.log('START ERROR:', e));
