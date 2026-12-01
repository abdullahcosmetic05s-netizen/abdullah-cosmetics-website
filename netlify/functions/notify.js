// Abdullah Cosmetics — order emails through Gmail (no extra packages).
// Netlify environment variables:
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_PUBLISHABLE_KEY
//   GMAIL_USER, GMAIL_APP_PASSWORD   (Google "App password", not the normal Gmail password)
// POST {type:"new-order", code}    → order details to the admin + confirmation to the customer (once per order)
// POST {type:"order-update", code} → status update to the customer (admin sign-in required)
const tls = require('tls');
const net = require('net');

const SB_URL = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SB_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const SB_PUB = process.env.SUPABASE_PUBLISHABLE_KEY || SB_KEY;

const reply = (statusCode, body) => ({
  statusCode,
  headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type, Authorization', 'Cache-Control': 'no-store' },
  body: JSON.stringify(body)
});
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = n => 'Rs. ' + Number(n || 0).toLocaleString('en-PK');
const b64 = s => Buffer.from(String(s), 'utf8').toString('base64');
const encHeader = s => /^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(s)}?=`;
const validEmail = e => /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(String(e || ''));

async function sb(path, options = {}) {
  const headers = { apikey: SB_KEY, 'Content-Type': 'application/json', ...(options.headers || {}) };
  if (SB_KEY.startsWith('eyJ')) headers.Authorization = `Bearer ${SB_KEY}`;
  const r = await fetch(`${SB_URL}/rest/v1/${path}`, { ...options, headers });
  const t = await r.text();
  let d = null; try { d = t ? JSON.parse(t) : null; } catch { d = t; }
  if (!r.ok) throw new Error(d?.message || `Supabase request failed (${r.status})`);
  return d;
}

function smtpSend({ host, port, secure, user, pass, to, subject, html }) {
  return new Promise((resolve, reject) => {
    const sock = secure ? tls.connect({ host, port, servername: host }) : net.connect({ host, port });
    sock.setEncoding('utf8');
    sock.setTimeout(8000, () => { sock.destroy(); reject(new Error('Email server timeout')); });
    const message = [
      `From: ${encHeader('Abdullah Cosmetics')} <${user}>`, `To: ${to}`, `Subject: ${encHeader(subject)}`,
      `Date: ${new Date().toUTCString()}`, `Message-ID: <${Date.now()}.${Math.random().toString(36).slice(2)}@abdullahcosmetics>`,
      'MIME-Version: 1.0', 'Content-Type: text/html; charset=UTF-8', 'Content-Transfer-Encoding: base64', '',
      b64(html).replace(/.{76}/g, '$&\r\n'), '.'
    ].join('\r\n');
    const steps = [[null, 220], ['EHLO abdullahcosmetics.netlify.app', 250], ['AUTH LOGIN', 334], [b64(user), 334], [b64(pass), 235],
      [`MAIL FROM:<${user}>`, 250], [`RCPT TO:<${to}>`, 250], ['DATA', 354], [message, 250], ['QUIT', 221]];
    let i = 0, buf = '';
    sock.on('data', d => {
      buf += d; const lines = buf.split('\r\n'); buf = lines.pop();
      for (const line of lines) {
        if (/^\d{3}-/.test(line)) continue;
        if (parseInt(line.slice(0, 3), 10) !== steps[i][1]) { sock.destroy(); return reject(new Error('Email error: ' + line.slice(0, 160))); }
        i++; if (i >= steps.length) { sock.end(); return resolve(true); }
        sock.write(steps[i][0] + '\r\n');
      }
    });
    sock.on('error', reject);
  });
}
async function sendMail(to, subject, html) {
  const user = process.env.GMAIL_USER, pass = (process.env.GMAIL_APP_PASSWORD || '').replace(/\s+/g, '');
  if (!user || !pass || !validEmail(to)) return false;
  await smtpSend({ host: process.env.SMTP_HOST || 'smtp.gmail.com', port: Number(process.env.SMTP_PORT || 465), secure: process.env.SMTP_SECURE !== 'false', user, pass, to, subject, html });
  return true;
}

const layout = (title, body) => `<div style="font-family:Arial,sans-serif;background:#fff0f2;padding:24px"><div style="max-width:560px;margin:auto;background:#fff;border-radius:14px;overflow:hidden;border:1px solid #f0dfe2">
<div style="background:#593747;color:#fff4f5;padding:18px 22px;font:20px Georgia,serif;letter-spacing:2px">ABDULLAH COSMETICS<div style="font:10px Arial;letter-spacing:3px;color:#f5dfe5;margin-top:4px">BEAUTY • STYLE • YOU</div></div>
<div style="padding:22px;color:#3d2933;font-size:14px;line-height:1.6"><h2 style="margin-top:0;color:#593747;font-family:Georgia,serif">${esc(title)}</h2>${body}</div>
<div style="padding:14px 22px;background:#fff0f2;color:#927b80;font-size:12px">Thank you for shopping with Abdullah Cosmetics.</div></div></div>`;
function summary(o, d, withContact) {
  const items = (d.items || []).map(i => `<tr><td style="padding:6px 0;border-bottom:1px solid #f0dfe2">${esc(i.name)} × ${esc(i.qty)}</td><td style="text-align:right;border-bottom:1px solid #f0dfe2">${money(Number(i.price) * Number(i.qty))}</td></tr>`).join('');
  return `<p><b>Order ID:</b> ${esc(o.order_code)}</p><table style="width:100%;border-collapse:collapse">${items}</table>
