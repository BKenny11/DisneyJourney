// Magic Ledger – Cloudflare Worker.
// Everything (static files and API) is gated behind Cloudflare Access:
// requests must carry a valid Access JWT for one of the comma-separated ALLOWED_EMAIL addresses, or they get a 403.

const TYPES = new Set(["R", "D", "S", "H", "C", "X"]);
const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

// ---------- Cloudflare Access JWT verification ----------
const b64urlToBytes = (s) => {
  s = s.replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4) s += "=";
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
};
const b64urlToJson = (s) => JSON.parse(new TextDecoder().decode(b64urlToBytes(s)));

let jwksCache = { at: 0, keys: null };
async function getKeys(env) {
  if (jwksCache.keys && Date.now() - jwksCache.at < 10 * 60 * 1000) return jwksCache.keys;
  const res = await fetch(`https://${env.ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs`);
  if (!res.ok) throw new Error("could not fetch Access certs");
  const { keys } = await res.json();
  jwksCache = { at: Date.now(), keys };
  return keys;
}

async function verifyAccess(request, env) {
  // Local development only (set in .dev.vars, never in production).
  if (env.DEV_BYPASS === "1") return { email: "dev" };
  const allowed = String(env.ALLOWED_EMAIL || "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);
  if (!env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD || !allowed.length) return null; // fail closed
  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const header = b64urlToJson(parts[0]);
    const payload = b64urlToJson(parts[1]);
    if (header.alg !== "RS256") return null;
    const jwk = (await getKeys(env)).find((k) => k.kid === header.kid);
    if (!jwk) return null;
    const key = await crypto.subtle.importKey(
      "jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    const ok = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5", key, b64urlToBytes(parts[2]),
      new TextEncoder().encode(parts[0] + "." + parts[1]));
    if (!ok) return null;
    const now = Math.floor(Date.now() / 1000);
    const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    if (!aud.includes(env.ACCESS_AUD)) return null;
    if (payload.iss !== `https://${env.ACCESS_TEAM_DOMAIN}`) return null;
    if (!payload.exp || payload.exp < now) return null;
    if (payload.nbf && payload.nbf > now + 60) return null;
    if (!payload.email || !allowed.includes(payload.email.toLowerCase())) return null;
    return { email: payload.email };
  } catch {
    return null;
  }
}

// ---------- API ----------
const cleanDate = (v) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
const rid = () => "u" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

async function api(request, env, url) {
  const db = env.DB;
  const path = url.pathname;
  const method = request.method;

  if (path === "/api/state" && method === "GET") {
    const [entries, custom, hidden] = await db.batch([
      db.prepare("SELECT item_id, done, rating, again, visited_on, notes FROM entries"),
      db.prepare("SELECT id, area_id, t, name FROM custom_items ORDER BY created_at"),
      db.prepare("SELECT item_id FROM hidden"),
    ]);
    return json({
      entries: Object.fromEntries(entries.results.map((r) => [r.item_id, {
        done: !!r.done, rating: r.rating, again: r.again, date: r.visited_on, notes: r.notes,
      }])),
      custom: custom.results,
      hidden: hidden.results.map((r) => r.item_id),
    });
  }

  let m;
  if ((m = path.match(/^\/api\/entry\/([^/]{1,200})$/))) {
    const id = decodeURIComponent(m[1]);
    if (method === "PUT") {
      const b = await request.json();
      const done = b.done ? 1 : 0;
      const rating = Number.isInteger(b.rating) && b.rating >= 1 && b.rating <= 5 ? b.rating : null;
      const again = b.again === "y" || b.again === "n" ? b.again : null;
      const notes = typeof b.notes === "string" && b.notes.trim() ? b.notes.slice(0, 4000) : null;
      const date = cleanDate(b.date);
      if (!done && rating == null && !again && !notes && !date) {
        await db.prepare("DELETE FROM entries WHERE item_id = ?").bind(id).run();
      } else {
        await db.prepare(
          `INSERT INTO entries (item_id, done, rating, again, visited_on, notes, updated_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, unixepoch())
           ON CONFLICT(item_id) DO UPDATE SET done=?2, rating=?3, again=?4, visited_on=?5, notes=?6, updated_at=unixepoch()`
        ).bind(id, done, rating, again, date, notes).run();
      }
      return json({ ok: true });
    }
  }

  if (path === "/api/custom" && method === "POST") {
    const b = await request.json();
    const name = String(b.name || "").trim().slice(0, 200);
    if (!name || !TYPES.has(b.t) || typeof b.area_id !== "string") return json({ error: "bad item" }, 400);
    const id = rid();
    await db.prepare("INSERT INTO custom_items (id, area_id, t, name) VALUES (?, ?, ?, ?)")
      .bind(id, b.area_id.slice(0, 200), b.t, name).run();
    return json({ id, area_id: b.area_id, t: b.t, name });
  }
  if ((m = path.match(/^\/api\/custom\/([^/]{1,100})$/)) && method === "DELETE") {
    const id = decodeURIComponent(m[1]);
    await db.batch([
      db.prepare("DELETE FROM custom_items WHERE id = ?").bind(id),
      db.prepare("DELETE FROM entries WHERE item_id = ?").bind(id),
    ]);
    return json({ ok: true });
  }
  if ((m = path.match(/^\/api\/hidden\/([^/]{1,200})$/))) {
    const id = decodeURIComponent(m[1]);
    if (method === "PUT") {
      await db.prepare("INSERT OR IGNORE INTO hidden (item_id) VALUES (?)").bind(id).run();
      return json({ ok: true });
    }
    if (method === "DELETE") {
      await db.prepare("DELETE FROM hidden WHERE item_id = ?").bind(id).run();
      return json({ ok: true });
    }
  }
  if (path === "/api/export" && method === "GET") {
    const [entries, custom, hidden] = await db.batch([
      db.prepare("SELECT * FROM entries"), db.prepare("SELECT * FROM custom_items"), db.prepare("SELECT * FROM hidden"),
    ]);
    return new Response(JSON.stringify({ exported_at: new Date().toISOString(), entries: entries.results, custom_items: custom.results, hidden: hidden.results }, null, 2), {
      headers: { "content-type": "application/json", "content-disposition": 'attachment; filename="magic-ledger-backup.json"', "cache-control": "no-store" },
    });
  }
  return json({ error: "not found" }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const who = await verifyAccess(request, env);
    if (!who) {
      return new Response("Forbidden", { status: 403, headers: { "content-type": "text/plain", "cache-control": "no-store" } });
    }
    if (url.pathname.startsWith("/api/")) {
      // CSRF defence: state-changing requests must be same-origin.
      if (request.method !== "GET") {
        const origin = request.headers.get("Origin");
        if (origin && origin !== url.origin) return json({ error: "bad origin" }, 403);
      }
      try {
        return await api(request, env, url);
      } catch (e) {
        return json({ error: "server error" }, 500);
      }
    }
    const res = await env.ASSETS.fetch(request);
    const out = new Response(res.body, res);
    out.headers.set("cache-control", "no-cache");
    out.headers.set("x-content-type-options", "nosniff");
    out.headers.set("referrer-policy", "no-referrer");
    return out;
  },
};
