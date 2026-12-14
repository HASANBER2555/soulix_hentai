const express = require('express');
const multer = require('multer');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const app = express();
const PORT = process.env.PORT || 25294;

const OWNER_USERNAME = 'swar';
const OWNER_PASSWORD = process.env.OWNER_PASSWORD || 'swar!@!123';
const LEGACY_ADMIN_PIN = process.env.ADMIN_PIN || 'swar@!123!';

const DEFAULT_WEBHOOK_URL = 'https://discord.com/api/webhooks/1581008992300175440/M42nRMZlFk351B2bJsgGpuOUIEeBRMPKjHKtNwVRUPFFwFbs3mhOhhqGssbaasNhni8-';
const DISCORD_MENTION_ROLE_ID = (process.env.DISCORD_MENTION_ROLE_ID || '1581040239613317251').trim();
const ENV_WEBHOOK_URL = (process.env.DISCORD_WEBHOOK_URL || '').trim() || DEFAULT_WEBHOOK_URL;
const ENV_SITE_URL = (process.env.SITE_URL || '').trim().replace(/\/+$/, '');

const DATA_DIR = path.join(__dirname, 'data');
const UPLOADS_DIR = path.join(__dirname, 'uploads');
const DB_FILE = path.join(DATA_DIR, 'site-data.json');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOADS_DIR, { recursive: true });

const DEFAULT_WORK_TYPES = [
  { id: 'anime', name: 'أنمي', mediaMode: 'video', unitLabel: 'حلقة', isDefault: true },
  { id: 'manga', name: 'مانجا', mediaMode: 'pages', unitLabel: 'فصل', isDefault: true }
];

function slugifyTypeId(raw) {
  const cleaned = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned || `type_${Date.now()}`;
}

function normalizeWorkTypes(rawTypes) {
  const list = Array.isArray(rawTypes) ? rawTypes : [];
  const map = new Map();

  for (const def of DEFAULT_WORK_TYPES) {
    map.set(def.id, { ...def });
  }

  for (const item of list) {
    if (!item) continue;
    const id = slugifyTypeId(item.id || item.key || item.name);
    const name = String(item.name || item.label || id).trim();
    if (!name) continue;
    const existing = map.get(id);
    const mediaMode = item.mediaMode === 'video' ? 'video' : 'pages';
    const unitLabel = String(item.unitLabel || '').trim() || (mediaMode === 'video' ? 'حلقة' : 'فصل');
    map.set(id, {
      id,
      name,
      mediaMode,
      unitLabel,
      isDefault: existing ? existing.isDefault : false
    });
  }

  return Array.from(map.values());
}

function hashPassword(password, salt = null) {
  const actualSalt = salt || crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), actualSalt, 64).toString('hex');
  return `${actualSalt}:${hash}`;
}

function verifyPassword(password, storedHash) {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, originalHex] = storedHash.split(':');
  const derived = crypto.scryptSync(String(password), salt, 64);
  const original = Buffer.from(originalHex, 'hex');
  if (derived.length !== original.length) return false;
  return crypto.timingSafeEqual(derived, original);
}

function createDefaultOwnerUser() {
  return {
    id: 'usr_owner_swar',
    username: OWNER_USERNAME,
    usernameLower: OWNER_USERNAME.toLowerCase(),
    passwordHash: hashPassword(OWNER_PASSWORD),
    role: 'owner',
    createdAt: new Date().toISOString()
  };
}

const DEFAULT_DB = {
  settings: {
    siteName: 'منصة الأنمي والمانجا',
    logoUrl: '',
    bannerUrl: '',
    discordInviteUrl: 'https://discord.gg/sEnysNsNfp',
    visitors: 0,
    discordWebhookUrl: ''
  },
  workTypes: DEFAULT_WORK_TYPES,
  users: [createDefaultOwnerUser()],
  works: []
};

const activeSessions = new Map();

function issueToken(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  activeSessions.set(token, { userId, createdAt: Date.now() });
  return token;
}

