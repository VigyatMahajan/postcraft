const axios = require("axios");
const fs = require("fs");
const path = require("path");
require("dotenv").config();

const DB_FILE = path.join(__dirname, "..", "db.json");
const GRAPH_URL = "https://graph.facebook.com/v19.0";

let PAGE_ACCESS_TOKEN = null;
let TOKEN_EXPIRY = 0;
let ACCOUNT_ID = null;
let META_APP_ID = null;
let META_APP_SECRET = null;

/* ================================
   DATABASE FUNCTIONS
================================ */

function loadDB() {
  if (!fs.existsSync(DB_FILE)) {
    fs.writeFileSync(
      DB_FILE,
      JSON.stringify(
        {
          scheduled: [],
          instagram: { token: null, expiry: 0 }
        },
        null,
        2
      )
    );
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
   LOAD STORED TOKEN
================================ */

function loadStoredToken() {
  const db = loadDB();
  if (db.instagram && db.instagram.token) {
    PAGE_ACCESS_TOKEN = db.instagram.token;
    TOKEN_EXPIRY = db.instagram.expiry || 0;
    ACCOUNT_ID = db.instagram.accountId || process.env.INSTAGRAM_ACCOUNT_ID || null;
    META_APP_ID = db.instagram.metaAppId || process.env.META_APP_ID || null;
    META_APP_SECRET = db.instagram.metaAppSecret || process.env.META_APP_SECRET || null;
    console.log("✅ Loaded Instagram token from DB");
  } else if (process.env.INSTAGRAM_ACCESS_TOKEN) {
    PAGE_ACCESS_TOKEN = process.env.INSTAGRAM_ACCESS_TOKEN;
    TOKEN_EXPIRY = Date.now() + 60 * 24 * 60 * 60 * 1000;
    ACCOUNT_ID = process.env.INSTAGRAM_ACCOUNT_ID || null;
    META_APP_ID = process.env.META_APP_ID || null;
    META_APP_SECRET = process.env.META_APP_SECRET || null;
    console.log("✅ Loaded Instagram token from .env");
  } else {
    console.warn("⚠️  No Instagram token found in DB or .env");
  }
}

/* ================================
   SAVE TOKEN
================================ */

function saveToken(token, expiry, accountId = null, metaAppId = null, metaAppSecret = null) {
  if (token) PAGE_ACCESS_TOKEN = token.trim();
  if (expiry !== undefined && expiry !== null) TOKEN_EXPIRY = expiry;
  if (accountId) ACCOUNT_ID = accountId.trim();
  if (metaAppId) META_APP_ID = metaAppId.trim();
  if (metaAppSecret) META_APP_SECRET = metaAppSecret.trim();

  const db = loadDB();
  db.instagram = {
    ...(db.instagram || {}),
    token: PAGE_ACCESS_TOKEN,
    expiry: TOKEN_EXPIRY,
    accountId: ACCOUNT_ID,
    ...(META_APP_ID ? { metaAppId: META_APP_ID } : {}),
    ...(META_APP_SECRET ? { metaAppSecret: META_APP_SECRET } : {})
  };
  saveDB(db);

  console.log(`✅ Instagram token saved. Account ID: ${ACCOUNT_ID || "not set"}`);
}

/* ================================
   EXCHANGE / REFRESH TOKEN
================================ */

async function exchangeShortLivedToken(shortToken, appId, appSecret, accountId = null) {
  if (!shortToken || !appId || !appSecret) {
    throw new Error("Short-lived token, Meta App ID, and Meta App Secret are required");
  }

  const response = await axios.get(`${GRAPH_URL}/oauth/access_token`, {
    params: {
      grant_type: "fb_exchange_token",
      client_id: appId.trim(),
      client_secret: appSecret.trim(),
      fb_exchange_token: shortToken.trim()
    }
  });

  const token = response.data.access_token;
  if (!token) throw new Error("Meta API did not return an access_token");

  const expiresIn = response.data.expires_in || 5184000; // 60 days default
  const expiry = Date.now() + expiresIn * 1000;

  saveToken(token, expiry, accountId || ACCOUNT_ID, appId, appSecret);
  return { token, expiry, expiresIn, days: Math.round(expiresIn / 86400) };
}

async function refreshLongLivedToken() {
  const appId = META_APP_ID || process.env.META_APP_ID;
  const appSecret = META_APP_SECRET || process.env.META_APP_SECRET;
  const sourceToken = process.env.INSTAGRAM_USER_TOKEN || PAGE_ACCESS_TOKEN;

  if (!appId || !appSecret || !sourceToken) {
    throw new Error(
      "Cannot refresh: META_APP_ID, META_APP_SECRET, and a token are required"
    );
  }

  const response = await axios.get(`${GRAPH_URL}/oauth/access_token`, {
    params: {
      grant_type: "fb_exchange_token",
      client_id: appId,
      client_secret: appSecret,
      fb_exchange_token: sourceToken
    }
  });

  const token = response.data.access_token;
  const expiry = Date.now() + (response.data.expires_in || 5184000) * 1000;

  saveToken(token, expiry);

  console.log("✅ Instagram token refreshed and saved");
  return token;
}

/* ================================
   GET TOKEN
================================ */

async function getPageAccessToken() {
  if (!PAGE_ACCESS_TOKEN) {
    throw new Error(
      "No Instagram access token. Save it via the UI config panel or set INSTAGRAM_ACCESS_TOKEN in .env"
    );
  }

  const FIVE_DAYS = 5 * 24 * 60 * 60 * 1000;
  const nearExpiry = TOKEN_EXPIRY > 0 && Date.now() > TOKEN_EXPIRY - FIVE_DAYS;

  if (nearExpiry && (META_APP_ID || process.env.META_APP_ID) && (META_APP_SECRET || process.env.META_APP_SECRET)) {
    console.log("Instagram token near expiry — refreshing...");
    return await refreshLongLivedToken();
  }

  return PAGE_ACCESS_TOKEN;
}

/* ================================
   DETECT VIDEO
================================ */

function isVideoUrl(url, mediaType) {
  if (mediaType === "video") return true;
  if (mediaType === "image") return false;
  const cleanPath = url.toLowerCase().split("?")[0];
  return cleanPath.endsWith(".mp4") || cleanPath.endsWith(".mov") || cleanPath.endsWith(".webm");
}

/* ================================
   POLL CONTAINER STATUS
================================ */

async function pollContainerStatus(containerId, token, maxWaitMs = 300000, interval = 2000) {
  const start = Date.now();

  while (Date.now() - start < maxWaitMs) {
    await new Promise((r) => setTimeout(r, interval));

    const res = await axios.get(`${GRAPH_URL}/${containerId}`, {
      params: { fields: "status_code,status", access_token: token }
    });

    const status = res.data.status_code;
    console.log(`Instagram container ${containerId} status: ${status}`);

    if (status === "FINISHED" || status === "PUBLISHED") return true;
    if (status === "ERROR" || status === "EXPIRED") {
      throw new Error(`Instagram container processing failed (${status}: ${res.data.status || "unknown"})`);
    }
  }

  throw new Error("Timed out waiting for Instagram media container");
}

/* ================================
   PUBLISH POST
================================ */

async function publish(mediaUrl, caption, mediaType = null) {
  const token = await getPageAccessToken();
  const accountId = ACCOUNT_ID || process.env.INSTAGRAM_ACCOUNT_ID;

  if (!accountId) throw new Error("Instagram Account ID not set — save it via the UI config panel");
  if (!mediaUrl) throw new Error("Media URL is missing");

  if (mediaUrl.startsWith("data:")) {
    throw new Error(
      "Instagram Graph API requires a public HTTP/HTTPS image URL (base64 data URIs are not accepted by Meta). Switch Image Engine to Pollinations/fal.ai or set PUBLIC_BASE_URL in server/.env."
    );
  }

  const isVideo = isVideoUrl(mediaUrl, mediaType);
  console.log(`📤 Instagram publishing as ${isVideo ? "REEL/VIDEO" : "IMAGE"}`);

  const containerPayload = isVideo
    ? { media_type: "REELS", video_url: mediaUrl, caption, share_to_feed: true, access_token: token }
    : { image_url: mediaUrl, caption, access_token: token };

  let containerRes;
  try {
    containerRes = await axios.post(`${GRAPH_URL}/${accountId}/media`, containerPayload);
  } catch (err) {
    const igError = err.response?.data?.error;
    console.error("❌ Instagram container error:", JSON.stringify(igError || err.message, null, 2));
    throw new Error(igError?.message || err.message);
  }

  const containerId = containerRes.data.id;
  console.log("📦 Instagram container created:", containerId);

  // Wait for Meta to finish downloading/processing BOTH images and videos
  console.log(`⏳ Waiting for Instagram ${isVideo ? "video" : "image"} container to finish...`);
  await pollContainerStatus(containerId, token, isVideo ? 300000 : 60000, isVideo ? 5000 : 2000);

  let publishRes;
  const maxPublishAttempts = 4;
  for (let attempt = 1; attempt <= maxPublishAttempts; attempt++) {
    try {
      publishRes = await axios.post(`${GRAPH_URL}/${accountId}/media_publish`, {
        creation_id: containerId,
        access_token: token
      });
      break;
    } catch (err) {
      const igError = err.response?.data?.error;
      const isNotReady = igError?.code === 9007 || igError?.error_subcode === 2207027;
      if (isNotReady && attempt < maxPublishAttempts) {
        console.log(`⏳ Media not propagated yet (attempt ${attempt}/${maxPublishAttempts}) — retrying in 3s...`);
        await new Promise((r) => setTimeout(r, 3000));
        continue;
      }
      console.error("❌ Instagram publish error:", JSON.stringify(igError || err.message, null, 2));
      throw new Error(igError?.error_user_msg || igError?.message || err.message);
    }
  }

  console.log("🎉 Instagram published:", publishRes.data.id);
  return { id: publishRes.data.id };
}

/* ================================
   ACCOUNT ID LOOKUP
================================ */

async function fetchAccountId(customToken = null) {
  const token = (customToken || PAGE_ACCESS_TOKEN || process.env.INSTAGRAM_ACCESS_TOKEN || "").trim();
  if (!token) {
    throw new Error("Instagram Access Token is required to look up your Account ID");
  }

  // 1. Try standard Facebook Pages -> instagram_business_account (User Access Token)
  try {
    const pagesRes = await axios.get(`${GRAPH_URL}/me/accounts`, {
      params: {
        fields: "id,name,instagram_business_account{id,username}",
        access_token: token
      },
      timeout: 15000
    });

    const pages = pagesRes.data?.data || [];
    const linked = pages.find((p) => p.instagram_business_account?.id);
    if (linked) {
      return {
        accountId: linked.instagram_business_account.id,
        username: linked.instagram_business_account.username || null,
        pageName: linked.name || null
      };
    }

    if (pages.length > 0) {
      throw new Error(
        `Found Facebook Page "${pages[0].name}", but no Instagram Business/Creator account is linked to it. Link your Instagram Professional account to this Page in Instagram / Meta Business Suite settings.`
      );
    }
  } catch (err) {
    const igErr = err.response?.data?.error;
    // Code 100 ("nonexisting field (accounts)") happens when the token is already a Page Access Token
    if (igErr && igErr.code !== 100 && err.response?.status !== 400) {
      throw new Error(igErr.message);
    }
    if (!err.response) throw err;
  }

  // 1b. If token is a Facebook Page Access Token, /me IS the Page itself
  try {
    const pageSelfRes = await axios.get(`${GRAPH_URL}/me`, {
      params: {
        fields: "id,name,instagram_business_account{id,username}",
        access_token: token
      },
      timeout: 15000
    });
    if (pageSelfRes.data?.instagram_business_account?.id) {
      return {
        accountId: pageSelfRes.data.instagram_business_account.id,
        username: pageSelfRes.data.instagram_business_account.username || null,
        pageName: pageSelfRes.data.name || null
      };
    }
  } catch {
    // continue to Business Portfolio & scope diagnostics
  }

  // 2. Fallback: Check Business Portfolios -> owned_pages
  try {
    const bizRes = await axios.get(`${GRAPH_URL}/me/businesses`, {
      params: {
        fields: "id,name,owned_pages{id,name,instagram_business_account{id,username}}",
        access_token: token
      },
      timeout: 15000
    });
    for (const biz of bizRes.data?.data || []) {
      const pages = biz.owned_pages?.data || [];
      const linked = pages.find((p) => p.instagram_business_account?.id);
      if (linked) {
        return {
          accountId: linked.instagram_business_account.id,
          username: linked.instagram_business_account.username || null,
          pageName: linked.name || null
        };
      }
    }
  } catch {
    // ignore fallback errors and report clear diagnostic below
  }

  // 3. Inspect token scopes to give exact guidance
  try {
    const dbg = await axios.get(`${GRAPH_URL}/debug_token`, {
      params: { input_token: token, access_token: token },
      timeout: 10000
    });
    const scopes = dbg.data?.data?.scopes || [];
    const missing = ["pages_show_list", "instagram_basic", "business_management"].filter(
      (s) => !scopes.includes(s)
    );
    if (missing.length > 0) {
      throw new Error(
        `Your token is missing required permissions: ${missing.join(", ")}. Regenerate the token in Graph API Explorer with those permissions checked and select your Page in the popup.`
      );
    }
  } catch (err) {
    if (err.message.includes("missing required permissions")) throw err;
  }

  throw new Error(
    "Meta returned 0 Facebook Pages for this token. Make sure: (1) your Instagram account is a Business/Creator account linked to a Facebook Page, (2) you selected that Page in the Graph API Explorer login popup, and (3) your Meta App has you listed as Admin/Developer/Tester."
  );
}

/* ================================
   EXPORTS
================================ */

exports.publish = publish;
exports.fetchAccountId = fetchAccountId;
exports.exchangeShortLivedToken = exchangeShortLivedToken;
exports.refreshLongLivedToken = refreshLongLivedToken;
exports.loadStoredToken = loadStoredToken;
exports.saveToken = saveToken;
exports.getLoadedToken = () => PAGE_ACCESS_TOKEN;
exports.getLoadedAccountId = () => ACCOUNT_ID || process.env.INSTAGRAM_ACCOUNT_ID || null;
exports.getLoadedExpiry = () => TOKEN_EXPIRY;
