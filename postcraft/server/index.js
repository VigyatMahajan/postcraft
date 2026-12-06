require("dotenv").config();
const express = require("express");
const cors = require("cors");
const axios = require("axios");
const { v4: uuidv4 } = require("uuid");
const cron = require("node-cron");
const fs = require("fs");
const path = require("path");

const DB_FILE = path.join(__dirname, "db.json");
const UPLOADS_DIR = path.join(__dirname, "uploads");
const CLIENT_FILE = path.join(__dirname, "..", "client", "index_latest.html");

const instagram = require("./platforms/instagram");
const linkedin = require("./platforms/linkedin");
const twitter = require("./platforms/twitter");

const app = express();
app.use(cors());
app.use(express.json({ limit: "25mb" }));

if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}
app.use("/uploads", express.static(UPLOADS_DIR));

/* ================================
   DB HELPERS
================================ */

function loadDB() {
  if (!fs.existsSync(DB_FILE)) {
    fs.writeFileSync(DB_FILE, JSON.stringify({ scheduled: [] }, null, 2));
  }
  try {
    const raw = fs.readFileSync(DB_FILE, "utf8").trim();
    return raw ? JSON.parse(raw) : { scheduled: [] };
  } catch {
    return { scheduled: [] };
  }
}

function saveDB(data) {
  fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2));
}

/* ================================
   BASE64 IMAGE HOSTING HELPER
   If PUBLIC_BASE_URL is configured (e.g. ngrok), saves base64 data URI
   to /uploads so Instagram Graph API can fetch it via HTTPS URL.
================================ */

function maybeMaterializeDataUri(mediaUrl) {
  if (!mediaUrl || !mediaUrl.startsWith("data:image/")) return mediaUrl;
  const publicBase = (process.env.PUBLIC_BASE_URL || "").replace(/\/+$/, "");
  if (!publicBase) return mediaUrl;

  const match = mediaUrl.match(/^data:image\/([a-zA-Z0-9+.-]+);base64,(.+)$/);
  if (!match) return mediaUrl;

  const ext = match[1] === "jpeg" ? "jpg" : match[1].replace("+xml", "");
  const filename = `${Date.now()}-${uuidv4().slice(0, 8)}.${ext}`;
  fs.writeFileSync(path.join(UPLOADS_DIR, filename), Buffer.from(match[2], "base64"));
  return `${publicBase}/uploads/${filename}`;
}

/* ================================
   CLIENT ENTRYPOINT
================================ */

app.get("/", (req, res) => {
  if (fs.existsSync(CLIENT_FILE)) {
    return res.sendFile(CLIENT_FILE);
  }
  res.json({ status: "ok", service: "PostCraft AI Server" });
});

app.get("/health", (req, res) => {
  res.json({ status: "ok", timestamp: new Date().toISOString() });
});

/* ================================
   CONFIG & TOKEN ENDPOINTS
================================ */

app.post("/save-token", (req, res) => {
  const { token, expiry, accountId, metaAppId, metaAppSecret } = req.body;
  if (!token) return res.status(400).json({ error: "token required" });
  if (!accountId) return res.status(400).json({ error: "accountId required" });

  instagram.saveToken(
    token,
    expiry || Date.now() + 60 * 24 * 60 * 60 * 1000,
    accountId,
    metaAppId,
    metaAppSecret
  );

  res.json({ saved: true });
});

app.post("/save-config", (req, res) => {
  const { instagram: igCfg, linkedin: liCfg } = req.body || {};
  const saved = [];

  if (igCfg && (igCfg.token || igCfg.accountId)) {
    instagram.saveToken(
      igCfg.token || instagram.getLoadedToken() || null,
      igCfg.expiry || instagram.getLoadedExpiry() || Date.now() + 60 * 24 * 60 * 60 * 1000,
      igCfg.accountId || instagram.getLoadedAccountId() || null,
      igCfg.metaAppId || null,
      igCfg.metaAppSecret || null
    );
    saved.push("instagram");
  }

  if (liCfg && (liCfg.token || liCfg.authorUrn)) {
    linkedin.saveConfig(liCfg.token, liCfg.authorUrn);
    saved.push("linkedin");
  }

  if (saved.length === 0) {
    return res.status(400).json({ error: "No Instagram or LinkedIn configuration provided" });
  }

  res.json({ saved: true, platforms: saved });
});