function getTokenFromReq(req) {
  const authHeader = req.headers['authorization'] || '';
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    return authHeader.slice(7).trim();
  }
  return String(req.headers['x-auth-token'] || req.body?.authToken || '').trim();
}

function readDB() {
  if (!fs.existsSync(DB_FILE)) {
    const initial = JSON.parse(JSON.stringify(DEFAULT_DB));
    initial.users = [createDefaultOwnerUser()];
    initial.workTypes = normalizeWorkTypes(DEFAULT_WORK_TYPES);
    fs.writeFileSync(DB_FILE, JSON.stringify(initial, null, 2), 'utf8');
    return initial;
  }

  try {
    const raw = fs.readFileSync(DB_FILE, 'utf8');
    const parsed = JSON.parse(raw);

    let users = Array.isArray(parsed.users) ? parsed.users : [];
    const ownerIdx = users.findIndex(
      u => String(u.username || '').trim().toLowerCase() === OWNER_USERNAME.toLowerCase()
    );

    if (ownerIdx === -1) {
      users.unshift(createDefaultOwnerUser());
    } else {
      users[ownerIdx] = {
        ...users[ownerIdx],
        id: users[ownerIdx].id || 'usr_owner_swar',
        username: OWNER_USERNAME,
        usernameLower: OWNER_USERNAME.toLowerCase(),
        passwordHash: verifyPassword(OWNER_PASSWORD, users[ownerIdx].passwordHash)
          ? users[ownerIdx].passwordHash
          : hashPassword(OWNER_PASSWORD),
        role: 'owner'
      };
    }

    users = users.map((u, i) => ({
      id: u.id || `usr_${Date.now()}_${i}`,
      username: String(u.username || '').trim(),
      usernameLower: String(u.username || '').trim().toLowerCase(),
      passwordHash: u.passwordHash,
      role: String(u.username || '').trim().toLowerCase() === OWNER_USERNAME.toLowerCase()
        ? 'owner'
        : (u.role === 'publisher' ? 'publisher' : 'user'),
      createdAt: u.createdAt || new Date().toISOString()
    }));

    const workTypes = normalizeWorkTypes(parsed.workTypes);
    const ownerUser = users.find(u => u.role === 'owner');
    const works = (Array.isArray(parsed.works) ? parsed.works : []).map(w => ({
      ...w,
      ownerId: w.ownerId || (ownerUser ? ownerUser.id : 'usr_owner_swar'),
      ownerName: w.ownerName || OWNER_USERNAME,
      episodes: (Array.isArray(w.episodes) ? w.episodes : []).map(ep => ({
        ...ep,
        views: Number(ep.views || 0),
        likes: Number(ep.likes || 0)
      }))
    }));

    const db = {
      settings: { ...DEFAULT_DB.settings, ...(parsed.settings || {}) },
      workTypes,
      users,
      works
    };

    if (!Array.isArray(parsed.users) || !Array.isArray(parsed.workTypes)) {
      writeDB(db);
    }

    return db;
  } catch (err) {
    console.error('Error reading DB:', err);
    const fallback = JSON.parse(JSON.stringify(DEFAULT_DB));
    fallback.users = [createDefaultOwnerUser()];
    fallback.workTypes = normalizeWorkTypes(DEFAULT_WORK_TYPES);
    return fallback;
  }
}

function writeDB(data) {
  fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2), 'utf8');
}

function sanitizeUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    username: user.username,
    role: user.role,
    createdAt: user.createdAt
  };
}

function attachCurrentUser(req, res, next) {
  const db = readDB();
  const token = getTokenFromReq(req);
  if (token && activeSessions.has(token)) {
    const sess = activeSessions.get(token);
    const found = db.users.find(u => u.id === sess.userId);
    if (found) {
      req.currentUser = found;
      req.db = db;
      return next();
    }
  }
  req.currentUser = null;
  req.db = db;
  next();
}

