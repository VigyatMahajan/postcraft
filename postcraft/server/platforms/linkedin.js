const axios = require("axios");
const fs = require("fs");
const path = require("path");
require("dotenv").config();

const DB_FILE = path.join(__dirname, "..", "db.json");

let ACCESS_TOKEN = null;
let AUTHOR_URN = null;

/* ================================
   DATABASE HELPERS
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
   CREDENTIALS MANAGEMENT
================================ */

function loadStoredConfig() {
  const db = loadDB();
  if (db.linkedin && (db.linkedin.token || db.linkedin.authorUrn)) {
    ACCESS_TOKEN = db.linkedin.token || process.env.LINKEDIN_ACCESS_TOKEN || null;
    AUTHOR_URN = db.linkedin.authorUrn || process.env.LINKEDIN_AUTHOR_URN || null;
    console.log("✅ Loaded LinkedIn config from DB");
  } else if (process.env.LINKEDIN_ACCESS_TOKEN || process.env.LINKEDIN_AUTHOR_URN) {
    ACCESS_TOKEN = process.env.LINKEDIN_ACCESS_TOKEN || null;
    AUTHOR_URN = process.env.LINKEDIN_AUTHOR_URN || null;
    console.log("✅ Loaded LinkedIn config from .env");
  } else {
    console.warn("⚠️  No LinkedIn credentials found in DB or .env");
  }
}

function saveConfig(token, authorUrn) {
  if (typeof token === "string" && token.trim()) {
    ACCESS_TOKEN = token.trim();
  }
  if (typeof authorUrn === "string" && authorUrn.trim()) {
    AUTHOR_URN = normalizeAuthorUrn(authorUrn.trim());
  }

  const db = loadDB();
  db.linkedin = {
    token: ACCESS_TOKEN,
    authorUrn: AUTHOR_URN
  };
  saveDB(db);

  console.log(`✅ LinkedIn config saved. Author URN: ${AUTHOR_URN || "not set"}`);
}

function normalizeAuthorUrn(urn) {
  if (!urn) return null;
  if (urn.startsWith("urn:li:")) return urn;
  return `urn:li:person:${urn}`;
}

function getCredentials() {
  const token = ACCESS_TOKEN || process.env.LINKEDIN_ACCESS_TOKEN;
  const authorUrn = normalizeAuthorUrn(AUTHOR_URN || process.env.LINKEDIN_AUTHOR_URN);

  if (!token) {
    throw new Error("LinkedIn Access Token not set — add it in the sidebar API Keys or .env");
  }
  if (!authorUrn) {
    throw new Error("LinkedIn Author URN not set — enter it or click 'Fetch URN' in the sidebar");
  }

  return { token, authorUrn };
}

/* ================================
   PROFILE / URN LOOKUP
================================ */

async function fetchAuthorProfile(customToken = null) {
  const token = (customToken || ACCESS_TOKEN || process.env.LINKEDIN_ACCESS_TOKEN || "").trim();
  if (!token) {
    throw new Error("LinkedIn Access Token is required to fetch your profile URN");
  }

  const headers = { Authorization: `Bearer ${token}` };

  // Try OpenID Connect /v2/userinfo first (standard for modern LinkedIn apps with 'profile' scope)
  try {
    const res = await axios.get("https://api.linkedin.com/v2/userinfo", { headers, timeout: 15000 });
    if (res.data?.sub) {
      return {
        id: res.data.sub,
        authorUrn: `urn:li:person:${res.data.sub}`,
        name: res.data.name || `${res.data.given_name || ""} ${res.data.family_name || ""}`.trim(),
        email: res.data.email || null
      };
    }
  } catch (err) {
    // Fallback to /v2/me if userinfo scope is not enabled
    if (err.response?.status !== 401 && err.response?.status !== 403 && err.response?.status !== 404) {
      throw new Error(extractLinkedInError(err));
    }
  }

  try {
    const res = await axios.get("https://api.linkedin.com/v2/me", { headers, timeout: 15000 });
    if (res.data?.id) {
      const name = [res.data.localizedFirstName, res.data.localizedLastName].filter(Boolean).join(" ");
      return {
        id: res.data.id,
        authorUrn: `urn:li:person:${res.data.id}`,
        name: name || null,
        email: null
      };
    }
    throw new Error("LinkedIn did not return a user ID");
  } catch (err) {
    throw new Error(extractLinkedInError(err));
  }
}

/* ================================
   MEDIA HELPERS
================================ */

function isVideoMedia(mediaUrl, mediaType) {
  if (mediaType === "video") return true;
  if (mediaType === "image") return false;
  if (!mediaUrl || mediaUrl.startsWith("data:image/")) return false;
  if (mediaUrl.startsWith("data:video/")) return true;
  const cleanPath = mediaUrl.toLowerCase().split("?")[0];
  return cleanPath.endsWith(".mp4") || cleanPath.endsWith(".mov") || cleanPath.endsWith(".webm");
}