<p>Subtotal: ${money(d.subtotal)}<br>Delivery: ${money(d.delivery)}<br><b>Total: ${money(d.total)}</b></p>
<p><b>Payment:</b> ${esc(d.method)} — ${esc(o.payment_status)}${d.txn ? '<br><b>Transaction ref:</b> ' + esc(d.txn) : ''}${d.proofPath ? '<br>Payment screenshot uploaded (see Admin → Orders).' : ''}</p>
${withContact ? `<p><b>Customer:</b> ${esc(d.name)}<br><b>Phone:</b> ${esc(d.phone)}<br><b>Email:</b> ${esc(d.email || '—')}<br><b>Address:</b> ${esc(d.address)}</p>` : ''}`;
}

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return reply(200, { ok: true });
  if (event.httpMethod !== 'POST') return reply(405, { error: 'Method not allowed.' });
  try {
    if (!SB_URL || !SB_KEY) return reply(200, { skipped: 'Supabase server settings missing' });
    const b = JSON.parse(event.body || '{}');
    const code = String(b.code || '').trim().toUpperCase();
    if (!/^AC-[A-Z0-9-]{4,40}$/.test(code)) return reply(400, { error: 'Invalid order code.' });
    const rows = await sb(`store_orders?select=order_code,order_data,payment_status,order_status,estimated_delivery,tracking_note,notified_at,created_at&order_code=eq.${encodeURIComponent(code)}&limit=1`);
    const o = rows?.[0];
    if (!o) return reply(404, { error: 'Order not found.' });
    const d = o.order_data || {};
    const settings = (await sb('store_settings?select=data&id=eq.1').catch(() => []))?.[0]?.data || {};

    if (b.type === 'new-order') {
      if (o.notified_at) return reply(200, { skipped: 'already notified' });
      if (Date.now() - Date.parse(o.created_at) > 30 * 60 * 1000) return reply(200, { skipped: 'too old' });
      const claimed = await sb(`store_orders?order_code=eq.${encodeURIComponent(code)}&notified_at=is.null`, {
        method: 'PATCH', headers: { Prefer: 'return=representation' }, body: JSON.stringify({ notified_at: new Date().toISOString() })
      });
      if (!claimed?.length) return reply(200, { skipped: 'already notified' });
      const adminTo = settings.notifyEmail || settings.email || process.env.GMAIL_USER;
      const results = await Promise.allSettled([
        sendMail(adminTo, `New order ${o.order_code} — ${money(d.total)}`, layout('New order received', summary(o, d, true))),
        sendMail(d.email, `Your Abdullah Cosmetics order ${o.order_code}`, layout(`Thank you, ${d.name || 'dear customer'}!`,
          `<p>We have received your order. You can track it any time on our website (Customer care → Track an order) with your order ID.</p>${summary(o, d, false)}`))
      ]);
      results.forEach(r => { if (r.status === 'rejected') console.warn('Email failed:', r.reason?.message); });
      return reply(200, { ok: true });
    }

    if (b.type === 'order-update') {
      const token = (event.headers?.authorization || event.headers?.Authorization || '').replace(/^Bearer\s+/i, '');
      if (!token) return reply(401, { error: 'Admin sign-in required.' });
      const ur = await fetch(`${SB_URL}/auth/v1/user`, { headers: { apikey: SB_PUB, Authorization: `Bearer ${token}` } });
      const user = ur.ok ? await ur.json() : null;
      if (user?.app_metadata?.role !== 'admin') return reply(403, { error: 'Admin only.' });
      const sent = await sendMail(d.email, `Update on your order ${o.order_code}`, layout(`Hi ${d.name || 'there'}, your order has an update`,
        `<p><b>Order ID:</b> ${esc(o.order_code)}</p><p><b>Payment:</b> ${esc(o.payment_status)}<br><b>Order status:</b> ${esc(o.order_status)}<br><b>Estimated delivery:</b> ${esc(o.estimated_delivery || 'Not added yet')}</p>${o.tracking_note ? `<p><b>Note:</b> ${esc(o.tracking_note)}</p>` : ''}<p>You can also check the latest status on our website (Customer care → Track an order).</p>`)
      ).catch(e => { console.warn('Update email failed:', e.message); return false; });
      return reply(200, { ok: true, sent });
    }
    return reply(400, { error: 'Unknown notification type.' });
  } catch (e) {
    return reply(500, { error: e.message || 'Notification failed.' });
  }
};