function requireStaff(req, res, next) {
  if (req.currentUser && (req.currentUser.role === 'owner' || req.currentUser.role === 'publisher')) {
    return next();
  }
  const legacyPin = req.headers['x-admin-pin'] || req.body?.adminPin;
  if (legacyPin && String(legacyPin) === String(LEGACY_ADMIN_PIN)) {
    const owner = req.db.users.find(u => u.role === 'owner');
    req.currentUser = owner || createDefaultOwnerUser();
    return next();
  }
  return res.status(403).json({ error: 'لا تملك صلاحية الوصول لهذه اللوحة' });
}

function requireOwner(req, res, next) {
  if (req.currentUser && req.currentUser.role === 'owner') {
    return next();
  }
  const legacyPin = req.headers['x-admin-pin'] || req.body?.adminPin;
  if (legacyPin && String(legacyPin) === String(LEGACY_ADMIN_PIN)) {
    const owner = req.db.users.find(u => u.role === 'owner');
    req.currentUser = owner || createDefaultOwnerUser();
    return next();
  }
  return res.status(403).json({ error: 'هذا الإجراء متاح لحساب الأونر فقط' });
}

function canManageWork(user, work) {
  if (!user || !work) return false;
  if (user.role === 'owner') return true;
  if (user.role === 'publisher') {
    return String(work.ownerId) === String(user.id) ||
      String(work.ownerName || '').toLowerCase() === String(user.username || '').toLowerCase();
  }
  return false;
}

function getBaseUrl(req) {
  if (ENV_SITE_URL) return ENV_SITE_URL;
  const protoHeader = (req.get('x-forwarded-proto') || req.protocol || 'https').split(',')[0].trim();
  const host = (req.get('x-forwarded-host') || req.get('host') || '').split(',')[0].trim();
  if (!host) return '';
  return `${protoHeader}://${host}`;
}

function toAbsoluteUrl(maybeUrl, baseUrl) {
  if (!maybeUrl || typeof maybeUrl !== 'string') return '';
  const trimmed = maybeUrl.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (trimmed.startsWith('/') && baseUrl) return `${baseUrl}${trimmed}`;
  return '';
}

