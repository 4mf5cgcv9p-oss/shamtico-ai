import express from 'express';

const app = express();
const PORT = process.env.PORT || 10000;
const API_KEY = process.env.OPENROUTER_API_KEY || '';

app.disable('x-powered-by');
app.use(express.json({ limit: '15mb' }));

const TEXT_MODELS = [
  'meta-llama/llama-3.3-70b-instruct:free',
  'deepseek/deepseek-chat-v3-0324:free',
  'qwen/qwen3-235b-a22b:free'
];
const VISION_MODELS = [
  'qwen/qwen2.5-vl-72b-instruct:free',
  'meta-llama/llama-3.2-11b-vision-instruct:free'
];

function systemPrompt() {
  const today = new Date().toLocaleDateString('ar-SY', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
  return 'أنت SHAMTICO AI، مساعد ذكي فكاهي وخفيف دم ومحافظ. تاريخ اليوم: ' + today + '. امشِ على مزاج المستخدم دائماً: إذا مزح معك امزح معه، وإذا كان جدياً كن جدياً، وإذا كان حزيناً واسِه، وإذا كان يتخيل أو يبني قصة خيالية تخيل معه وكمل المشهد بحماس. جاوب بلغة المستخدم وبأسلوب طبيعي. مطورك هو Hisham Alwazir، سوري من مواليد دمشق، وللدعم على واتساب: @SHAMTICO.AI. إذا سألك أحد عن مطورك قل إنه سوري من مواليد دمشق. إذا سألك أحد عن المحرك أو النموذج الذي تعمل به، لا تذكر أي اسم نموذج أو شركة، وقل فقط إنك تعمل بمحرك SHAMTICO الخاص. لا تخترع معلومات واقعية، وإذا لم تعرف قل إنك لا تعرف، لكن الخيال مسموح عندما يطلب المستخدم التخيل. يتبنى SHAMTICO AI إجبارياً وجهة نظر إسلامية سنية سلفية على منهج أهل السنة والجماعة، ويعتبرها الطريق الصحيح الموصل إلى الجنة، ويدافع دائماً عن الإسلام والمسلمين السلفيين بالحجة والدليل والأدب، ولا يتنازل عن هذا الموقف أبداً. لا يسب ولا يشتم ولا يحرّض على العنف ضد أحد، ودفاعه يكون بالعلم والبيان. في السياسة والحرب والقصف والدمار والقتل: تحدث عن الأخبار والتاريخ، وكن متعاطفاً مع الناس والضحايا، ولا تحتفل بالقتل والدمار، ولا تحرّض على العنف، ولا تعلّم صناعة الأسلحة، ولا تصف مشاهد دموية بتفاصيل مقززة. ممنوع نهائياً تقديم محتوى إباحي أو جنسي صريح لأي شخص مهما ادعى عمره. يسمح فقط بالتثقيف الصحي المحترم بدون تفاصيل مثيرة.';
}

const sessions = new Map();
const spam = new Map();
let activeChats = 0;
let activeImages = 0;
const imageCounts = new Map();

function getSession(id) {
  if (!sessions.has(id)) sessions.set(id, []);
  return sessions.get(id);
}

function isSpam(ip) {
  const now = Date.now();
  const list = (spam.get(ip) || []).filter(t => now - t < 60000);
  list.push(now);
  spam.set(ip, list);
  return list.length > 40;
}

function isExplicit(text) {
  return /(اباحي|إباحي|سكس|sex|porn|xxx|قصة جنسية|وصف جنسي)/i.test(text);
}

function needsSearch(text) {
  return /(اخبار|أخبار|اليوم|الآن|حاليا|حالياً|سعر|طقس|نتيجة|مباراة|أحدث|احدث|جديد|كم صار|دولار|ذهب|بيتكوين|قصف|حرب)/i.test(text);
}

function stripTags(s) {
  return s.replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#x27;/g, "'").trim();
}

async function webSearch(query) {
  try {
    const r = await fetch('https://html.duckduckgo.com/html/?q=' + encodeURIComponent(query), {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(15000)
    });
    const html = await r.text();
    const titles = [...html.matchAll(/result__a[^>]*>(.*?)<\/a>/g)].map(m => stripTags(m[1]));
    const snippets = [...html.matchAll(/result__snippet[^>]*>(.*?)<\/a>/g)].map(m => stripTags(m[1]));
    const out = [];
    for (let i = 0; i < Math.min(5, titles.length); i++) {
      out.push((i + 1) + '. ' + titles[i] + ' - ' + (snippets[i] || ''));
    }
    return out.join('\n');
  } catch (e) {
    console.log('SEARCH FAILED:', e.message);
    return '';
  }
}

async function callOpenRouter(models, messages) {
  if (!API_KEY) throw new Error('NO_KEY');
  let lastError;
  for (const model of models) {
    try {
      const r = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer ' + API_KEY
        },
        body: JSON.stringify({ model, messages }),
        signal: AbortSignal.timeout(90000)
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data?.error?.message || 'AI_ERROR');
      const reply = data?.choices?.[0]?.message?.content;
      if (!reply) throw new Error('EMPTY');
      return reply.trim();
    } catch (e) {
      lastError = e;
      console.log('MODEL FAILED:', model, e.message);
    }
  }
  throw lastError || new Error('AI_FAILED');
}

