# TechShift UAT

TechShift is an Express application with a PostgreSQL database. The server creates its tables at startup. Service-center accounts, tickets, products, conversations, and messages persist in PostgreSQL. Verification challenges and login sessions are stored in server memory and are cleared when the service restarts or sleeps.

## Free UAT hosting

The included [render.yaml](./render.yaml) configures a free Render web service. Use a Supabase free PostgreSQL project for persistent data; the app currently connects to Supabase through `DATABASE_URL`.

1. Push this repository to GitHub.
2. Create a Supabase project and copy the **Session pooler** connection string from **Connect**. Use this for Render instead of the direct database host, which may resolve to IPv6 that Render cannot reach. Keep the generated pooler username (usually `postgres.<project-ref>`, not just `postgres`), use your Supabase database password, keep `sslmode=require` in the URL, and URL-encode special characters in the password.
3. In Render, create a **Blueprint** from this repository and select the `render.yaml` file.
4. In the Render service's **Environment** settings, add:
   - `DATABASE_URL` — the Supabase connection string.
   - `PINGRAM_API_KEY` — your Pingram API key for real verification emails.
   - `PINGRAM_FROM_EMAIL` — an email sender address verified with Pingram.
5. Deploy or redeploy. The server will create the database tables on startup. Open the Render service URL to use the site. The service uses Render's `RENDER_EXTERNAL_URL` automatically when generating ticket confirmation links.

Never put database or Pingram credentials in source control or send them in chat. Enter secrets only in the hosting provider's environment settings.

Free services are suitable for UAT, not production: Render spins down its free web service after 15 minutes without inbound traffic, and a cold start can take about a minute. Supabase pauses free projects after one week of inactivity and has a 500 MB database limit. Render free instance hours are also limited and shared across the workspace. Check each provider's current plan terms before inviting testers.

## Run locally

Requirements: Node.js 18 or later and PostgreSQL.

Set `DATABASE_URL` to a PostgreSQL connection string, then run:

```powershell
npm.cmd install
npm.cmd start
```

Alternatively, configure `PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD`, and `PGDATABASE`. The site is served at `http://localhost:3000/`.

For real email/SMS verification, configure `PINGRAM_API_KEY` and, for email, `PINGRAM_FROM_EMAIL`. Email/SMS delivery may incur provider charges. Ticket confirmation emails include the ticket code and a link back to the public ticket-status page. `PUBLIC_BASE_URL` can override the public URL; otherwise the app uses Render's `RENDER_EXTERNAL_URL` or `http://localhost:3000`.

When a customer includes an email address on a ticket, TechShift emails the generated ticket code through Pingram. The ticket is saved even if email delivery fails, and the confirmation dialog reports the delivery result. SMS ticket notifications are not configured; phone numbers are saved as ticket contact information.

## Service-center password reset

On `service_login.html`, choose **Forgot password?**, enter the service-center store name, and use the one-time code sent to the registered email to set a new password. Reset codes expire after five minutes and are limited to five attempts. Passwords must contain at least eight characters. The new password is stored as a salted `scrypt` hash in PostgreSQL, and existing login sessions are invalidated.

## Data notes

- The hosted PostgreSQL database starts empty; the app creates its schema but does not copy data from an existing MySQL database or browser `localStorage`.
- Tickets selected for a registered service center reference its `service_accounts.id`; startup backfills matching tickets. Built-in or unregistered centers keep a null account reference and retain their stored display name.
- Service-center messaging is available between registered accounts. A conversation is shared by both participants, and each message is stored with its sender account ID. Logging in is required to access chats.
- Legacy manually added directory entries and cached profile data remain in browser storage, but are not used for messaging. Only registered service centers can participate in database-backed chats.
- The built-in TechFix Solutions and QuickRepair Hub demo entries are not shown in the customer directory.
- Existing browser-only chat histories and tickets are not imported automatically.

For UAT, use test accounts and synthetic customer details rather than real customer personal information.