function isPublicHttpUrl(urlStr) {
  if (!urlStr) return false;
  try {
    const u = new URL(urlStr);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const h = u.hostname.toLowerCase();
    if (h === 'localhost' || h === '127.0.0.1' || h === '0.0.0.0' || h.endsWith('.local')) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function postEmbedPayload(webhookUrl, payload) {
  const response = await fetch(webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    const error = new Error(`Discord Webhook failed (${response.status}): ${errText}`);
    error.status = response.status;
    throw error;
  }
}

function resolveTypeLabel(typeId, workTypes = DEFAULT_WORK_TYPES) {
  const found = (workTypes || []).find(t => t.id === typeId);
  if (found && found.name) return found.name;
  if (typeId === 'manga') return 'مانجا';
  if (typeId === 'anime') return 'أنمي';
  return String(typeId || 'عمل');
}

async function sendDiscordWorkEmbed(work, settings, baseUrl, workTypes = DEFAULT_WORK_TYPES) {
  const webhookUrl = (settings.discordWebhookUrl || '').trim() || ENV_WEBHOOK_URL;
  if (!webhookUrl) {
    console.log('[Webhook] No webhook URL configured');
    return { sent: false, reason: 'no_webhook' };
  }

  const siteUrl = baseUrl || '';
  const workUrl = siteUrl ? `${siteUrl}/?work=${encodeURIComponent(work.id)}` : '';
  const absCover = toAbsoluteUrl(work.coverUrl, siteUrl);
  const typeLabel = resolveTypeLabel(work.type, workTypes);
  const storyText = (work.story || '').trim() || 'لا توجد نبذة مضافة.';
  const genresText = (work.genres || '').trim() || 'غير محدد';
  const roleMentionText = DISCORD_MENTION_ROLE_ID ? `<@&${DISCORD_MENTION_ROLE_ID}>` : undefined;
  const allowedMentions = DISCORD_MENTION_ROLE_ID
    ? { roles: [DISCORD_MENTION_ROLE_ID] }
    : undefined;

  const linksValue = workUrl && isPublicHttpUrl(workUrl)
    ? `[رابط العمل](${workUrl})${siteUrl && isPublicHttpUrl(siteUrl) ? ` • [رابط الموقع](${siteUrl})` : ''}`
    : (siteUrl && isPublicHttpUrl(siteUrl) ? `[رابط الموقع](${siteUrl})` : 'غير متوفر');

  const baseEmbed = {
    title: `${work.title} (${typeLabel})`,
    description: storyText.slice(0, 2000),
    color: 0xff6b00,
    fields: [
      {
        name: 'الاسم',
        value: String(work.title).slice(0, 256),
        inline: true
      },
      {
        name: 'النوع',
        value: typeLabel,
        inline: true
      },
      {
        name: 'التصنيفات',
        value: genresText.slice(0, 1024),
        inline: false
      },
      {
        name: 'الروابط',
        value: linksValue.slice(0, 1024),
        inline: false
      }
    ],
    footer: {
      text: settings.siteName || 'منصة الأنمي والمانجا'
    },
    timestamp: new Date().toISOString()
  };

  if (workUrl && isPublicHttpUrl(workUrl)) {
    baseEmbed.url = workUrl;
  }

  const embedWithImage = { ...baseEmbed };
  const hasImage = Boolean(absCover && isPublicHttpUrl(absCover));
  if (hasImage) {
    embedWithImage.image = { url: absCover };
  }

  const payload = {
    username: settings.siteName || 'منصة الأنمي والمانجا',
    ...(roleMentionText ? { content: roleMentionText } : {}),
    ...(allowedMentions ? { allowed_mentions: allowedMentions } : {}),
    embeds: [embedWithImage]
  };

  try {
    await postEmbedPayload(webhookUrl, payload);
    console.log(`[Webhook] Sent single message (mention+embed) for "${work.title}" (withImage=${hasImage})`);
    return { sent: true, withImage: hasImage };
  } catch (err) {
    console.error('[Webhook] First attempt failed:', err.message);
    if (hasImage) {
      console.log('[Webhook] Retrying single message without image...');
      await postEmbedPayload(webhookUrl, {
        username: settings.siteName || 'منصة الأنمي والمانجا',
        ...(roleMentionText ? { content: roleMentionText } : {}),
        ...(allowedMentions ? { allowed_mentions: allowedMentions } : {}),
        embeds: [baseEmbed]
      });
      console.log(`[Webhook] Sent single message without image for "${work.title}"`);
      return { sent: true, withImage: false, fallbackWithoutImage: true };
    }
    throw err;
  }
}

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOADS_DIR),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase().replace(/[^a-z0-9.]/g, '');
    const safeName = `${Date.now()}-${Math.round(Math.random() * 1e9)}${ext}`;
    cb(null, safeName);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 2 * 1024 * 1024 * 1024 }
});

app.use(express.json({ limit: '10mb' }));
app.use('/uploads', express.static(UPLOADS_DIR));
app.use(express.static(path.join(__dirname, 'public')));
app.use(attachCurrentUser);

app.post('/api/auth/register', (req, res) => {
  const rawUsername = String(req.body?.username || '').trim();
  const password = String(req.body?.password || '');

  if (rawUsername.length < 2 || rawUsername.length > 30) {
    return res.status(400).json({ error: 'اسم المستخدم يجب أن يكون بين حرفين و30 حرفاً' });
  }
  if (password.length < 6) {
    return res.status(400).json({ error: 'كلمة المرور يجب أن تكون 6 أحرف على الأقل' });
  }

  const normalized = rawUsername.toLowerCase();
  const exists = req.db.users.some(u => String(u.username || '').trim().toLowerCase() === normalized);
  if (exists) {
    return res.status(409).json({ error: 'هذا الاسم مستخدم بالفعل، اختر اسماً آخر' });
  }

  const newUser = {
    id: `usr_${Date.now()}_${Math.round(Math.random() * 1e6)}`,
    username: rawUsername,
    usernameLower: normalized,
    passwordHash: hashPassword(password),
    role: 'user',
    createdAt: new Date().toISOString()
  };

  req.db.users.push(newUser);
  writeDB(req.db);

  const token = issueToken(newUser.id);
  res.status(201).json({
    token,
    user: sanitizeUser(newUser)
  });
});