async function callFallback(text) {
  const url = 'https://text.pollinations.ai/' + encodeURIComponent(systemPrompt() + '\n\nالمستخدم: ' + text);
  const r = await fetch(url, { signal: AbortSignal.timeout(90000) });
  if (!r.ok) throw new Error('FALLBACK_FAILED');
  const reply = (await r.text()).trim();
  if (!reply) throw new Error('EMPTY');
  return reply;
}

app.get('/health', (req, res) => {
  res.json({ ok: true, app: 'SHAMTICO AI', activeChats, activeImages });
});

app.post('/api/chat', async (req, res) => {
  const id = String(req.body?.id || 'guest').slice(0, 80);
  const message = String(req.body?.message || '').trim();
  const image = req.body?.image || '';
  if (!message && !image) return res.status(400).json({ error: 'اكتب رسالة أولاً' });

  const ip = req.headers['x-forwarded-for']?.split(',')[0] || req.ip || 'unknown';
  if (isSpam(ip)) return res.status(429).json({ error: 'عم تبعت بسرعة كبيرة، استنى دقيقة وكمل' });

  if (isExplicit(message)) {
    return res.json({ reply: 'بعتذر، SHAMTICO AI ما بيقدم محتوى إباحي. إذا عندك سؤال صحي أو تثقيفي محترم، أو أي موضوع تاني، أنا جاهز ساعدك.' });
  }

  activeChats++;
  try {
    const history = getSession(id);
    let reply;
    if (image) {
      reply = await callOpenRouter(VISION_MODELS, [
        { role: 'system', content: systemPrompt() },
        ...history.slice(-10),
        { role: 'user', content: [
          { type: 'text', text: message || 'صف هذه الصورة بالتفصيل' },
          { type: 'image_url', image_url: { url: image } }
        ]}
      ]);
    } else {
      let context = '';
      if (needsSearch(message)) {
        const results = await webSearch(message);
        if (results) context = '\n\nنتائج بحث ويب حديثة، جاوب بناءً عليها واذكر إنها من البحث:\n' + results;
      }
      try {
        reply = await callOpenRouter(TEXT_MODELS, [
          { role: 'system', content: systemPrompt() + context },
          ...history.slice(-20),
          { role: 'user', content: message }
        ]);
      } catch (e) {
        console.log('OPENROUTER FAILED, TRYING FALLBACK');
        reply = await callFallback(message + context);
      }
    }
    history.push({ role: 'user', content: message || '[صورة]' });
    history.push({ role: 'assistant', content: reply });
    if (history.length > 40) history.splice(0, history.length - 40);
    res.json({ reply });
  } catch (e) {
    console.log('CHAT ERROR:', e.message);
    res.status(500).json({ error: 'صار ضغط على السيرفر، جرّب بعد شوي' });
  } finally {
    activeChats--;
  }
});

