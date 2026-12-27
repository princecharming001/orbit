/**
 * k6: LT_STUDENTS (500) students with Orbit open at once, each on their own account. They arrive over LT_RAMP, then use
 * it for LT_HOLD: open it, pull what is new, look at a page every 8 to 20 seconds, with the app's own check for changes
 * beside it. The requests and their mix are the live site's (its request log, December 27 2026). Nothing here calls
 * Claude, Google or LinkedIn. Started by run.sh, against this computer only.
 */
import { check, sleep } from "k6";
import crypto from "k6/crypto";
import encoding from "k6/encoding";
import http from "k6/http";
import { Counter, Trend } from "k6/metrics";

const students = Number(__ENV.LT_STUDENTS || 500);
const servers = Number(__ENV.LT_SERVERS || 24);
const first = Number(__ENV.LT_API_PORT || 55800);
export const options = {
  scenarios: {
    students: {
      executor: "ramping-vus",
      startVUs: 0,
      stages: [
        { duration: __ENV.LT_RAMP || "20s", target: students },
        { duration: __ENV.LT_HOLD || "40s", target: students },
      ],
      gracefulRampDown: "5s",
    },
  },
  summaryTrendStats: ["med", "p(95)", "p(99)", "max"],
  thresholds: { mixed_up: ["count==0"], http_req_failed: ["rate<0.01"] },
};

const took = new Trend("took", true);
const failed = new Counter("failed");
// an answer that holds somebody else's data: never allowed
const mixedUp = new Counter("mixed_up");

const uuid = (s) => {
  const h = crypto.md5(s, "hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
};
const b64 = (o) => encoding.b64encode(JSON.stringify(o), "rawurl");
function token(u) {
  const now = Math.floor(Date.now() / 1000);
  const head = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({
    sid: uuid(`session-${u}`),
    sub: uuid(`student-${u}`),
    aud: "orbit",
    iat: now,
    exp: now + 3000,
  })}`;
  return `${head}.${crypto.hmac("sha256", __ENV.LT_SESSION_SECRET, head, "base64rawurl")}`;
}

/**
 * Nine in ten have used Orbit in this browser before: they hold everything up to now, so the first pull brings only what
 * is new. The tenth is on a new device and reads their whole network, a page at a time.
 */
const HELD = [
  "people",
  "person_identities",
  "organizations",
  "affiliations",
  "ties",
  "tie_scores",
  "threads",
  "messages",
  "goals",
  "recommendations",
];
const heldCursor = b64(
  Object.fromEntries(
    HELD.map((t) => [
      t,
      { t: new Date(Date.now() - 60000).toISOString(), k: "" },
    ]),
  ),
);

const me = {};
function ask(path, body, method = "POST") {
  // Supabase hands a request to any instance that is up
  const port = first + Math.floor(Math.random() * servers);
  const r = http.request(
    method,
    `http://127.0.0.1:${port}/orbit-api${path}`,
    method === "GET" ? null : JSON.stringify(body || {}),
    {
      headers: {
        authorization: `Bearer ${me.token}`,
        "content-type": "application/json",
      },
      tags: { name: path },
      timeout: "30s",
    },
  );
  took.add(r.timings.duration, { path });
  if (!check(r, { ok: (x) => x.status === 200 })) {
    failed.add(1, { path, status: String(r.status) });
    return undefined;
  }
  return r.json();
}

/** Every row that comes back must be this student's own. */
function mine(rows) {
  for (const r of rows || [])
    if (r.userId && r.userId !== me.id) mixedUp.add(1);
}
function isMe(answer) {
  const email = answer && (answer.email || (answer.user && answer.user.email));
  if (email && email !== `student${me.u}@example.com`) mixedUp.add(1);
}

function open() {
  const r = ask("/open", {
    asks: {
      "/auth/me": {},
      "/sync/status": {},
      "/notify/status": {},
      "/replies/list": {},
      "/linkedin/status": {},
      "/zoom/status": {},
      "/meet/status": {},
    },
  });
  if (r) isMe(r.answers["/auth/me"] && r.answers["/auth/me"].body);
  pull();
}
function pull() {
  const r = ask("/sync/pull", { cursor: me.cursor, limit: 500 });
  if (!r) return;
  for (const rows of Object.values(r.changes)) mine(rows);
  me.cursor = r.cursor;
  me.more = r.hasMore;
}
const person = () =>
  uuid(`${me.u}-person-${1 + Math.floor(Math.random() * 900)}`);

const pages = [
  [30, () => ask("/sync/status", {})],
  [12, () => pull()],
  [
    10,
    () => {
      isMe(ask("/auth/me", null, "GET"));
    },
  ],
  [9, () => ask("/paths/close-to", { targetPersonId: person() })],
  [8, () => ask("/replies/list", {})],
  [7, () => ask("/people/history", { personId: person() })],
  [7, () => ask("/scores/explain", { personId: person() })],
  [6, () => ask("/friends", {})],
  [5, () => ask("/friends/suggest", {})],
  [4, () => ask("/inbox/list", {})],
  [
    10,
    () =>
      ask("/sync/push", {
        changes: [
          {
            table: "goals",
            op: "upsert",
            id: uuid(`goal-${me.u}`),
            row: {
              kind: "recruiting",
              title: `Find a summer role ${Math.floor(Math.random() * 1000)}`,
            },
          },
        ],
      }),
  ],
];
const total = pages.reduce((n, [w]) => n + w, 0);

export default function () {
  if (!me.id) {
    me.u = __VU;
    me.id = uuid(`student-${me.u}`);
    me.token = token(me.u);
    if (me.u % 10) me.cursor = heldCursor;
    open();
    // a new device keeps pulling until it holds everything
    for (let i = 0; i < 12 && me.more; i++) pull();
    sleep(2 + Math.random() * 10);
    return;
  }
  let at = Math.random() * total;
  for (const [w, go] of pages) {
    at -= w;
    if (at <= 0) {
      go();
      break;
    }
  }
  sleep(8 + Math.random() * 12);
}

export function handleSummary(data) {
  const out = {
    [`${__ENV.LT_DIR}/${__ENV.LT_NAME || "run"}.json`]: JSON.stringify(data),
  };
  const m = data.metrics;
  const v = (k) => (m[k] ? m[k].values : {});
  const t = v("took");
  out.stdout =
    `\nstudents ${students}, function instances ${servers}\n` +
    `requests ${v("http_reqs").count} (${v("http_reqs").rate.toFixed(1)} a second), failed ${v("failed").count || 0}\n` +
    `typical ${Math.round(t.med)} ms, slowest 5% over ${Math.round(t["p(95)"])} ms, slowest 1% over ${Math.round(t["p(99)"])} ms\n` +
    `answers with another student's data: ${v("mixed_up").count || 0}\n`;
  return out;
}
