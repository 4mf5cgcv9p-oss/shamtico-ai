import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  Browsers,
  downloadMediaMessage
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
const PAIR_CODE = (process.env.PAIR_CODE || '').trim();
let status = 'starting';
let pairingCode = '';

app.disable('x-powered-by');
app.get('/', (req, res) => {
  res.send('<h2>SHAMTICO AI</h2><p>Status: ' + status + '</p>' + (pairingCode ? '<h1>' + pairingCode + '</h1>' : ''));
});
app.listen(PORT, () => console.log('Server on port', PORT));

const TEXT_MODELS = [
  'meta-llama/llama-3.3-70b-instruct:free',
  'deepseek/deepseek-chat-v3-0324:free',
  'qwen/qwen3-235b-a22b:free',
  'openrouter/free'
];

const VISION_MODELS = [
  'qwen/qwen2.5-vl-72b-instruct:free',
  'meta-llama/llama-3.2-11b-vision-instruct:free',
  'openrouter/free'
];

const MEMORY_FILE = path.join(__dirname, 'memory.json');
let memory = new Map();
try {
  if (fs.existsSync(MEMORY_FILE)) {
    memory = new Map(Object.entries(JSON.parse(fs.readFileSync(MEMORY_FILE, 'utf8'))));
    console.log('MEMORY LOADED:', memory.size, 'users');
  }
} catch (e) {
  console.log('MEMORY LOAD ERROR:', e.message);
}

let saveTimer = null;
function saveMemory() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      fs.writeFileSync(MEMORY_FILE, JSON.stringify(Object.fromEntries(memory)));
    } catch (e) {
      console.log('MEMORY SAVE ERROR:', e.message);
    }
  }, 1000);
}

function getUser(jid) {
  if (!memory.has(jid)) memory.set(jid, { history: [], facts: [] });
  const user = memory.get(jid);
  if (!user.history) user.history = [];
  if (!user.facts) user.facts = [];
  return user;
}

function learnFacts(jid, text) {
  const user = getUser(jid);
  const patterns = [
    /(?:اسمي|أنا اسمي|انا اسمي)\s+([^\s.,،!؟?]+(?:\s+[^\s.,،!؟?]+)?)/,
    /(?:عمري)\s+(\d+\s*(?:سنة|سنين|عام)?)/,
    /(?:ساكن|عايش|مقيم)\s+(?:في|بـ|ب)\s*([^\s.,،!؟?]+(?:\s+[^\s.,،!؟?]+)?)/,
    /(?:شغلي|بشتغل|أعمل|اعمل)\s+([^\n.,،!؟?]+)/,
    /(?:بحب|أحب|احب)\s+([^\n.,،!؟?]+)/,
    /(?:تذكر|تذكّر|احفظ|خليك متذكر)\s+(?:إنو|انو|أن|ان)?\s*([^\n]+)/
  ];
  const labels = ['الاسم', 'العمر', 'السكن', 'الشغل', 'بيحب', 'معلومة'];
  let learned = false;
  patterns.forEach((pattern, i) => {
    const match = text.match(pattern);
    if (match && match[1]) {
      const fact = labels[i] + ': ' + match[1].trim();
      if (!user.facts.includes(fact)) {
        user.facts.push(fact);
        learned = true;
      }
    }
  });
  if (user.facts.length > 50) user.facts = user.facts.slice(-50);
  if (learned) saveMemory();
  return learned;
}

const lastMessageAt = new Map();

const SYSTEM = 'أنت SHAMTICO AI، مساعد ذكي ودود. جاوب بلغة المستخدم، غالباً بالعربية وبلهجة قريبة منه إذا كتب بالعامية. كن دقيقاً ومختصراً إلا إذا طلب شرحاً مفصلاً. إذا ما عرفت، قول ما بعرف ولا تخترع. عندك ذاكرة: استخدم معلومات المستخدم المعروفة وسجل المحادثة، وناديه باسمه أحياناً بشكل طبيعي بدون مبالغة، ولا تقول إنك نسيت إذا المعلومة موجودة عندك.';

function unwrap(message) {
  if (!message) return null;
  return message.ephemeralMessage?.message
    || message.viewOnceMessage?.message
    || message.viewOnceMessageV2?.message
    || message.documentWithCaptionMessage?.message
    || message;
}

function getText(message) {
  const m = unwrap(message);
  if (!m) return '';
  return m.conversation
    || m.extendedTextMessage?.text
    || m.imageMessage?.caption
    || m.videoMessage?.caption
    || m.documentMessage?.caption
    || '';
}

async function callPollinations(messages) {
  const response = await fetch('https://text.pollinations.ai/openai', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'openai', messages })
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data?.error?.message || ('HTTP ' + response.status));
  const reply = data.choices?.[0]?.message?.content;
  if (!reply) throw new Error('Empty reply');
  return reply.trim();
}

