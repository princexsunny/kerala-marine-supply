require('dotenv').config();
const express = require('express');
const path = require('path');
const multer = require('multer');

const adminAuth = require('./middleware/adminAuth');
const session = require('./session');
const { isReady } = require('./firebase');
const authRoutes = require('./routes/auth');
const applyRoutes = require('./routes/apply');
const {
  router: mediaRoutes,
  publicRouter: mediaPublicRoutes,
  MAX_VIDEO_BYTES,
} = require('./routes/media');
const {
  router: ventureLinkRoutes,
  publicRouter: ventureLinkPublicRoutes,
} = require('./routes/ventureLinks');
const documentsRoutes = require('./routes/documents');
const { router: recordRoutes } = require('./routes/records');
const { router: roadmapRoutes } = require('./routes/roadmaps');
const { router: expenseRoutes } = require('./routes/expenses');
const applicationsRoutes = require('./routes/applications');
const projectExpenseRoutes = require('./routes/project-expenses');
const socialRoutes = require('./routes/social');

const app = express();
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const isProd = process.env.NODE_ENV === 'production';

// Render terminates TLS at its load balancer and forwards over HTTP, so
// without this req.protocol is always "http" and req.ip is the proxy's
// address. One hop — Render's LB — hence 1 rather than `true`.
app.set('trust proxy', 1);

// Deliberately NOT redirecting http->https or www->apex here: Render already
// does both for custom domains (it auto-creates the www record and redirects
// it to the root). Doing it again in the app is how you get redirect loops.

// Security headers. Kept hand-rolled rather than pulling in helmet — this is
// the full set that actually applies to a static site plus a small JSON API,
// and it avoids a dependency whose defaults would need overriding anyway.
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  // Opt out of Chrome's ad-tech APIs; nothing here uses them.
  res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), camera=(), interest-cohort=()');
  if (isProd) {
    // Only in production: sending HSTS from localhost would pin your browser
    // to https://localhost and make local development unreachable.
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
});

// JSON bodies carry base64-encoded files: a resume (2MB cap) or a batch of
// site photos. Base64 inflates by ~37%, so the limit must exceed the largest
// expected file by a wide margin — an 8MB photo arrives as ~11MB of JSON.
// The admin page also downscales images before sending, so real requests are
// far smaller than this ceiling; it exists so an unresized upload fails with
// a clear message instead of at the parser.
app.use(express.json({ limit: '25mb' }));

// Login / logout / session status. Public by necessity — this is how you get
// a session in the first place; /api/login does its own rate limiting.
app.use('/api', authRoutes);

// Public API — anyone with the apply-page link can submit an application.
app.use('/api', applyRoutes);

// Public read of the site's photos and video. This MUST be mounted before the
// adminAuth block below, or the homepage would get a 401 for every visitor who
// isn't signed in as admin — i.e. everyone. Only the read is public; uploading
// and deleting media stays behind adminAuth.
app.use('/api', mediaPublicRoutes);
app.use('/api', ventureLinkPublicRoutes);

// Public health check — used by admin.html's "server connected" dot.
app.get('/api/health', (req, res) => res.json({ ok: isReady() }));

// Admin-only API — site photos, document library, application review.
app.use('/api', adminAuth, mediaRoutes);
app.use('/api', adminAuth, ventureLinkRoutes);
app.use('/api', adminAuth, documentsRoutes);
app.use('/api', adminAuth, applicationsRoutes);
// Private working records — the boat yard funding sheet. Admin-only to read as
// well as write; there is no public half of this one.
app.use('/api', adminAuth, recordRoutes);
app.use('/api', adminAuth, projectExpenseRoutes);
app.use('/api', adminAuth, require('./routes/net-inventory'));
app.use('/api', adminAuth, require('./routes/net-sales'));
// Roadmaps — working notes and plans. Admin-only both ways; these are not
// published pages and much of what goes in them is commercially sensitive.
app.use('/api', adminAuth, roadmapRoutes);
// Expenses, repeating bills and loan EMIs. Admin-only both ways for the same
// reason as the funding sheet: what the business spends and what it owes is
// not public, and there is no half of this that could be.
app.use('/api', adminAuth, expenseRoutes);
// Social drafts, media, account connections and publishing are admin-only.
app.use('/api', adminAuth, socialRoutes);

// Admin.dc.html and admin-dashboard.html were removed — admin.html is the only
// admin page now. Old bookmarks and stale tabs still point at those URLs, and a
// 404 would look like the site is broken, so send them to the real page instead.
// Permanent, because these two are never coming back.
app.get(['/Admin.dc.html', '/admin-dashboard.html'], (req, res) =>
  res.redirect(301, '/admin.html')
);