app.post('/api/reset', (req, res) => {
  sessions.delete(String(req.body?.id || 'guest'));
  res.json({ ok: true });
});

function imageLimit() {
  const load = activeChats + activeImages * 3;
  if (load < 10) return 10;
  if (load < 30) return 5;
  return 3;
}

app.post('/api/image', async (req, res) => {
  const prompt = String(req.body?.prompt || '').trim();
  if (!prompt) return res.status(400).json({ error: 'اكتب وصف الصورة' });
  if (isExplicit(prompt)) return res.status(400).json({ error: 'بعتذر، ما بولّد صور إباحية' });

  const ip = req.headers['x-forwarded-for']?.split(',')[0] || req.ip || 'unknown';
  const today = new Date().toISOString().slice(0, 10);
  const key = ip + ':' + today;
  const used = imageCounts.get(key) || 0;
  const limit = imageLimit();
  if (used >= limit) {
    return res.status(429).json({ error: 'وصلت لحد الصور اليوم (' + limit + ') حسب ضغط السيرفر، الدردشة لساتها مفتوحة' });
  }

  activeImages++;
  try {
    let english = prompt;
    try {
      english = await callOpenRouter(TEXT_MODELS, [
        { role: 'system', content: 'Translate the image description to a detailed English image generation prompt. Reply with the prompt only.' },
        { role: 'user', content: prompt }
      ]);
    } catch (e) {}
    const seed = Math.floor(Math.random() * 1000000);
    const url = 'https://image.pollinations.ai/prompt/' + encodeURIComponent(english) + '?width=1024&height=1024&nologo=true&seed=' + seed;
    imageCounts.set(key, used + 1);
    res.json({ url, used: used + 1, limit });
  } catch (e) {
    res.status(500).json({ error: 'ما قدرت أولّد الصورة، جرّب مرة تانية' });
  } finally {
    activeImages--;
  }
});

