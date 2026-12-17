const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3001;
const DATA_FILE = path.join(__dirname, 'kowin-polls.json');
const ADMIN_TOKEN = process.env.KOWIN_TOKEN || 'Odhiambo@254';

let state = {
  activePollId: 'poll-default',
  votersByPoll: {
    'poll-default': {} // voterId -> optionId
  },
  polls: [
    {
      id: 'poll-default',
      question: 'Which stack should we ship next in KOWIN?',
      open: true,
      closesAt: null,
      createdAt: new Date().toISOString(),
      options: [
        { id: 'opt-1', label: 'WebSockets + Presence', votes: 3 },
        { id: 'opt-2', label: 'CSV / JSON Report Export', votes: 5 },
        { id: 'opt-3', label: 'Dark/Light Theme Switcher', votes: 2 }
      ]
    }
  ],
  questions: [
    {
      id: 'q-1',
      author: 'Alex',
      text: 'How do you prevent duplicate votes in a live room?',
      upvotes: 4,
      answered: false,
      createdAt: new Date().toISOString()
    },
    {
      id: 'q-2',
      author: 'Sam',
      text: 'Can we export the final poll tally as JSON or CSV?',
      upvotes: 2,
      answered: false,
      createdAt: new Date().toISOString()
    }
  ]
};

function loadState() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
      state = {
        activePollId: parsed.activePollId || state.activePollId,
        votersByPoll:
          parsed.votersByPoll && typeof parsed.votersByPoll === 'object'
            ? parsed.votersByPoll
            : state.votersByPoll,
        polls: Array.isArray(parsed.polls)
          ? parsed.polls.map(p => ({ ...p, closesAt: p.closesAt || null }))
          : state.polls,
        questions: Array.isArray(parsed.questions) ? parsed.questions : state.questions
      };
    } else {
      saveState();
    }
  } catch (err) {
    console.error('[KOWIN] Failed to load state:', err.message);
  }
}

function saveState() {
  const tmpFile = `${DATA_FILE}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(state, null, 2), 'utf8');
  fs.renameSync(tmpFile, DATA_FILE);
}

loadState();

const sseClients = new Set();

function getClientPayload() {
  const safeVotersByPoll = {};
  for (const [pollId, map] of Object.entries(state.votersByPoll || {})) {
    safeVotersByPoll[pollId] = Object.keys(map || {}).length;
  }
  return {
    activePollId: state.activePollId,
    polls: state.polls,
    questions: state.questions,
    voterCountsByPoll: safeVotersByPoll,
    onlineCount: sseClients.size
  };
}

function broadcast(event, payload) {
  const msg = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of sseClients) {
    res.write(msg);
  }
}

// Auto-close expired timed polls every second
setInterval(() => {
  const now = Date.now();
  let changed = false;
  for (const poll of state.polls) {
    if (poll.open && poll.closesAt && now >= poll.closesAt) {
      poll.open = false;
      poll.closesAt = null;
      changed = true;
    }
  }
  if (changed) {
    saveState();
    broadcast('sync', getClientPayload());
  }
}, 1000);

function sendJson(res, status, data, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    ...extraHeaders
  });
  res.end(JSON.stringify(data));
}

function readBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk.toString();
      if (raw.length > 1e6) req.destroy();
    });
    req.on('end', () => resolve(raw));
  });
}

function isAuthorized(req) {
  const auth = String(req.headers['authorization'] || '').trim();
  const match = auth.match(/^Bearer\s+(.+)$/i);
  if (!match) return false;
  return match[1].trim() === ADMIN_TOKEN;
}

function csvEscape(val) {
  const str = String(val ?? '');
  return `"${str.replace(/"/g, '""')}"`;
}

