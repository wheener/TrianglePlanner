# TrianglePlanner Jira Proxy (Cloudflare Worker)

Optional serverless proxy so TrianglePlanner on GitHub Pages can talk to Jira Cloud without CORS blocks.

## Setup (optional, only needed for live Jira sync on GitHub Pages)

1. Create a free Cloudflare account at https://dash.cloudflare.com
2. Run inside `jira-worker/`:
   ```powershell
   npx wrangler login
   npx wrangler deploy
   ```
3. Copy the deployed `https://triangleplanner-jira-proxy.<your-subdomain>.workers.dev` URL
4. Update `ALLOWED_ORIGINS` in `wrangler.toml` if you host on a custom domain
