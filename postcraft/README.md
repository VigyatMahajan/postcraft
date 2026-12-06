# PostCraft AI — Instagram & LinkedIn

## Quick Start

1. Install server dependencies (already installed if `node_modules` is present):
   ```powershell
   cd postcraft/server
   npm install
   ```

2. Start the backend server:
   ```powershell
   npm start
   ```

3. Open the app in your browser:
   - Open `http://localhost:5000` directly (served by the backend), **or** open `postcraft/client/index_latest.html` via VS Code Live Server.

---

## Setting Up Instagram

1. You need an **Instagram Business or Creator account** linked to a Facebook Page, and a Meta Developer App with `instagram_basic`, `instagram_content_publish`, and `pages_show_list` permissions.
2. In the sidebar under **Instagram**:
   - Paste your **Instagram Access Token** and **Instagram Account ID** (numeric IG user ID).
   - Optionally click **🔑 Get 60-Day IG Token** to exchange a short-lived token using your **Meta App ID** and **Meta App Secret** (this also enables automatic token renewal).
3. Click **💾 Save & Sync All**.
4. **Important for Images:** Instagram's Graph API requires a public HTTP/HTTPS image URL. Use **Image Engine: ⚡ fal.ai Flux** (recommended), **🧪 Test Mode**, or set `PUBLIC_BASE_URL` in `postcraft/server/.env` (e.g. via ngrok) if using OpenAI `gpt-image-1`.

---

## Setting Up LinkedIn

1. In the [LinkedIn Developer Portal](https://www.linkedin.com/developers/), create an app and enable:
   - **Share on LinkedIn** (`w_member_social` scope)
   - **Sign In with LinkedIn using OpenID Connect** (`openid`, `profile` scopes)
2. Generate an OAuth 2.0 Access Token with `w_member_social` (and `profile` / `openid` for auto-fetching your URN).
3. In the sidebar under **LinkedIn**:
   - Paste your **LinkedIn Access Token**.
   - Click **🔍 Auto-Fetch LinkedIn URN** (or paste your `urn:li:person:...` / `urn:li:organization:...` URN manually).
4. Click **💾 Save & Sync All**.

---

## Testing Without Spending AI Credits

1. Toggle **🧪 Test Mode** ON in the sidebar.
2. Check **Instagram**, **LinkedIn**, or both.
3. Send any prompt in the chat — a test post card will appear immediately (even without Groq/OpenAI/fal.ai keys).
4. Edit the Instagram/LinkedIn captions in the tabs if needed, then click **✅ Approve & Post**.