async function resolveMediaBuffer(mediaUrl, isVideo) {
  if (mediaUrl.startsWith("data:")) {
    const match = mediaUrl.match(/^data:([^;]+);base64,(.+)$/);
    if (!match) {
      throw new Error("Invalid base64 data URI for LinkedIn media");
    }
    return {
      buffer: Buffer.from(match[2], "base64"),
      contentType: match[1] || (isVideo ? "video/mp4" : "image/png")
    };
  }

  const res = await axios.get(mediaUrl, {
    responseType: "arraybuffer",
    timeout: 120000,
    maxContentLength: Infinity,
    maxBodyLength: Infinity
  });

  const contentType =
    res.headers["content-type"]?.split(";")[0] ||
    (isVideo ? "video/mp4" : "image/jpeg");

  return {
    buffer: Buffer.from(res.data),
    contentType
  };
}

function extractLinkedInError(err) {
  const data = err.response?.data;
  if (data && typeof data === "object") {
    return data.message || data.error_description || JSON.stringify(data);
  }
  return err.message || "LinkedIn API request failed";
}

/* ================================
   LINKEDIN PUBLISH
================================ */

async function publish(mediaUrl, caption, mediaType = null) {
  const { token, authorUrn } = getCredentials();

  const headers = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    "X-Restli-Protocol-Version": "2.0.0"
  };

  try {
    // Text-only post if no media URL provided
    if (!mediaUrl) {
      const postRes = await axios.post(
        "https://api.linkedin.com/v2/ugcPosts",
        {
          author: authorUrn,
          lifecycleState: "PUBLISHED",
          specificContent: {
            "com.linkedin.ugc.ShareContent": {
              shareCommentary: { text: caption || "" },
              shareMediaCategory: "NONE"
            }
          },
          visibility: { "com.linkedin.ugc.MemberNetworkVisibility": "PUBLIC" }
        },
        { headers }
      );
      const postId = postRes.data?.id || postRes.headers?.["x-restli-id"] || "published";
      console.log("🎉 LinkedIn text post published:", postId);
      return { id: postId };
    }

    const isVideo = isVideoMedia(mediaUrl, mediaType);
    const recipe = isVideo
      ? "urn:li:digitalmediaRecipe:feedshare-video"
      : "urn:li:digitalmediaRecipe:feedshare-image";

    console.log(`📤 LinkedIn publishing as ${isVideo ? "VIDEO" : "IMAGE"}...`);

    // Step 1: Register media upload
    const registerRes = await axios.post(
      "https://api.linkedin.com/v2/assets?action=registerUpload",
      {
        registerUploadRequest: {
          recipes: [recipe],
          owner: authorUrn,
          serviceRelationships: [
            {
              relationshipType: "OWNER",
              identifier: "urn:li:userGeneratedContent"
            }
          ]
        }
      },
      { headers }
    );

    const uploadUrl =
      registerRes.data.value.uploadMechanism[
        "com.linkedin.digitalmedia.uploading.MediaUploadHttpRequest"
      ].uploadUrl;
    const asset = registerRes.data.value.asset;

    // Step 2: Resolve media buffer (supports both base64 data URI and HTTP URL) & upload binary
    const { buffer, contentType } = await resolveMediaBuffer(mediaUrl, isVideo);

    await axios.put(uploadUrl, buffer, {
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": contentType
      },
      maxBodyLength: Infinity,
      maxContentLength: Infinity,
      timeout: 120000
    });

    // Step 3: Create the UGC post with the uploaded media asset
    const postRes = await axios.post(
      "https://api.linkedin.com/v2/ugcPosts",
      {
        author: authorUrn,
        lifecycleState: "PUBLISHED",
        specificContent: {
          "com.linkedin.ugc.ShareContent": {
            shareCommentary: { text: caption || "" },
            shareMediaCategory: isVideo ? "VIDEO" : "IMAGE",
            media: [
              {
                status: "READY",
                description: { text: (caption || "").slice(0, 200) },
                media: asset,
                title: { text: "PostCraft AI" }
              }
            ]
          }
        },
        visibility: { "com.linkedin.ugc.MemberNetworkVisibility": "PUBLIC" }
      },
      { headers }
    );

    const postId = postRes.data?.id || postRes.headers?.["x-restli-id"] || asset;
    console.log("🎉 LinkedIn published:", postId);
    return { id: postId };
  } catch (err) {
    const msg = extractLinkedInError(err);
    console.error("❌ LinkedIn publish error:", msg);
    throw new Error(msg);
  }
}

exports.publish = publish;
exports.loadStoredConfig = loadStoredConfig;
exports.saveConfig = saveConfig;
exports.fetchAuthorProfile = fetchAuthorProfile;
exports.getLoadedToken = () => ACCESS_TOKEN || process.env.LINKEDIN_ACCESS_TOKEN || null;
exports.getLoadedAuthorUrn = () => normalizeAuthorUrn(AUTHOR_URN || process.env.LINKEDIN_AUTHOR_URN || null);