// Pages that sit behind the same session as the admin API.
//
// boat-yard-split.html is on this list for a reason worth spelling out: it
// holds the yard's funding plan — the Kerala Financial Corporation loan
// amounts, the split between borrowed and own money, the EMI and the
// repayment schedule. express.static below serves everything in /public to
// anyone who asks, so a file dropped in there is on the open internet whether
// or not anything links to it. Guarding the route is what actually keeps it
// private; not linking to it is not a control.
const PRIVATE_PAGES = ['admin.html', 'kfc-amount-calculation.html', 'net-inventory.html', 'boat-yard-split.html', 'expense-calculator.html', 'expense-calculator-legacy.html', 'social-publisher.html'];

PRIVATE_PAGES.forEach((page) => {
  app.get('/' + page, adminAuth, (req, res) => {
    // Never let a proxy or the browser cache a signed-in page — a later
    // signed-out visitor on the same machine could otherwise be served it.
    res.setHeader('Cache-Control', 'no-store, private');
    // Nor let it be framed or indexed.
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.sendFile(path.join(PUBLIC_DIR, page));
  });
});

// Already signed in? Skip the login form.
app.get('/login.html', (req, res, next) => {
  if (session.isLoggedIn(req)) return res.redirect(302, '/admin.html');
  res.setHeader('Cache-Control', 'no-store, private');
  next();
});

// Everything else (index.html, careers.html, apply.html, design-system
// assets, images) is served as plain static files.
app.use(
  express.static(PUBLIC_DIR, {
    // None of these files are fingerprinted — site-media.js is always
    // "site-media.js" — so a long cache means a deploy quietly does nothing
    // for an hour: the browser keeps serving the previous version of the
    // script under the same name. That is exactly how a shipped fix can look
    // like it never shipped.
    //
    // Code and markup therefore revalidate on every request (cheap: the
    // response is a 304 with no body when nothing changed). Pictures and
    // fonts, whose contents don't change under a fixed name, keep a real
    // cache — the media the admin uploads is uniquely named per upload and
    // cached hard by Firebase, so it isn't affected by this at all.
    setHeaders: (res, filePath) => {
      if (/\.(html|js|css|svg|json)$/i.test(filePath)) {
        res.setHeader('Cache-Control', 'no-cache');
      } else {
        res.setHeader('Cache-Control', 'public, max-age=86400');
      }
    },
  })
);

// Unknown paths: send the site's own 404 rather than Express's stack-trace
// page. JSON for API paths so a bad fetch doesn't get an HTML body.
app.use((req, res) => {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ error: 'Not found' });
  }
  res.status(404).sendFile(path.join(PUBLIC_DIR, '404.html'), (err) => {
    if (err) res.status(404).type('txt').send('Not found');
  });
});

// Multer (file-too-large, etc.) and any other error lands here as JSON
// instead of Express's default HTML error page.
app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      // Multer doesn't report which limit was hit, and the two upload routes
      // have different ones — quoting a flat "200 MB" told video uploaders
      // their 160 MB file was under the limit when it wasn't. Read the ceiling
      // off the path instead so the number in the message is the real one.
      const isVideo = req.path.indexOf('/media/video') !== -1;
      const limitMb = isVideo ? Math.round(MAX_VIDEO_BYTES / 1024 / 1024) : 200;
      return res.status(413).json({ error: `That file is too large (${limitMb} MB maximum).` });
    }
    return res.status(400).json({ error: err.message });
  }
  // Body-parser rejects oversized JSON before any route runs. Reporting it as
  // a 500 (the old behaviour) made an ordinary "photo too big" look like a
  // server crash — say what actually happened and how much was sent.
  if (err && (err.type === 'entity.too.large' || err.status === 413)) {
    const mb = (n) => (n / 1024 / 1024).toFixed(1) + ' MB';
    console.warn('Rejected oversized body:', err.length, 'bytes (limit', err.limit + ')');
    return res.status(413).json({
      error:
        'That upload is too large' +
        (err.length ? ' (' + mb(err.length) + ' after encoding, limit ' + mb(err.limit) + ')' : '') +
        '. Try a smaller image, or upload one photo at a time.',
    });
  }
  console.error('Unhandled error:', err);
  res.status(500).json({ error: 'Something went wrong.' });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Kerala Marine Supply server listening on port ${PORT}`);
  if (!isReady()) {
    console.warn('Firebase is not configured yet — API routes will return 500 until .env is filled in (see .env.example).');
  }
});