app.post('/api/auth/login', (req, res) => {
  const rawUsername = String(req.body?.username || '').trim();
  const password = String(req.body?.password || '');

  if (!rawUsername || !password) {
    return res.status(400).json({ error: 'أدخل اسم المستخدم وكلمة المرور' });
  }

  const normalized = rawUsername.toLowerCase();
  const user = req.db.users.find(u => String(u.username || '').trim().toLowerCase() === normalized);

  if (!user || !verifyPassword(password, user.passwordHash)) {
    return res.status(401).json({ error: 'اسم المستخدم أو كلمة المرور غير صحيحة' });
  }

  const token = issueToken(user.id);
  res.json({
    token,
    user: sanitizeUser(user)
  });
});

app.post('/api/auth/logout', (req, res) => {
  const token = getTokenFromReq(req);
  if (token) activeSessions.delete(token);
  res.json({ ok: true });
});

app.get('/api/auth/me', (req, res) => {
  res.json({
    user: req.currentUser ? sanitizeUser(req.currentUser) : null
  });
});

app.get('/api/owner/users', requireOwner, (req, res) => {
  const list = req.db.users.map(u => sanitizeUser(u));
  res.json({ users: list });
});

app.put('/api/owner/users/:userId/role', requireOwner, (req, res) => {
  const targetRole = req.body?.role === 'publisher' ? 'publisher' : 'user';
  const target = req.db.users.find(u => u.id === req.params.userId);

  if (!target) {
    return res.status(404).json({ error: 'الحساب غير موجود' });
  }
  if (target.role === 'owner' || String(target.username || '').toLowerCase() === OWNER_USERNAME.toLowerCase()) {
    return res.status(400).json({ error: 'لا يمكن تغيير رتبة حساب الأونر' });
  }

  target.role = targetRole;
  writeDB(req.db);
  res.json({ user: sanitizeUser(target) });
});

app.post('/api/owner/types', requireOwner, (req, res) => {
  const name = String(req.body?.name || '').trim();
  if (!name) {
    return res.status(400).json({ error: 'اكتب اسم النوع الجديد' });
  }

  const mediaMode = req.body?.mediaMode === 'video' ? 'video' : 'pages';
  const unitLabel = String(req.body?.unitLabel || '').trim() || (mediaMode === 'video' ? 'حلقة' : 'فصل');
  const rawId = req.body?.id ? slugifyTypeId(req.body.id) : slugifyTypeId(name);
  const id = rawId || `type_${Date.now()}`;

  if (req.db.workTypes.some(t => t.id === id)) {
    return res.status(409).json({ error: 'هذا المعرّف موجود مسبقاً، اختر اسماً أو معرّفاً مختلفاً' });
  }

  const newType = {
    id,
    name,
    mediaMode,
    unitLabel,
    isDefault: false
  };

  req.db.workTypes.push(newType);
  writeDB(req.db);
  res.status(201).json({ type: newType, workTypes: req.db.workTypes });
});

app.delete('/api/owner/types/:typeId', requireOwner, (req, res) => {
  const typeId = req.params.typeId;
  const target = req.db.workTypes.find(t => t.id === typeId);
  if (!target) {
    return res.status(404).json({ error: 'النوع غير موجود' });
  }
  if (target.isDefault) {
    return res.status(400).json({ error: 'لا يمكن حذف الأنواع الأساسية (أنمي / مانجا)' });
  }

  req.db.workTypes = req.db.workTypes.filter(t => t.id !== typeId);
  writeDB(req.db);
  res.json({ ok: true, workTypes: req.db.workTypes });
});

