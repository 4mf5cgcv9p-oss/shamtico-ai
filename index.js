import makeWASocket, { useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion } from "@whiskeysockets/baileys";
import express from "express";
import pino from "pino";

const app = express();
let pairingCode = "";
let connected = false;
let starting = false;
const PHONE = "212781620047";

app.get("/", (req, res) => {
  if (connected) return res.send("<h2>✅ البوت متصل</h2>");
  if (pairingCode) return res.send(`<h2>الربط كود:</h2><h1>${pairingCode}</h1>`);
  res.send("<h2>شوي وحدّث الصفحة</h2>");
});
app.listen(process.env.PORT || 3000);

async function start() {
  if (starting) return;
  starting = true;
  const { state, saveCreds } = await useMultiFileAuthState("auth2");
  const { version } = await fetchLatestBaileysVersion();
  const sock = makeWASocket({ version, auth: state, logger: pino({ level: "silent" }) });
  sock.ev.on("creds.update", saveCreds);
  let requested = false;
  sock.ev.on("connection.update", async ({ connection, lastDisconnect, qr }) => {
    if (qr && !requested && !sock.authState.creds.registered) {
      requested = true;
      try {
        pairingCode = await sock.requestPairingCode(PHONE, "SHAM2026");
        console.log("PAIRING CODE:", pairingCode);
      } catch (e) { console.log("pairing error", e); }
    }
    if (connection === "open") { connected = true; starting = false; console.log("OPEN"); }
    if (connection === "close") {
      connected = false; starting = false;
      const code = lastDisconnect?.error?.output?.statusCode;
      console.log("CLOSE", code);
      if (code !== DisconnectReason.loggedOut) setTimeout(start, 5000);
    }
  });
  sock.ev.on("messages.upsert", async ({ messages, type }) => {
    console.log("MSG EVENT", type, JSON.stringify(messages[0]?.key));
    for (const msg of messages) {
      try {
        if (!msg.message || msg.key.fromMe) continue;
        let m = msg.message;
        m = m.ephemeralMessage?.message || m.viewOnceMessage?.message || m.viewOnceMessageV2?.message || m;
        const text = m.conversation || m.extendedTextMessage?.text || "";
        console.log("TEXT:", text, "FROM:", msg.key.remoteJid, msg.key.remoteJidAlt);
        if (!text) continue;
        const jid = msg.key.remoteJid?.endsWith("@lid") && msg.key.remoteJidAlt ? msg.key.remoteJidAlt : msg.key.remoteJid;
        await sock.sendMessage(jid, { text: "أهلا! وصلتني رسالتك ✅" });
        console.log("REPLIED to", jid);
      } catch (e) { console.log("MSG ERROR", e); }
    }
  });
}
start();