app.post("/instagram/exchange", async (req, res) => {
  try {
    const { token, appId, appSecret, accountId } = req.body || {};
    const result = await instagram.exchangeShortLivedToken(token, appId, appSecret, accountId);
    res.json({
      success: true,
      token: result.token,
      expiry: result.expiry,
      days: result.days
    });
  } catch (err) {
    const msg = err.response?.data?.error?.message || err.message;
    res.status(400).json({ error: msg });
  }
});

app.post("/instagram/account", async (req, res) => {
  try {
    const info = await instagram.fetchAccountId(req.body?.token);
    res.json({ success: true, ...info });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post("/linkedin/profile", async (req, res) => {
  try {
    const profile = await linkedin.fetchAuthorProfile(req.body?.token);
    res.json({ success: true, ...profile });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post("/pollinations/generate", async (req, res) => {
  const { apiKey, prompt, type = "image", aspectRatio = "1:1", duration = 5 } = req.body || {};
  const key = (apiKey || process.env.POLLINATIONS_API_KEY || "").trim();

  if (!key) return res.status(400).json({ error: "Pollinations API Key is required (enter.pollinations.ai)" });
  if (!prompt) return res.status(400).json({ error: "Prompt is required" });

  const extractLinkUrl = (linkHeader) => {
    if (!linkHeader || typeof linkHeader !== "string") return null;
    const match = linkHeader.match(/<([^>]+)>;\s*rel="enclosure"/i);
    return match ? match[1] : null;
  };

  const extractAxiosError = (err) => {
    const raw = err.response?.data;
    if (Buffer.isBuffer(raw)) {
      try {
        const parsed = JSON.parse(raw.toString("utf8"));
        return parsed.error?.message || parsed.message || raw.toString("utf8");
      } catch {
        return raw.toString("utf8");
      }
    }
    if (raw && typeof raw === "object") {
      return raw.error?.message || raw.message || JSON.stringify(raw);
    }
    return err.message || "Pollinations API request failed";
  };

  try {
    if (type === "video") {
      const vidRes = await axios.get(
        `https://gen.pollinations.ai/video/${encodeURIComponent(prompt)}`,
        {
          params: {
            model: "alibaba/wan-2.2-fast,bytedance/seedance-2.0-fast,google/veo-3.1-fast",
            duration: parseInt(duration, 10) || 5,
            aspectRatio
          },
          headers: { Authorization: `Bearer ${key}` },
          responseType: "arraybuffer",
          timeout: 240000,
          maxContentLength: Infinity,
          maxBodyLength: Infinity
        }
      );

      const enclosureUrl = extractLinkUrl(vidRes.headers?.link);
      if (enclosureUrl) {
        return res.json({ success: true, url: enclosureUrl, type: "video" });
      }

      const filename = `${Date.now()}-${uuidv4().slice(0, 8)}.mp4`;
      fs.writeFileSync(path.join(UPLOADS_DIR, filename), Buffer.from(vidRes.data));
      const publicBase = (process.env.PUBLIC_BASE_URL || "").replace(/\/+$/, "");
      const localBase = `http://localhost:${process.env.PORT || 5000}`;
      return res.json({
        success: true,
        url: `${publicBase || localBase}/uploads/${filename}`,
        type: "video"
      });
    }

    // Image generation via OpenAI-compatible endpoint (returns public media.pollinations.ai URL)
    const modelsToTry = ["black-forest-labs/flux.1-schnell", "tongyi-mai/z-image-turbo"];
    let lastErr = null;

    for (const model of modelsToTry) {
      try {
        const imgRes = await axios.post(
          "https://gen.pollinations.ai/v1/images/generations",
          {
            prompt,
            model,
            size: "1024x1024",
            response_format: "url"
          },
          {
            headers: {
              Authorization: `Bearer ${key}`,
              "Content-Type": "application/json"
            },
            timeout: 120000
          }
        );

        const url = imgRes.data?.data?.[0]?.url || extractLinkUrl(imgRes.headers?.link);
        if (url) {
          return res.json({ success: true, url, model, type: "image" });
        }

        const b64 = imgRes.data?.data?.[0]?.b64_json;
        if (b64) {
          return res.json({ success: true, url: `data:image/png;base64,${b64}`, model, type: "image" });
        }
      } catch (err) {
        lastErr = err;
        // Stop immediately on auth / billing errors rather than retrying
        if (err.response?.status === 401 || err.response?.status === 402 || err.response?.status === 403) {
          throw err;
        }
      }
    }

    throw lastErr || new Error("Pollinations did not return an image");
  } catch (err) {
    const msg = extractAxiosError(err);
    console.error("❌ Pollinations error:", msg);
    res.status(err.response?.status || 400).json({ error: msg });
  }
});

/* ================================
   STATUS & DEBUG
================================ */

app.get("/status", (req, res) => {
  const igToken = instagram.getLoadedToken();
  const igAccountId = instagram.getLoadedAccountId();
  const igExpiry = instagram.getLoadedExpiry();
  const liToken = linkedin.getLoadedToken();
  const liUrn = linkedin.getLoadedAuthorUrn();

  const igDaysLeft = igExpiry ? Math.round((igExpiry - Date.now()) / 86400000) : null;

  res.json({
    instagram: {
      configured: Boolean(igToken && igAccountId),
      hasToken: Boolean(igToken),
      accountId: igAccountId || null,
      expiry: igExpiry ? new Date(igExpiry).toISOString() : null,
      daysLeft: igDaysLeft,
      expired: igExpiry ? Date.now() > igExpiry : false
    },
    linkedin: {
      configured: Boolean(liToken && liUrn),
      hasToken: Boolean(liToken),
      authorUrn: liUrn || null
    },
    publicBaseUrl: process.env.PUBLIC_BASE_URL || null
  });
});

app.get("/debug", (req, res) => {
  const db = loadDB();
  const dbToken = db.instagram?.token;
  res.json({
    memory: {
      hasToken: !!instagram.getLoadedToken?.(),
      accountId: instagram.getLoadedAccountId?.() || "not set",
      hasLinkedInToken: !!linkedin.getLoadedToken?.(),
      linkedInAuthorUrn: linkedin.getLoadedAuthorUrn?.() || "not set"
    },
    db: {
      tokenFirst20: dbToken ? dbToken.slice(0, 20) + "..." : "none",
      accountId: db.instagram?.accountId || "not set",
      expiry: db.instagram?.expiry ? new Date(db.instagram.expiry).toISOString() : "none",
      linkedInAuthorUrn: db.linkedin?.authorUrn || "not set",
      scheduledCount: db.scheduled?.length || 0
    }
  });
});

/* ================================
   PUBLISH HELPER
================================ */

async function dispatchToPlatforms({ platforms, mediaUrl, mediaType, captions }) {
  const resolvedUrl = maybeMaterializeDataUri(mediaUrl);
  const results = {};
  const errors = {};

  for (const p of platforms) {
    const caption = captions?.[p] ?? captions?.instagram ?? captions?.linkedin ?? "";
    try {
      if (p === "instagram") {
        results.instagram = await instagram.publish(resolvedUrl, caption, mediaType);
      } else if (p === "linkedin") {
        results.linkedin = await linkedin.publish(resolvedUrl, caption, mediaType);
      } else if (p === "twitter") {
        await twitter.publish(resolvedUrl, caption);
        results.twitter = { published: true };
      } else {
        errors[p] = `Unknown platform: ${p}`;
      }
    } catch (err) {
      const detail = err.response?.data?.error?.message || err.response?.data?.message || err.message;
      errors[p] = typeof detail === "object" ? JSON.stringify(detail) : detail;
      console.error(`❌ ${p} publish failed:`, errors[p]);
    }
  }

  return { results, errors };
}

/* ================================
   PUBLISH NOW
================================ */

app.post("/publish", async (req, res) => {
  try {
    const { platforms, imageUrl, mediaUrl, captions, mediaType } = req.body || {};
    const url = mediaUrl || imageUrl || null;

    if (!Array.isArray(platforms) || platforms.length === 0) {
      return res.status(400).json({ error: "Select at least one platform" });
    }

    if (!url && platforms.includes("instagram")) {
      return res.status(400).json({ error: "Instagram requires an image or video URL" });
    }

    console.log("📤 Publish request:", {
      platforms,
      mediaType,
      url: url ? (url.startsWith("data:") ? "[base64 data URI]" : url.slice(0, 60)) : "(text-only)"
    });

    const { results, errors } = await dispatchToPlatforms({
      platforms,
      mediaUrl: url,
      mediaType,
      captions
    });

    const posted = Object.keys(results);
    const failed = Object.keys(errors);

    if (posted.length === 0) {
      const firstError = errors[failed[0]] || "All selected platforms failed";
      return res.status(500).json({ error: firstError, errors });
    }

    res.json({
      success: true,
      partial: failed.length > 0,
      posted,
      failed,
      results,
      errors: failed.length ? errors : undefined
    });
  } catch (err) {
    const detail = err.response?.data || err.message;
    console.error("❌ Publish failed:", detail);
    res.status(500).json({ error: detail });
  }
});

/* ================================
   SCHEDULE POST
================================ */

app.post("/schedule", async (req, res) => {
  const { runAt, data } = req.body || {};

  if (!runAt || !data) return res.status(400).json({ error: "runAt and data required" });
  if (!Array.isArray(data.platforms) || data.platforms.length === 0) {
    return res.status(400).json({ error: "Select at least one platform" });
  }
  if (runAt <= Date.now()) return res.status(400).json({ error: "runAt must be in the future" });

  // Materialize data URI immediately if PUBLIC_BASE_URL is set, otherwise keep for LinkedIn
  const storedData = {
    ...data,
    mediaUrl: maybeMaterializeDataUri(data.mediaUrl || data.imageUrl || null)
  };

  const id = uuidv4();
  const db = loadDB();
  if (!Array.isArray(db.scheduled)) db.scheduled = [];
  db.scheduled.push({ id, runAt, data: storedData, status: "pending" });
  saveDB(db);

  console.log(`📅 Scheduled post ${id} for ${new Date(runAt).toLocaleString()} (${data.platforms.join(", ")})`);
  res.json({ scheduled: true, id });
});

app.get("/scheduled", (req, res) => {
  const db = loadDB();
  res.json({ scheduled: db.scheduled || [] });
});

app.delete("/scheduled/:id", (req, res) => {
  const db = loadDB();
  const list = db.scheduled || [];
  const before = list.length;
  db.scheduled = list.filter((p) => p.id !== req.params.id);

  if (db.scheduled.length === before) {
    return res.status(404).json({ error: "Post not found" });
  }

  saveDB(db);
  console.log(`🗑  Cancelled scheduled post ${req.params.id}`);
  res.json({ cancelled: true });
});

/* ================================
   CRON — FIRE SCHEDULED POSTS (every minute)
================================ */

cron.schedule("* * * * *", async () => {
  const now = Date.now();
  const db = loadDB();
  if (!Array.isArray(db.scheduled)) return;
  let changed = false;

  for (const post of db.scheduled) {
    if (post.status !== "pending") continue;
    if (now < post.runAt) continue;

    const { platforms = [], imageUrl, mediaUrl, captions, mediaType } = post.data || {};
    const url = mediaUrl || imageUrl || null;

    console.log(`⏰ Firing scheduled post ${post.id}...`);

    const { results, errors } = await dispatchToPlatforms({
      platforms,
      mediaUrl: url,
      mediaType,
      captions
    });

    const posted = Object.keys(results);
    const failed = Object.keys(errors);

    if (posted.length > 0 && failed.length === 0) {
      post.status = "done";
      post.publishedAt = Date.now();
      post.results = results;
      console.log(`✅ Scheduled post ${post.id} published.`);
    } else if (posted.length > 0) {
      post.status = "partial";
      post.publishedAt = Date.now();
      post.results = results;
      post.errors = errors;
      console.warn(`⚠️ Scheduled post ${post.id} partially published:`, errors);
    } else {
      post.status = "failed";
      post.error = Object.values(errors).join("; ") || "Publish failed";
      post.errors = errors;
      post.failedAt = Date.now();
      console.error(`❌ Scheduled post ${post.id} failed:`, post.error);
    }

    changed = true;
  }

  // Clean up finished posts older than 24h to keep db.json tidy
  db.scheduled = db.scheduled.filter((p) => {
    if (p.status === "pending") return true;
    const finishedAt = p.publishedAt || p.failedAt || 0;
    return Date.now() - finishedAt < 24 * 60 * 60 * 1000;
  });

  if (changed) saveDB(db);
});

/* ================================
   CRON — REFRESH INSTAGRAM TOKEN (daily at 3am)
================================ */

cron.schedule("0 3 * * *", async () => {
  console.log("🔄 Checking Instagram token...");
  try {
    await instagram.refreshLongLivedToken();
    console.log("✅ Instagram token refreshed");
  } catch (err) {
    console.warn("⚠️  Token refresh skipped:", err.message);
  }
});

/* ================================
   INIT
================================ */

instagram.loadStoredToken();
linkedin.loadStoredConfig();

const PORT = process.env.PORT || 5000;
app.listen(PORT, () => {
  console.log(`\n🚀 PostCraft AI Server running on http://localhost:${PORT}`);
  console.log(`📱 Open http://localhost:${PORT} in your browser\n`);
});