app.get('/api/state', (req, res) => {
  const db = readDB();
  const { discordWebhookUrl, ...publicSettings } = db.settings || {};
  res.json({
    settings: {
      ...publicSettings,
      webhookConfigured: Boolean(ENV_WEBHOOK_URL || discordWebhookUrl)
    },
    workTypes: db.workTypes,
    currentUser: req.currentUser ? sanitizeUser(req.currentUser) : null,
    works: db.works
  });
});

app.post('/api/visit', (req, res) => {
  const db = readDB();
  db.settings.visitors = Number(db.settings.visitors || 0) + 1;
  writeDB(db);
  res.json({ visitors: db.settings.visitors });
});

app.post('/api/works/:workId/episodes/:epId/view', (req, res) => {
  const db = readDB();
  const work = db.works.find(w => w.id === req.params.workId);
  if (!work) return res.status(404).json({ error: 'العمل غير موجود' });

  const ep = (work.episodes || []).find(e => e.id === req.params.epId);
  if (!ep) return res.status(404).json({ error: 'الحلقة أو الفصل غير موجود' });

  ep.views = Number(ep.views || 0) + 1;
  work.views = (work.episodes || []).reduce((sum, item) => sum + Number(item.views || 0), 0);
  writeDB(db);
  res.json({ views: work.views, episodeViews: ep.views });
});

app.post('/api/works/:workId/episodes/:epId/like', (req, res) => {
  const liked = Boolean(req.body?.liked);
  const db = readDB();
  const work = db.works.find(w => w.id === req.params.workId);
  if (!work) return res.status(404).json({ error: 'العمل غير موجود' });

  const ep = (work.episodes || []).find(e => e.id === req.params.epId);
  if (!ep) return res.status(404).json({ error: 'الحلقة أو الفصل غير موجود' });

  const current = Number(ep.likes || 0);
  ep.likes = liked ? current + 1 : Math.max(0, current - 1);
  writeDB(db);
  res.json({ episodeLikes: ep.likes });
});

app.post('/api/works/:workId/like', (req, res) => {
  const liked = Boolean(req.body?.liked);
  const db = readDB();
  const work = db.works.find(w => w.id === req.params.workId);
  if (!work) return res.status(404).json({ error: 'العمل غير موجود' });

  const current = Number(work.likes || 0);
  work.likes = liked ? current + 1 : Math.max(0, current - 1);
  writeDB(db);
  res.json({ likes: work.likes });
});

app.post('/api/upload', requireStaff, (req, res) => {
  upload.single('file')(req, res, (err) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({ error: 'حجم الملف كبير جداً (الحد الأقصى 2GB)' });
      }
      return res.status(400).json({ error: `فشل رفع الملف: ${err.message}` });
    }
    if (!req.file) return res.status(400).json({ error: 'لم يتم اختيار ملف' });
    res.json({ url: `/uploads/${req.file.filename}` });
  });
});

app.post('/api/upload-multiple', requireStaff, (req, res) => {
  upload.array('files', 100)(req, res, (err) => {
    if (err) {
      return res.status(400).json({ error: `فشل رفع الصور: ${err.message}` });
    }
    const files = req.files || [];
    if (!files.length) return res.status(400).json({ error: 'لم يتم اختيار صور' });
    const urls = files.map(f => `/uploads/${f.filename}`);
    res.json({ urls });
  });
});

app.put('/api/settings', requireOwner, (req, res) => {
  const db = req.db;
  const nextSettings = req.body?.settings || {};
  db.settings = {
    siteName: typeof nextSettings.siteName === 'string' && nextSettings.siteName.trim()
      ? nextSettings.siteName.trim()
      : db.settings.siteName,
    logoUrl: typeof nextSettings.logoUrl === 'string' ? nextSettings.logoUrl : db.settings.logoUrl,
    bannerUrl: typeof nextSettings.bannerUrl === 'string' ? nextSettings.bannerUrl : db.settings.bannerUrl,
    discordInviteUrl: typeof nextSettings.discordInviteUrl === 'string'
      ? nextSettings.discordInviteUrl.trim()
      : (db.settings.discordInviteUrl ?? DEFAULT_DB.settings.discordInviteUrl),
    visitors: nextSettings.visitors !== undefined && nextSettings.visitors !== ''
      ? Math.max(0, Number(nextSettings.visitors) || 0)
      : Number(db.settings.visitors || 0),
    discordWebhookUrl: typeof nextSettings.discordWebhookUrl === 'string'
      ? nextSettings.discordWebhookUrl.trim()
      : (db.settings.discordWebhookUrl || '')
  };
  writeDB(db);
  const { discordWebhookUrl, ...safeSettings } = db.settings;
  res.json({
    ...safeSettings,
    webhookConfigured: Boolean(ENV_WEBHOOK_URL || discordWebhookUrl)
  });
});

