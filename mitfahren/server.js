// "Steig ein!" auf rothmap.ai: nimmt eine anonyme Anregung an und schickt sie per Mail an Michi.
// Keine Datenbank, keine Logs mit IP-Adressen, keine Abhängigkeiten.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');

const TOKEN = process.env.MAIL_TOKEN;           // Hostinger Mail API Token, nur als Umgebungsvariable
const TO = process.env.MAIL_TO || 'next@rothmap.ai';
const FROM = process.env.MAIL_FROM || 'next@rothmap.ai';
const API = process.env.MAIL_API || 'https://api.mail.hostinger.com/api/v1';
const PORT = Number(process.env.PORT) || 8787;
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
  return send('Steig ein! Neue Anregung über rothmap.ai', 'Neue Anregung über das Formular „Steig ein!“ (' +
    new Date().toLocaleString('de-AT', { timeZone: 'Europe/Vienna' }) + '):\n\n' + text +
    '\n\n---\nAnonym gesendet. Keine Absenderdaten gespeichert.');
}

async function send(subject, text) {
  const id = await getMailbox();
  const r = await fetch(API + '/mailboxes/' + encodeURIComponent(id) + '/send', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      to: [TO],
      displayName: 'rothmap.ai · Steig ein!',
      subject,
      text
    })
  });
  if (r.status !== 204 && !r.ok) throw new Error('send ' + r.status);
}

// "Kurz gehupt": zählt Klicks als Tagessummen, sonst wird nichts gespeichert.
// Die Datei liegt in einem Docker-Volume und übersteht damit Neustarts.
const HUP_FILE = process.env.HUP_FILE || '/data/hupen.json';
const HUP_AB = 10;                              // Zahl erst ab hier öffentlich, darunter sieht sie nur Michi per Mail
const HUP_LIMIT = 2000;                         // Obergrenze pro Stunde gegen Dauerfeuer
const tag = d => new Date(d).toLocaleDateString('sv-SE', { timeZone: 'Europe/Vienna' });
let hup = { gesamt: 0, tage: {}, gemeldet: tag(Date.now()) };
try { hup = Object.assign(hup, JSON.parse(fs.readFileSync(HUP_FILE, 'utf8'))); }
catch (e) { if (e.code !== 'ENOENT') { console.error('Hup-Zähler unlesbar:', e.message); process.exit(1); } }
let hupHour = 0, hupCount = 0;

function hupSave(next) {                        // erst vollständig schreiben, dann austauschen
  fs.mkdirSync(path.dirname(HUP_FILE), { recursive: true });
  fs.writeFileSync(HUP_FILE + '.neu', JSON.stringify(next));
  fs.renameSync(HUP_FILE + '.neu', HUP_FILE);
  hup = next;
}

const hupZahl = () => ({ ok: true, n: hup.gesamt >= HUP_AB ? hup.gesamt : null });

function hupen(req, res) {
  // Nur Klicks von der eigenen Seite zählen.
  let host = '';
  try { host = new URL(req.headers.origin).host; } catch {}
  if (!host || host !== req.headers.host) return reply(res, 403, { ok: false });
  const hour = Math.floor(Date.now() / 3600e3);
  if (hour !== hupHour) { hupHour = hour; hupCount = 0; }
  if (hupCount >= HUP_LIMIT) return reply(res, 429, { ok: false, error: 'limit' });
  const t = tag(Date.now());
  try {
    hupSave({ ...hup, gesamt: hup.gesamt + 1, tage: { ...hup.tage, [t]: (hup.tage[t] || 0) + 1 } });
    hupCount++;
    reply(res, 200, hupZahl());
  } catch (e) {
    console.error('Hupen nicht gespeichert:', e.message);
    reply(res, 500, { ok: false });
  }
}

// Einmal am Tag eine Mail an Michi, aber nur, wenn seit der letzten jemand gehupt hat.
let hupMailing = false;
async function hupMail() {
  const heute = tag(Date.now());
  const neu = Object.keys(hup.tage).filter(d => d >= hup.gemeldet && d < heute).sort();
  if (hupMailing || !neu.length) return;
  hupMailing = true;
  try {
    const n = neu.reduce((s, d) => s + hup.tage[d], 0);
    await send('Kurz gehupt: ' + n + ' neu auf rothmap.ai',
      neu.map(d => d.split('-').reverse().join('.') + ': ' + hup.tage[d]).join('\n') +
      '\n\nInsgesamt gehupt: ' + (hup.gesamt - (hup.tage[heute] || 0)));
    hupSave({ ...hup, gemeldet: heute });
  } catch (e) { console.error('Hup-Mail fehlgeschlagen:', e.message); }
  hupMailing = false;
}

function reply(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/api/hupen') return reply(res, 200, hupZahl());
  if (req.method === 'POST' && req.url === '/api/hupen') { req.resume(); return hupen(req, res); }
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
  else { hupMail(); setInterval(hupMail, 3600e3); }
  // Einmaliger Funktionstest beim Start, nur wenn SEND_TEST=1 gesetzt ist.
  if (process.env.SEND_TEST === '1') sendMail('Testnachricht: Der Dienst „Steig ein!“ ist eingerichtet und kann Mails verschicken.')
    .then(() => console.log('Testmail verschickt')).catch(e => console.error('Testmail fehlgeschlagen:', e.message));
});