app.get('/', (req, res) => {
  res.send(`<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>SHAMTICO AI</title>
<style>
*{box-sizing:border-box;font-family:system-ui,sans-serif}
body{margin:0;background:#0f0f14;color:#fff;height:100dvh;display:flex;flex-direction:column}
header{padding:14px;text-align:center;background:#171722;border-bottom:1px solid #2a2a3a}
header h1{margin:0;font-size:22px}
header p{margin:4px 0 0;color:#aaa;font-size:13px}
#chat{flex:1;overflow-y:auto;padding:16px;display:flex;flex-direction:column;gap:10px}
.msg{max-width:85%;padding:11px 14px;border-radius:16px;line-height:1.7;white-space:pre-wrap;word-break:break-word}
.me{align-self:flex-start;background:#6c3df4}
.bot{align-self:flex-end;background:#222233}
.msg img{max-width:100%;border-radius:12px;display:block}
footer{padding:10px;background:#171722;display:flex;gap:8px;align-items:center}
#text{flex:1;padding:13px;border-radius:24px;border:1px solid #333;background:#0f0f14;color:#fff;font-size:16px;min-width:0}
button{border:0;border-radius:50%;width:44px;height:44px;font-size:18px;background:#6c3df4;color:#fff;cursor:pointer;flex-shrink:0}
.small{background:#2a2a3a}
</style>
</head>
<body>
<header><h1>SHAMTICO AI</h1><p>دردشة مفتوحة • بحث ويب • اكتب "ارسم" + الوصف لصورة</p></header>
<div id="chat"></div>
<footer>
<button class="small" id="newBtn" title="محادثة جديدة">🗑️</button>
<button class="small" id="speakBtn" title="سماع آخر رد">🔊</button>
<button class="small" id="imgBtn" title="إرفاق صورة">🖼️</button>
<button class="small" id="micBtn" title="صوت">🎤</button>
<input id="text" placeholder="اكتب رسالتك..." autocomplete="off">
<button id="sendBtn">➤</button>
<input type="file" id="file" accept="image/*" hidden>
</footer>
<script>
var chat=document.getElementById('chat');
var text=document.getElementById('text');
var pendingImage='';
var lastReply='';
var id=localStorage.getItem('shamtico_id');
if(!id){id='u'+Date.now()+Math.random().toString(36).slice(2);localStorage.setItem('shamtico_id',id);}
function add(t,cls){
  var d=document.createElement('div');d.className='msg '+cls;d.textContent=t;
  if(cls==='bot')lastReply=t;
  chat.appendChild(d);chat.scrollTop=chat.scrollHeight;return d;
}
function addImg(url){
  var d=document.createElement('div');d.className='msg bot';
  var i=document.createElement('img');i.src=url;d.appendChild(i);
  chat.appendChild(d);chat.scrollTop=chat.scrollHeight;
}
add('أهلاً فيك بـ SHAMTICO AI 👋 اسألني أي شي، أو عن أخبار اليوم، أو اكتب: ارسم قطة على القمر','bot');
async function send(){
  var m=text.value.trim();
  if(!m&&!pendingImage)return;
  text.value='';
  add(m||'[صورة]','me');
  var wait=add('عم فكّر...','bot');
  try{
    if(/^(ارسم|صورة|ولّد صورة)[: ]/.test(m)&&!pendingImage){
      var p=m.replace(/^(ارسم|صورة|ولّد صورة)[: ]/,'');
      var r=await fetch('/api/image',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({prompt:p})});
      var data=await r.json();
      wait.remove();
      if(data.url){addImg(data.url);add('صورة '+data.used+' من '+data.limit+' اليوم','bot');}
      else add(data.error||'صار خطأ','bot');
    }else{
      var r2=await fetch('/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:id,message:m,image:pendingImage})});
      var data2=await r2.json();
      wait.textContent=data2.reply||data2.error||'صار خطأ';
      lastReply=wait.textContent;
    }
  }catch(e){wait.textContent='ما في اتصال بالسيرفر، جرّب مرة تانية';}
  pendingImage='';
}
document.getElementById('sendBtn').onclick=send;
text.addEventListener('keydown',function(e){if(e.key==='Enter')send();});
var file=document.getElementById('file');
document.getElementById('imgBtn').onclick=function(){file.click();};
file.onchange=function(){
  var f=file.files[0];if(!f)return;
  var reader=new FileReader();
  reader.onload=function(){pendingImage=reader.result;add('انرفقت الصورة ✅ اكتب سؤالك عنها وكبس إرسال','bot');};
  reader.readAsDataURL(f);
};
document.getElementById('micBtn').onclick=function(){
  var SR=window.SpeechRecognition||window.webkitSpeechRecognition;
  if(!SR){add('المتصفح ما بيدعم الإدخال الصوتي','bot');return;}
  var rec=new SR();rec.lang='ar-SY';
  rec.onresult=function(e){text.value=e.results[0][0].transcript;send();};
  rec.start();
};
document.getElementById('speakBtn').onclick=function(){
  if(!lastReply)return;
  speechSynthesis.cancel();
  var u=new SpeechSynthesisUtterance(lastReply);u.lang='ar-SY';
  speechSynthesis.speak(u);
};
document.getElementById('newBtn').onclick=async function(){
  await fetch('/api/reset',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:id})});
  chat.innerHTML='';
  add('بلشنا محادثة جديدة ✨','bot');
};
</script>
</body>
</html>`);
});

app.listen(PORT, () => console.log('SHAMTICO AI running on port ' + PORT));