app.post('/api/works', requireStaff, async (req, res) => {
  const db = req.db;
  const incoming = req.body?.work;
  if (!incoming || !incoming.title || !incoming.type) {
    return res.status(400).json({ error: 'بيانات العمل غير مكتملة' });
  }

  const work = {
    ...incoming,
    id: incoming.id || `wrk_${Date.now()}_${Math.round(Math.random() * 1e6)}`,
    ownerId: req.currentUser.id,
    ownerName: req.currentUser.username,
    episodes: Array.isArray(incoming.episodes) ? incoming.episodes : []
  };

  db.works.unshift(work);
  writeDB(db);

  let webhookStatus = { sent: false };
  try {
    webhookStatus = await sendDiscordWorkEmbed(work, db.settings, getBaseUrl(req), db.workTypes);
  } catch (err) {
    console.error('[Webhook] Final error:', err.message);
    webhookStatus = { sent: false, error: err.message };
  }

  res.status(201).json({ work, webhook: webhookStatus });
});

app.put('/api/works/:workId', requireStaff, (req, res) => {
  const db = req.db;
  const idx = db.works.findIndex(w => w.id === req.params.workId);
  if (idx === -1) return res.status(404).json({ error: 'العمل غير موجود' });

  const existing = db.works[idx];
  if (!canManageWork(req.currentUser, existing)) {
    return res.status(403).json({ error: 'لا يمكنك تعديل عمل أضافه ناشر آخر' });
  }

  const patch = { ...(req.body?.work || {}) };
  delete patch.ownerId;
  delete patch.ownerName;

  db.works[idx] = { ...existing, ...patch };
  writeDB(db);
  res.json(db.works[idx]);
});

app.delete('/api/works/:workId', requireStaff, (req, res) => {
  const db = req.db;
  const target = db.works.find(w => w.id === req.params.workId);
  if (!target) return res.status(404).json({ error: 'العمل غير موجود' });

  if (!canManageWork(req.currentUser, target)) {
    return res.status(403).json({ error: 'لا يمكنك حذف عمل أضافه ناشر آخر' });
  }

  db.works = db.works.filter(w => w.id !== req.params.workId);
  writeDB(db);
  res.json({ ok: true });
});

app.put('/api/works/:workId/episodes', requireStaff, (req, res) => {
  const db = req.db;
  const work = db.works.find(w => w.id === req.params.workId);
  if (!work) return res.status(404).json({ error: 'العمل غير موجود' });

  if (!canManageWork(req.currentUser, work)) {
    return res.status(403).json({ error: 'لا يمكنك إدارة حلقات أو فصول عمل أضافه ناشر آخر' });
  }

  const episodes = Array.isArray(req.body?.episodes) ? req.body.episodes : [];
  work.episodes = episodes.map((ep, index) => ({
    ...ep,
    order: ep.order !== undefined && ep.order !== '' ? Number(ep.order) : index + 1,
    views: Number(ep.views || 0),
    likes: Number(ep.likes || 0)
  })).sort((a, b) => a.order - b.order);

  work.views = work.episodes.reduce((sum, item) => sum + Number(item.views || 0), 0);
  writeDB(db);
  res.json(work);
});

app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

const server = app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});

server.requestTimeout = 0;
server.headersTimeout = 10 * 60 * 1000;
server.keepAliveTimeout = 120 * 1000;
