import { createClient } from '@libsql/client/web';

const BLANK_PAGE = '<html><head><title>\u200b</title></head><body></body></html>';

const HTML_TEMPLATE = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>soon.gone.cx</title>
  <meta property="og:title" content="soon.gone.cx">
  <meta property="og:description" content="500,000 pieces. everyone decides, one at a time, what happens to them.">
  <style>
    body {
      background: black;
      color: white;
      font-family: sans-serif;
      margin: 0;
      padding: 4rem;
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 2rem;
    }
    .count {
      font-size: 5rem;
      margin: 0;
      line-height: 1;
    }
    .button-group {
      display: flex;
      align-items: center;
      gap: 1rem;
    }
    button {
      background: white;
      color: black;
      border: none;
      padding: 0.5rem 1rem;
      font-size: 1rem;
      cursor: pointer;
    }
    .stakes {
      max-width: 400px;
      line-height: 1.4;
    }
    .messages {
      display: flex;
      flex-direction: column;
      gap: 0.5rem;
    }
    a {
      color: white;
    }
  </style>
</head>
<body>
  <div id="app">
    <div class="count" id="countDisplay">{{COUNT}}</div>
    <div class="button-group">
      <button id="clickBtn">take a piece</button>
      <div class="stakes" id="stakesDisplay">500,000 pieces make this. take one and it's gone from the whole, for good. when none are left, so is this.</div>
    </div>
    <div class="messages">
      <div id="latestPiece"></div>
      <div id="personalTally" style="display: none; font-size: 0.8rem; opacity: 0.7;">you've taken 0 pieces.</div>
    </div>
  </div>
  <script>
    let currentTicket = "{{TICKET}}";
    
    const getCookie = (name) => {
      const match = document.cookie.match(new RegExp('(^| )' + name + '=([^;]+)'));
      return match ? match[2] : null;
    };
    
    let piecesTaken = parseInt(getCookie('taken_pieces')) || 0;
    
    const countDisplay = document.getElementById('countDisplay');
    const clickBtn = document.getElementById('clickBtn');
    const latestPiece = document.getElementById('latestPiece');
    const personalTally = document.getElementById('personalTally');
    const app = document.getElementById('app');

    if (piecesTaken > 0) {
      personalTally.textContent = \`you've taken \${piecesTaken} pieces.\`;
      personalTally.style.display = 'block';
    }

    function updatePersonalTally() {
      piecesTaken++;
      document.cookie = \`taken_pieces=\${piecesTaken}; path=/; max-age=31536000\`;
      personalTally.textContent = \`you've taken \${piecesTaken} pieces.\`;
      personalTally.style.display = 'block';
    }

    async function fetchNextTicket() {
      try {
        const res = await fetch('/ticket');
        const data = await res.json();
        if (data.ticket) currentTicket = data.ticket;
      } catch (e) {}
    }

    clickBtn.addEventListener('click', async () => {
      if (!currentTicket) return;
      const ticketToUse = currentTicket;
      currentTicket = null; 
      
      try {
        const res = await fetch('/click', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ticket: ticketToUse })
        });
        
        const data = await res.json();
        
        if (res.status === 200) {
          countDisplay.textContent = data.count;
          latestPiece.textContent = \`piece \${data.piece} was yours.\`;
          updatePersonalTally();
          
          if (data.count === 0) {
            setTimeout(() => {
              app.innerHTML = \`
                <div class="stakes">\${data.message}</div>
                <br>
                \${data.message2 || ''}
              \`;
            }, 1000);
          } else {
            if (data.nextTicket) {
              currentTicket = data.nextTicket;
            } else {
              fetchNextTicket();
            }
          }
        } else if (res.status === 410) {
          window.location.reload();
        } else {
          fetchNextTicket();
        }
      } catch (e) {
        fetchNextTicket();
      }
    });

    if (!currentTicket) {
      fetchNextTicket();
    }
  </script>
</body>
</html>`;

const rateLimit = new Map();
const RATE_LIMIT_WINDOW = 1000;
const RATE_LIMIT_MAX = 30;
let isFinishedGlobal = false;

function getClient(env) {
  return createClient({
    url: env.TURSO_DATABASE_URL,
    authToken: env.TURSO_AUTH_TOKEN
  });
}

async function signTicket(ticketObj, secret) {
  const encoder = new TextEncoder();
  const data = encoder.encode(JSON.stringify(ticketObj));
  const key = await crypto.subtle.importKey(
    'raw', encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false, ['sign']
  );
  const signature = await crypto.subtle.sign('HMAC', key, data);
  const sigHex = Array.from(new Uint8Array(signature)).map(b => b.toString(16).padStart(2, '0')).join('');
  return `${btoa(JSON.stringify(ticketObj))}.${sigHex}`;
}

async function verifyTicket(ticketStr, secret) {
  try {
    const [payloadB64, sigHex] = ticketStr.split('.');
    const ticketObj = JSON.parse(atob(payloadB64));
    if (ticketObj.exp < Date.now()) return null;
    
    const expectedSigStr = await signTicket(ticketObj, secret);
    const expectedSigHex = expectedSigStr.split('.')[1];
    
    if (sigHex === expectedSigHex) return ticketObj;
    return null;
  } catch (e) {
    return null;
  }
}

async function generateTicket(env) {
  const nonce = crypto.randomUUID();
  const exp = Date.now() + 1000 * 60 * 5; 
  return await signTicket({ nonce, exp }, env.TICKET_SECRET);
}

async function performCleanup(env) {
  try {
    const res = await fetch(`https://api.github.com/repos/${env.GITHUB_REPO}`, {
      method: 'DELETE',
      headers: {
        'Authorization': `Bearer ${env.GITHUB_TOKEN}`,
        'Accept': 'application/vnd.github.v3+json',
        'User-Agent': 'soon-gone-cx'
      }
    });
    if (!res.ok) console.error('Github repo deletion failed with status', res.status);
  } catch (e) {
    console.error('Github repo deletion failed', e);
  }

  try {
    const res = await fetch(`https://api.turso.tech/v1/organizations/${env.TURSO_ORG}/databases/${env.TURSO_DB_NAME}`, {
      method: 'DELETE',
      headers: {
        'Authorization': `Bearer ${env.TURSO_API_TOKEN}`,
      }
    });
    if (!res.ok) console.error('Turso DB deletion failed with status', res.status);
  } catch (e) {
    console.error('Turso DB deletion failed', e);
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const ip = request.headers.get('cf-connecting-ip') || 'unknown';

    const now = Date.now();
    if (!rateLimit.has(ip)) {
      rateLimit.set(ip, { count: 1, resetTime: now + RATE_LIMIT_WINDOW });
    } else {
      const limit = rateLimit.get(ip);
      if (now > limit.resetTime) {
        limit.count = 1;
        limit.resetTime = now + RATE_LIMIT_WINDOW;
      } else {
        limit.count++;
        if (limit.count > RATE_LIMIT_MAX) {
          return new Response('Too Many Requests', { status: 429 });
        }
      }
    }
    if (Math.random() < 0.01) {
      for (const [key, limit] of rateLimit.entries()) {
        if (now > limit.resetTime) rateLimit.delete(key);
      }
    }

    if (isFinishedGlobal) {
      return new Response(BLANK_PAGE, {
        headers: { 'content-type': 'text/html; charset=utf-8' }
      });
    }

    if (request.method === 'GET' && url.pathname === '/') {
      let count = 500000;
      try {
        const client = getClient(env);
        const res = await client.execute('SELECT count FROM state WHERE id = 1');
        if (res.rows.length > 0) {
          count = res.rows[0].count;
        }
      } catch (e) {
        console.error('Failed to fetch count from DB:', e);
        return new Response(BLANK_PAGE, {
          headers: { 'content-type': 'text/html; charset=utf-8' }
        });
      }

      if (count <= 0) {
        isFinishedGlobal = true;
        return new Response(BLANK_PAGE, {
          headers: { 'content-type': 'text/html; charset=utf-8' }
        });
      }

      const ticket = await generateTicket(env);
      const html = HTML_TEMPLATE.replace('{{COUNT}}', count).replace('{{TICKET}}', ticket);

      return new Response(html, {
        headers: { 'content-type': 'text/html; charset=utf-8' }
      });
    }

    if (request.method === 'GET' && url.pathname === '/ticket') {
      const ticket = await generateTicket(env);
      return new Response(JSON.stringify({ ticket }), {
        headers: { 'content-type': 'application/json' }
      });
    }

    if (request.method === 'POST' && url.pathname === '/click') {
      try {
        const body = await request.json();
        const ticketStr = body.ticket;
        if (!ticketStr) return new Response('Missing ticket', { status: 400 });

        const ticketObj = await verifyTicket(ticketStr, env.TICKET_SECRET);
        if (!ticketObj) return new Response('Invalid or expired ticket', { status: 400 });

        const client = getClient(env);

        const batch = await client.batch([
          { sql: 'INSERT INTO used_tickets (nonce, used_at) VALUES (?, ?)', args: [ticketObj.nonce, Date.now()] },
          { sql: 'UPDATE state SET count = count - 1 WHERE id = 1 AND count > 0 RETURNING count', args: [] }
        ]);

        const updateRes = batch[1];
        if (updateRes.rows.length === 0) {
          isFinishedGlobal = true;
          return new Response(JSON.stringify({ error: 'already 0' }), { status: 410 });
        }

        const newCount = updateRes.rows[0].count;
        const pieceTaken = 500000 - newCount;
        
        let responsePayload = {
          count: newCount,
          piece: pieceTaken,
          nextTicket: await generateTicket(env)
        };

        if (newCount === 0) {
          isFinishedGlobal = true;
          responsePayload.message = env.FINAL_MESSAGE || "congratulations. you're the last person who will ever see this page. there was nothing after piece 500,000.";
          if (env.FINAL_MESSAGE_PT_2) {
            responsePayload.message2 = env.FINAL_MESSAGE_PT_2;
          }
          ctx.waitUntil(performCleanup(env));
        }

        return new Response(JSON.stringify(responsePayload), {
          headers: { 'content-type': 'application/json' }
        });

      } catch (e) {
        if (e.message && e.message.includes('UNIQUE constraint failed')) {
          return new Response('Ticket already used', { status: 400 });
        }
        return new Response('Internal Server Error', { status: 500 });
      }
    }

    return new Response('Not found', { status: 404 });
  }
};
