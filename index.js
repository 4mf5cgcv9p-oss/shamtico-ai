import { makeWASocket, useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion } from "@whiskeysockets/baileys";
import express from "express";
import pino from "pino";

const app = express();
let pairingCode = "";
let connected = false;
let starting = false;
const PHONE = "212781620047";

app.get("/", (req, res) => {
  if (connected) return res.send("<h2>✅ البوت متصل</h2>");
  if (pairingCode) return res.send(`<h2>كود الربط:</h2><h1>${pairingCode}</h1>`);
  res.send("<h2>شوي وحدّث الصفحة</h2>");
});

app.listen(process.env.PORT || 3000);

async function start() {
  if (starting) return;
  starting = true;
  let requested = false;
  const { state, saveCreds } = await useMultiFileAuthState("auth2");
  const { version } = await fetchLatestBaileysVersion();
  const sock = makeWASocket({ version, auth: state, logger: pino({ level: "silent" }) });

  sock.ev.on("creds.update", saveCreds);
  sock.ev.on("connection.update", async ({ connection, lastDisconnect, qr }) => {
    if (qr && !requested && !sock.authState.creds.registered) {
      requested = true;
      try {
        pairingCode = await sock.requestPairingCode(PHONE, "SHAM2026");
        console.log("PAIRING CODE:", pairingCode);
      } catch (e) { console.log("pairing error", e); }
    }
    if (connection === "open") { connected = true; starting = false; console.log("connected"); }
    if (connection === "close") {
      connected = false;
      starting = false;
      const code = lastDisconnect?.error?.output?.statusCode;
      if (code !== DisconnectReason.loggedOut) setTimeout(start, 5000);
    }
  });

  sock.ev.on("messages.upsert", async ({ messages }) => {
    const msg = messages[0];
    if (!msg.message || msg.key.fromMe) return;
    const text = msg.message.conversation || msg.message.extendedTextMessage?.text || "";
    if (!text) return;
    await sock.sendMessage(msg.key.remoteJid, { text: "أهلاً! وصلتني رسالتك: " + text });
  });
}
start();
