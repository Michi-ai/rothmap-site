// "Steig ein!" auf rothmap.ai: nimmt eine anonyme Anregung an und schickt sie per Mail an Michi.
// Keine Datenbank, keine Logs mit IP-Adressen, keine Abhängigkeiten.
'use strict';
const http = require('http');

const TOKEN = process.env.MAIL_TOKEN;           // Hostinger Mail API Token, nur als Umgebungsvariable
const TO = process.env.MAIL_TO || 'next@rothmap.ai';
const FROM = process.env.MAIL_FROM || 'next@rothmap.ai';
const API = 'https://api.mail.hostinger.com/api/v1';
const PORT = 8787;
const MAX_LEN = 2000;
const HOURLY_LIMIT = 30;                        // Obergrenze für alle Absender zusammen

let mailboxId = null;
let sentTimes = [];

async function getMailbox() {
  if (mailboxId) return mailboxId;
  const r = await fetch(API + '/me', { headers: { Authorization: 'Bearer ' + TOKEN } });
  if (!r.ok) throw new Error('me ' + r.status);
  const j = await r.json();
  const list = (j.data && (j.data.mailboxes || j.data)) || [];
  const arr = Array.isArray(list) ? list : [];
  const mb = arr.find(m => (m.address || '').toLowerCase() === FROM) || arr[0];
  if (!mb) throw new Error('kein Postfach');
  mailboxId = mb.resourceId || mb.resource_id || mb.id;
  return mailboxId;
}

async function sendMail(text) {
  const id = await getMailbox();
  const stamp = new Date().toLocaleString('de-AT', { timeZone: 'Europe/Vienna' });
  const r = await fetch(API + '/mailboxes/' + encodeURIComponent(id) + '/send', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      to: [TO],
      displayName: 'rothmap.ai · Steig ein!',
      subject: 'Steig ein! Neue Anregung über rothmap.ai',
      text: 'Neue Anregung über das Formular „Steig ein!“ (' + stamp + '):\n\n' + text +
            '\n\n---\nAnonym gesendet. Keine Absenderdaten gespeichert.'
    })
  });
  if (r.status !== 204 && !r.ok) throw new Error('send ' + r.status);
}

function reply(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

http.createServer((req, res) => {
  if (req.method !== 'POST' || req.url !== '/api/mitfahren') return reply(res, 404, { ok: false });
  let body = '';
  req.on('data', c => { body += c; if (body.length > 10000) req.destroy(); });
  req.on('end', async () => {
    let d;
    try { d = JSON.parse(body); } catch { return reply(res, 400, { ok: false }); }
    const text = String(d.text || '').trim();
    // Fangfeld: Menschen sehen es nicht, Bots füllen es aus. Dann tun wir so, als ob alles geklappt hätte.
    if (d.website) return reply(res, 200, { ok: true });
    // Zu schnell abgeschickt (unter 3 Sekunden nach Laden): sehr wahrscheinlich ein Bot.
    if (typeof d.t === 'number' && d.t < 3000) return reply(res, 200, { ok: true });
    if (text.length < 3 || text.length > MAX_LEN) return reply(res, 422, { ok: false, error: 'laenge' });
    const now = Date.now();
    sentTimes = sentTimes.filter(t => now - t < 3600e3);
    if (sentTimes.length >= HOURLY_LIMIT) return reply(res, 429, { ok: false, error: 'limit' });
    try {
      await sendMail(text);
      sentTimes.push(now);
      reply(res, 200, { ok: true });
    } catch (e) {
      console.error('Versand fehlgeschlagen:', e.message);   // ohne Inhalt und ohne IP
      reply(res, 502, { ok: false, error: 'versand' });
    }
  });
}).listen(PORT, () => {
  console.log('mitfahren läuft auf ' + PORT);
  if (!TOKEN) console.error('MAIL_TOKEN fehlt');
  // Einmaliger Funktionstest beim Start, nur wenn SEND_TEST=1 gesetzt ist.
  if (process.env.SEND_TEST === '1') sendMail('Testnachricht: Der Dienst „Steig ein!“ ist eingerichtet und kann Mails verschicken.')
    .then(() => console.log('Testmail verschickt')).catch(e => console.error('Testmail fehlgeschlagen:', e.message));
});
