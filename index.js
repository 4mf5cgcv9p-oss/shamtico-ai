import { makeWASocket, useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion } from "@whiskeysockets/baileys";
import express from "express";
import QRCode from "qrcode";
import pino from "pino";

const app = express();
let qrImage = "";
let connected = false;

app.get("/", (req, res) => {
  if (connected) return res.send("<h2>متصل ✅</h2>");
  if (qrImage) return res.send(`<h2>امسح الكود من واتساب</h2><img src="${qrImage}" width="300">`);
  res.send("<h2>استنى شوي وحدّث الصفحة...</h2>");
});

app.listen(process.env.PORT || 3000);

async function start() {
  const { state, saveCreds } = await useMultiFileAuthState("auth");
  const sock = makeWASocket({ auth: state, logger: pino({ level: "silent" }) });

  sock.ev.on("creds.update", saveCreds);

  sock.ev.on("connection.update", async ({ connection, lastDisconnect, qr }) => {
    if (qr) qrImage = await QRCode.toDataURL(qr);
    if (connection === "open") connected = true;
    if (connection === "close") {
      connected = false;
      const code = lastDisconnect?.error?.output?.statusCode;
      if (code !== DisconnectReason.loggedOut) start();
    }
  });

  sock.ev.on("messages.upsert", async ({ messages }) => {
    const msg = messages[0];
    if (!msg.message || msg.key.fromMe) return;
    const text = msg.message.conversation || msg.message.extendedTextMessage?.text || "";
    if (!text) return;
    await sock.sendMessage(msg.key.remoteJid, { text: "أهلاً فيك بـ Shamtico AI 👋\nوصلتني رسالتك: " + text });
  });
}

start();