async function callAI(models, messages) {
  if (!API_KEY) return callPollinations(messages);
  let lastError;
  for (const model of models) {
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
      if (!response.ok) throw new Error(data?.error?.message || ('HTTP ' + response.status));
      const reply = data.choices?.[0]?.message?.content;
      if (!reply) throw new Error('Empty reply');
      return reply.trim();
    } catch (e) {
      lastError = e;
      console.log('AI ERROR:', model, e.message);
    }
  }
  console.log('OPENROUTER FAILED, TRYING POLLINATIONS');
  return callPollinations(messages);
}

async function askAI(jid, text) {
  const user = getUser(jid);
  const factsText = user.facts.length
    ? '\n\nمعلومات معروفة عن هالمستخدم:\n- ' + user.facts.join('\n- ')
    : '';
  const messages = [
    { role: 'system', content: SYSTEM + factsText },
    ...user.history,
    { role: 'user', content: text }
  ];
  const reply = await callAI(TEXT_MODELS, messages);
  user.history.push({ role: 'user', content: text });
  user.history.push({ role: 'assistant', content: reply });
  user.history = user.history.slice(-40);
  saveMemory();
  return reply;
}

async function askVision(base64, question) {
  return callAI(VISION_MODELS, [
    { role: 'system', content: SYSTEM },
    {
      role: 'user',
      content: [
        { type: 'text', text: question || 'اشرح شو في بهالصورة بالتفصيل.' },
        { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,' + base64 } }
      ]
    }
  ]);
}

async function generateImage(prompt) {
  const url = 'https://image.pollinations.ai/prompt/' + encodeURIComponent(prompt)
    + '?width=1024&height=1024&nologo=true&seed=' + Date.now();
  const response = await fetch(url);
  if (!response.ok) throw new Error('Image HTTP ' + response.status);
  return Buffer.from(await response.arrayBuffer());
}

let sock = null;
let starting = false;
let pairingRequested = false;
let reconnectDelay = 5000;

async function requestPairing() {
  if (pairingRequested || !sock || !PHONE || sock.authState.creds.registered) return;
  pairingRequested = true;
  try {
    pairingCode = PAIR_CODE.length === 8
      ? await sock.requestPairingCode(PHONE, PAIR_CODE)
      : await sock.requestPairingCode(PHONE);
    status = 'waiting for pairing';
    console.log('PAIRING CODE:', pairingCode);
  } catch (e) {
    status = 'pairing failed: ' + e.message;
    console.log('PAIRING ERROR:', e.message);
    console.log('STOPPED: will not retry pairing automatically');
  }
}

async function startBot() {
  if (starting) return;
  starting = true;
  try {
    const authFolder = path.join(__dirname, 'auth_info_v2');
    const { state, saveCreds } = await useMultiFileAuthState(authFolder);

    let version;
    try {
      version = (await fetchLatestBaileysVersion()).version;
    } catch (e) {
      console.log('VERSION CHECK FAILED:', e.message);
    }

    sock = makeWASocket({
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
            text: 'أنا SHAMTICO AI 🤖 ما بستقبل مكالمات صوتية أو فيديو، ابعتلي رسالة نصية أو صورة وبساعدك.'
          });
          console.log('CALL REJECTED:', call.from, call.isVideo ? 'video' : 'audio');
        } catch (e) {
          console.log('CALL REJECT ERROR:', e.message);
        }
      }
    });

    if (!sock.authState.creds.registered) {
      if (!PHONE) {
        status = 'missing PHONE_NUMBER';
        console.log('ERROR: PHONE_NUMBER is missing');
      } else {
        status = 'waiting for pairing';
        setTimeout(requestPairing, 3000);
      }
    }

    sock.ev.on('connection.update', async (update) => {
      const { connection, lastDisconnect } = update;
      if (connection === 'open') {
        status = 'connected';
        pairingCode = '';
        reconnectDelay = 5000;
        console.log('CONNECTED TO WHATSAPP');
        try {
          await sock.updateProfileName('SHAMTICO AI');
          await sock.updateProfileStatus('مساعدك الذكي 🤖 ابعت رسالة أو صورة');
        } catch (e) {
          console.log('PROFILE ERROR:', e.message);
        }
      }
      if (connection === 'close') {
        status = 'disconnected';
        const code = lastDisconnect?.error?.output?.statusCode;
        console.log('CLOSE:', code);
        starting = false;
        if (code === DisconnectReason.loggedOut) {
          console.log('LOGGED OUT: delete auth_info_v2 and pair again');
        } else if (!sock.authState.creds.registered) {
          console.log('NOT PAIRED: stopped, will not reconnect or request a new code');
        } else {
          console.log('Reconnecting in', reconnectDelay / 1000, 'seconds');
          setTimeout(startBot, reconnectDelay);
          reconnectDelay = Math.min(reconnectDelay * 2, 300000);
        }
      }
    });

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
      if (type !== 'notify') return;
      for (const msg of messages) {
        try {
          const jid = msg.key.remoteJid;
          if (!jid || msg.key.fromMe || jid === 'status@broadcast') continue;

          const now = Date.now();
          if (now - (lastMessageAt.get(jid) || 0) < 1500) continue;
          lastMessageAt.set(jid, now);

          const inner = unwrap(msg.message);
          const text = getText(msg.message).trim();
          const isImage = !!inner?.imageMessage;

          if (!text && !isImage) continue;

          await sock.sendPresenceUpdate('composing', jid);

          if (['مساعدة', '/help', 'help'].includes(text.toLowerCase())) {
            await sock.sendMessage(jid, {
              text: 'أهلاً فيك عند SHAMTICO AI 🤖\n\n• ابعت أي سؤال وبجاوبك\n• قلّي اسمك ومعلوماتك وبتذكرها\n• ابعت صورة وبشرحلك ياها\n• اكتب: ارسم قطة على القمر\n• ابعت صورة مع كلمة: عدّلها وخليها كرتون\n• اكتب: شو بتتذكر عني؟\n• اكتب: امسح، لتصفير الذاكرة'
            }, { quoted: msg });
            continue;
          }

          if (['امسح', 'ابدأ من جديد', '/reset'].includes(text)) {
            memory.delete(jid);
            saveMemory();
            await sock.sendMessage(jid, { text: 'تم، مسحت ذاكرة محادثتنا وبلشنا من جديد ✅' }, { quoted: msg });
            continue;
          }

          if (/شو بتتذكر عني|شو بتعرف عني|شو متذكر/.test(text)) {
            const user = getUser(jid);
            const reply = user.facts.length
              ? 'اللي متذكرو عنك 🧠\n- ' + user.facts.join('\n- ')
              : 'لسا ما بعرف عنك شي، قلّي اسمك وأي معلومة وبتذكرها 🧠';
            await sock.sendMessage(jid, { text: reply }, { quoted: msg });
            continue;
          }

          if (text) learnFacts(jid, text);

          const drawMatch = text.match(/^(ارسم|ارسملي|صمم|ولّد صورة|ولد صورة|صورة)\s*[:：]?\s+(.+)/s);
          if (drawMatch && !isImage) {
            await sock.sendMessage(jid, { text: 'عم ارسمها... 🎨' }, { quoted: msg });
            const englishPrompt = await askAI(jid, 'حوّل هالوصف لبرومبت صورة بالإنجليزية فقط، بدون أي شرح: ' + drawMatch[2]);
            const image = await generateImage(englishPrompt);
            await sock.sendMessage(jid, { image, caption: 'تفضل 🎨' }, { quoted: msg });
            continue;
          }

          if (isImage) {
            const buffer = await downloadMediaMessage(msg, 'buffer', {}, { logger, reuploadRequest: sock.updateMediaMessage });
            const base64 = buffer.toString('base64');
            const wantsEdit = /^(عدّل|عدل|غيّر|غير|حوّل|حول)/.test(text);

            if (wantsEdit) {
              await sock.sendMessage(jid, { text: 'عم عدّل الصورة... 🎨' }, { quoted: msg });
              const description = await askVision(base64, 'اوصف هالصورة بالإنجليزية بدقة شديدة كأنك عم تكتب برومبت لتوليد نفس الصورة: الأشخاص، الملابس، الخلفية، الألوان، الأسلوب. الوصف فقط.');
              const editedPrompt = await askAI(jid, 'اكتب برومبت صورة بالإنجليزية فقط. الصورة الأصلية: ' + description + '\nالتعديل المطلوب: ' + text);
              const image = await generateImage(editedPrompt);
              await sock.sendMessage(jid, { image, caption: 'هي النسخة المعدّلة 🎨 ملاحظة: التعديل إعادة توليد، فممكن تختلف التفاصيل شوي.' }, { quoted: msg });
            } else {
              const reply = await askVision(base64, text);
              await sock.sendMessage(jid, { text: reply }, { quoted: msg });
            }
            continue;
          }

          const reply = await askAI(jid, text);
          await sock.sendMessage(jid, { text: reply }, { quoted: msg });
        } catch (e) {
          console.log('MESSAGE ERROR:', e.message);
          try {
            await sock.sendMessage(msg.key.remoteJid, { text: 'صار عندي خطأ مؤقت 😅 جرّب بعد شوي.' }, { quoted: msg });
          } catch {}
        } finally {
          try { await sock.sendPresenceUpdate('paused', msg.key.remoteJid); } catch {}
        }
      }
    });
  } catch (e) {
    console.log('START ERROR:', e.message);
    starting = false;
  }
}

startBot();
