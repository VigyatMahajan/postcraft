# PostCraft AI — Project Directory

This workspace is organized into three versions of **PostCraft AI**:

| Folder | Version | Status | Description |
|--------|---------|--------|-------------|
| [`postcraft/`](./postcraft) | **v1 (Active & Ready)** | Dependencies installed (`node_modules` ready) | Working social media agent with **Instagram**, **LinkedIn**, **Groq**, **Pollinations.ai**, **Free Stock**, **fal.ai**, **OpenAI**, and JSON scheduling (`db.json`). |
| [`postcraft-v2/`](./postcraft-v2) | **v2** | Structured from `files (1)` | Single-user SQLite backend (`better-sqlite3`), separated `routes/`, `services/`, `db/`, `middleware/`. Run `npm install` in `postcraft-v2/server` if you want to run v2. |
| [`postcraft-v3/`](./postcraft-v3) | **v3 (SaaS)** | Structured from `files (2)` | Multi-user SaaS backend with JWT auth, per-user SQLite config, multi-LLM support, and a separate `admin/` dashboard. Run `npm install` in `postcraft-v3/server` if you want to run v3. |

## Running the Active App (`postcraft/`)

```powershell
cd postcraft\server
npm start
```

Then open `http://localhost:5000` in your browser.