function buildResultsReport() {
  const formattedPolls = state.polls.map((poll) => {
    const totalVotes = poll.options.reduce((sum, o) => sum + o.votes, 0);
    return {
      id: poll.id,
      question: poll.question,
      open: poll.open,
      closesAt: poll.closesAt ? new Date(poll.closesAt).toISOString() : null,
      createdAt: poll.createdAt,
      totalVotes,
      uniqueBrowserVotes: Object.keys((state.votersByPoll && state.votersByPoll[poll.id]) || {}).length,
      options: poll.options.map((opt) => ({
        id: opt.id,
        label: opt.label,
        votes: opt.votes,
        percentage: totalVotes > 0 ? Number(((opt.votes / totalVotes) * 100).toFixed(1)) : 0
      }))
    };
  });

  const rankedQuestions = [...state.questions]
    .sort((a, b) => b.upvotes - a.upvotes)
    .map((q) => ({
      id: q.id,
      author: q.author,
      text: q.text,
      upvotes: q.upvotes,
      answered: q.answered,
      createdAt: q.createdAt
    }));

  return {
    app: 'KOWIN Live Polling & Q&A',
    exportedAt: new Date().toISOString(),
    onlineCount: sseClients.size,
    activePollId: state.activePollId,
    polls: formattedPolls,
    questions: rankedQuestions
  };
}

function buildCsvReport() {
  const rows = [
    ['Section', 'ID', 'Poll/Author', 'Text/Option', 'Votes/Upvotes', 'Percentage', 'Status', 'CreatedAt'].join(',')
  ];

  for (const poll of state.polls) {
    const totalVotes = poll.options.reduce((sum, o) => sum + o.votes, 0);
    for (const opt of poll.options) {
      const pct = totalVotes > 0 ? ((opt.votes / totalVotes) * 100).toFixed(1) + '%' : '0.0%';
      rows.push([
        'POLL',
        csvEscape(poll.id),
        csvEscape(poll.question),
        csvEscape(opt.label),
        opt.votes,
        pct,
        poll.open ? 'OPEN' : 'CLOSED',
        csvEscape(poll.createdAt)
      ].join(','));
    }
  }

  for (const q of [...state.questions].sort((a, b) => b.upvotes - a.upvotes)) {
    rows.push([
      'QA',
      csvEscape(q.id),
      csvEscape(q.author),
      csvEscape(q.text),
      q.upvotes,
      '',
      q.answered ? 'ANSWERED' : 'OPEN',
      csvEscape(q.createdAt)
    ].join(','));
  }

  return rows.join('\n');
}

const server = http.createServer(async (req, res) => {
  const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = parsedUrl.pathname;

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization'
    });
    return res.end();
  }

  // Serve UI
  if (req.method === 'GET' && pathname === '/') {
    const htmlPath = path.join(__dirname, 'kowin.html');
    if (!fs.existsSync(htmlPath)) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      return res.end('kowin.html not found');
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return fs.createReadStream(htmlPath).pipe(res);
  }

  // Export JSON results
  if (req.method === 'GET' && pathname === '/api/export') {
    const report = JSON.stringify(buildResultsReport(), null, 2);
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': 'attachment; filename="kowin-poll-results.json"',
      'Access-Control-Allow-Origin': '*'
    });
    return res.end(report);
  }

  // Export CSV results
  if (req.method === 'GET' && pathname === '/api/export/csv') {
    const csv = buildCsvReport();
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="kowin-poll-results.csv"',
      'Access-Control-Allow-Origin': '*'
    });
    return res.end(csv);
  }

  // SSE stream with live presence count
  if (req.method === 'GET' && pathname === '/api/stream') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive'
    });
    sseClients.add(res);
    broadcast('sync', getClientPayload());
    req.on('close', () => {
      sseClients.delete(res);
      broadcast('sync', getClientPayload());
    });
    return;
  }

  // Create new poll (Admin protected)
  if (req.method === 'POST' && pathname === '/api/polls') {
    if (!isAuthorized(req)) return sendJson(res, 401, { error: 'Invalid Bearer Token' });
    try {
      const { question, options, durationSec } = JSON.parse(await readBody(req));
      const cleanQuestion = String(question || '').trim();
      const cleanOptions = Array.isArray(options)
        ? options.map(o => String(o || '').trim()).filter(Boolean)
        : [];
      if (!cleanQuestion || cleanOptions.length < 2) {
        return sendJson(res, 400, { error: 'Provide a question and at least 2 options' });
      }
      const secs = Number(durationSec) || 0;
      const newPoll = {
        id: `poll-${crypto.randomUUID().slice(0, 6)}`,
        question: cleanQuestion,
        open: true,
        closesAt: secs > 0 ? Date.now() + secs * 1000 : null,
        createdAt: new Date().toISOString(),
        options: cleanOptions.map((label, idx) => ({
          id: `opt-${idx + 1}-${crypto.randomUUID().slice(0, 4)}`,
          label,
          votes: 0
        }))
      };
      state.polls.unshift(newPoll);
      state.activePollId = newPoll.id;
      state.votersByPoll[newPoll.id] = {};
      saveState();
      broadcast('sync', getClientPayload());
      return sendJson(res, 201, { ok: true, poll: newPoll });
    } catch {
      return sendJson(res, 400, { error: 'Invalid JSON body' });
    }
  }

  // Clone / duplicate an existing poll with 0 votes (Admin protected)
  if (req.method === 'POST' && pathname === '/api/polls/clone') {
    if (!isAuthorized(req)) return sendJson(res, 401, { error: 'Invalid Bearer Token' });
    try {
      const { pollId } = JSON.parse(await readBody(req));
      const source = state.polls.find(p => p.id === pollId);
      if (!source) return sendJson(res, 404, { error: 'Poll not found' });

      const clonedPoll = {
        id: `poll-${crypto.randomUUID().slice(0, 6)}`,
        question: `${source.question} (Round 2)`,
        open: true,
        closesAt: null,
        createdAt: new Date().toISOString(),
        options: source.options.map((opt, idx) => ({
          id: `opt-${idx + 1}-${crypto.randomUUID().slice(0, 4)}`,
          label: opt.label,
          votes: 0
        }))
      };
      state.polls.unshift(clonedPoll);
      state.activePollId = clonedPoll.id;
      state.votersByPoll[clonedPoll.id] = {};
      saveState();
      broadcast('sync', getClientPayload());
      return sendJson(res, 201, { ok: true, poll: clonedPoll });
    } catch {
      return sendJson(res, 400, { error: 'Invalid JSON body' });
    }
  }

  // Switch active poll, toggle open/closed, or set timer (Admin protected)
  if (req.method === 'PATCH' && pathname === '/api/polls/active') {
    if (!isAuthorized(req)) return sendJson(res, 401, { error: 'Invalid Bearer Token' });
    try {
      const { pollId, open, durationSec } = JSON.parse(await readBody(req));
      const target = state.polls.find(p => p.id === pollId);
      if (!target) return sendJson(res, 404, { error: 'Poll not found' });
      state.activePollId = target.id;

      if (typeof durationSec === 'number') {
        if (durationSec > 0) {
          target.open = true;
          target.closesAt = Date.now() + durationSec * 1000;
        } else {
          target.closesAt = null;
        }
      }

      if (typeof open === 'boolean') {
        target.open = open;
        if (!open) target.closesAt = null;
      }

      saveState();
      broadcast('sync', getClientPayload());
      return sendJson(res, 200, { ok: true, poll: target });
    } catch {
      return sendJson(res, 400, { error: 'Invalid JSON body' });
    }
  }

  // Reset votes for a poll (Admin protected)
  if (req.method === 'POST' && pathname === '/api/polls/reset') {
    if (!isAuthorized(req)) return sendJson(res, 401, { error: 'Invalid Bearer Token' });
    try {
      const { pollId } = JSON.parse(await readBody(req));
      const target = state.polls.find(p => p.id === pollId);
      if (!target) return sendJson(res, 404, { error: 'Poll not found' });
      for (const opt of target.options) opt.votes = 0;
      target.closesAt = null;
      state.votersByPoll[target.id] = {};
      saveState();
      broadcast('sync', getClientPayload());
      return sendJson(res, 200, { ok: true, poll: target });
    } catch {
      return sendJson(res, 400, { error: 'Invalid JSON body' });
    }
  }

  // Delete a poll (Admin protected)
  if (req.method === 'DELETE' && pathname === '/api/polls') {
    if (!isAuthorized(req)) return sendJson(res, 401, { error: 'Invalid Bearer Token' });
    try {
      const { pollId } = JSON.parse(await readBody(req));
      const idx = state.polls.findIndex(p => p.id === pollId);
      if (idx === -1) return sendJson(res, 404, { error: 'Poll not found' });
      state.polls.splice(idx, 1);
      delete state.votersByPoll[pollId];
      if (state.activePollId === pollId) {
        state.activePollId = state.polls[0] ? state.polls[0].id : null;
      }
      saveState();
      broadcast('sync', getClientPayload());
      return sendJson(res, 200, { ok: true });
    } catch {
      return sendJson(res, 400, { error: 'Invalid JSON body' });
    }
  }

  // Vote on an option (one vote per browser per poll)
  if (req.method === 'POST' && pathname === '/api/vote') {
    try {
      const { pollId, optionId, voterId } = JSON.parse(await readBody(req));
      const cleanVoterId = String(voterId || '').trim().slice(0, 80);
      if (!cleanVoterId) {
        return sendJson(res, 400, { error: 'Missing browser voter ID' });
      }

      const poll = state.polls.find(p => p.id === pollId);
      if (!poll) return sendJson(res, 404, { error: 'Poll not found' });
      if (!poll.open || (poll.closesAt && Date.now() >= poll.closesAt)) {
        poll.open = false;
        poll.closesAt = null;
        saveState();
        broadcast('sync', getClientPayload());
        return sendJson(res, 403, { error: 'Voting is closed for this poll' });
      }

      const option = poll.options.find(o => o.id === optionId);
      if (!option) return sendJson(res, 404, { error: 'Option not found' });

      if (!state.votersByPoll[poll.id]) state.votersByPoll[poll.id] = {};
      const previousOptionId = state.votersByPoll[poll.id][cleanVoterId];

      if (previousOptionId === optionId) {
        return sendJson(res, 409, { error: 'This browser already voted for this option' });
      }
      if (previousOptionId) {
        return sendJson(res, 409, { error: 'This browser has already voted in this poll' });
      }

      option.votes += 1;
      state.votersByPoll[poll.id][cleanVoterId] = optionId;
      saveState();
      broadcast('sync', getClientPayload());
      return sendJson(res, 200, { ok: true, poll });
    } catch {
      return sendJson(res, 400, { error: 'Invalid JSON body' });
    }
  }

  // Switch vote to another option in the same poll
  if (req.method === 'PATCH' && pathname === '/api/vote') {
    try {
      const { pollId, optionId, voterId } = JSON.parse(await readBody(req));
      const cleanVoterId = String(voterId || '').trim().slice(0, 80);
      if (!cleanVoterId) return sendJson(res, 400, { error: 'Missing browser voter ID' });

      const poll = state.polls.find(p => p.id === pollId);
      if (!poll) return sendJson(res, 404, { error: 'Poll not found' });
      if (!poll.open || (poll.closesAt && Date.now() >= poll.closesAt)) {
        return sendJson(res, 403, { error: 'Voting is closed for this poll' });
      }

      const nextOption = poll.options.find(o => o.id === optionId);
      if (!nextOption) return sendJson(res, 404, { error: 'Option not found' });

      if (!state.votersByPoll[poll.id]) state.votersByPoll[poll.id] = {};
      const prevOptionId = state.votersByPoll[poll.id][cleanVoterId];
      if (!prevOptionId) return sendJson(res, 400, { error: 'No existing vote to change' });
      if (prevOptionId === optionId) return sendJson(res, 200, { ok: true, poll });

      const prevOption = poll.options.find(o => o.id === prevOptionId);
      if (prevOption && prevOption.votes > 0) prevOption.votes -= 1;
      nextOption.votes += 1;
      state.votersByPoll[poll.id][cleanVoterId] = optionId;

      saveState();
      broadcast('sync', getClientPayload());
      return sendJson(res, 200, { ok: true, poll });
    } catch {
      return sendJson(res, 400, { error: 'Invalid JSON body' });
    }
  }

  // Post a Q&A question
  if (req.method === 'POST' && pathname === '/api/questions') {
    try {
      const { author, text } = JSON.parse(await readBody(req));
      const cleanText = String(text || '').trim();
      if (!cleanText) return sendJson(res, 400, { error: 'Question cannot be empty' });

      const item = {
        id: `q-${crypto.randomUUID().slice(0, 6)}`,
        author: String(author || 'Guest').trim().slice(0, 24) || 'Guest',
        text: cleanText.slice(0, 280),
        upvotes: 1,
        answered: false,
        createdAt: new Date().toISOString()
      };
      state.questions.unshift(item);
      saveState();
      broadcast('sync', getClientPayload());
      return sendJson(res, 201, { ok: true, question: item });
    } catch {
      return sendJson(res, 400, { error: 'Invalid JSON body' });
    }
  }

  // Upvote a question
  if (req.method === 'POST' && pathname === '/api/questions/upvote') {
    try {
      const { questionId } = JSON.parse(await readBody(req));
      const q = state.questions.find(item => item.id === questionId);
      if (!q) return sendJson(res, 404, { error: 'Question not found' });
      q.upvotes += 1;
      saveState();
      broadcast('sync', getClientPayload());
      return sendJson(res, 200, { ok: true, question: q });
    } catch {
      return sendJson(res, 400, { error: 'Invalid JSON body' });
    }
  }

  // Mark question answered (Admin protected)
  if (req.method === 'PATCH' && pathname === '/api/questions/answered') {
    if (!isAuthorized(req)) return sendJson(res, 401, { error: 'Invalid Bearer Token' });
    try {
      const { questionId, answered } = JSON.parse(await readBody(req));
      const q = state.questions.find(item => item.id === questionId);
      if (!q) return sendJson(res, 404, { error: 'Question not found' });
      q.answered = Boolean(answered);
      saveState();
      broadcast('sync', getClientPayload());
      return sendJson(res, 200, { ok: true, question: q });
    } catch {
      return sendJson(res, 400, { error: 'Invalid JSON body' });
    }
  }

  // Delete a Q&A question (Admin protected)
  if (req.method === 'DELETE' && pathname === '/api/questions') {
    if (!isAuthorized(req)) return sendJson(res, 401, { error: 'Invalid Bearer Token' });
    try {
      const { questionId } = JSON.parse(await readBody(req));
      const idx = state.questions.findIndex(item => item.id === questionId);
      if (idx === -1) return sendJson(res, 404, { error: 'Question not found' });
      state.questions.splice(idx, 1);
      saveState();
      broadcast('sync', getClientPayload());
      return sendJson(res, 200, { ok: true });
    } catch {
      return sendJson(res, 400, { error: 'Invalid JSON body' });
    }
  }

  sendJson(res, 404, { error: 'Route not found' });
});

server.listen(PORT, () => {
  console.log(`\n🗳️  KOWIN v1.2 Live Poll & Q&A running at http://localhost:${PORT}`);
  console.log(`🔑 Admin Token: ${ADMIN_TOKEN}\n`);
});