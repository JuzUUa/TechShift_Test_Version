# TechShift V6

V6 stores verified service-center accounts, repair tickets, ticket products, and service-center conversations and messages in MySQL. The server creates the required tables at startup. One-time verification challenges and active login sessions remain in server memory; restarting the server clears sessions but not MySQL data.

## Requirements

- Node.js 18 or later
- A running MySQL server

V6 connects directly to MySQL; phpMyAdmin is used to create and inspect the database, not to run the application. In phpMyAdmin, select the **SQL** tab and run:

```sql
CREATE DATABASE techshift CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER 'techshift_app'@'localhost' IDENTIFIED BY 'choose-a-strong-password';
GRANT ALL PRIVILEGES ON techshift.* TO 'techshift_app'@'localhost';
```

## Using Laragon

1. Start **MySQL** in Laragon, then open `http://localhost/phpmyadmin`.
2. In phpMyAdmin, open the **SQL** tab and run the SQL above. This creates the `techshift` database and a dedicated application user. V6 creates its tables automatically on first startup; you do not need to import a table schema.
3. In PowerShell, configure the connection and start V6. Use the same password you chose in the SQL above:

```powershell
cd C:\Users\User\TechShift\TechShift\TechShift_V7.2
$env:MYSQL_HOST = "localhost"
$env:MYSQL_PORT = "3306"
$env:MYSQL_USER = "techshift_app"
$env:MYSQL_PASSWORD = "choose-a-strong-password"
$env:MYSQL_DATABASE = "techshift"
npm.cmd install
npm.cmd start
```

Keep MySQL running and leave the server terminal open. Visit `http://localhost:3000/` to use the site. The app is served by its Node.js API, not Laragon's Apache document root; keep using port 3000 while Node is running.

If you prefer Laragon's default local MySQL account (`root` with a blank password), create the `techshift` database in phpMyAdmin and use these connection settings instead:

```powershell
$env:MYSQL_HOST = "localhost"
$env:MYSQL_PORT = "3306"
$env:MYSQL_USER = "root"
$env:MYSQL_PASSWORD = ""
$env:MYSQL_DATABASE = "techshift"
```

The database settings can also be left unset when using those defaults. If MySQL is unavailable or the credentials are incorrect, the API exits with a connection error rather than starting without persistence.

Configure `PINGRAM_API_KEY` and optionally `PINGRAM_FROM_EMAIL` before starting the server for real email/SMS verification. Set `PUBLIC_BASE_URL` to the public base URL of the deployed site (for example, `https://techshift.example.com`) so ticket confirmation links point to the correct site. It defaults to `http://localhost:3000` for local development. The email link opens the customer's ticket status page and automatically searches for that ticket. Keep credentials out of source control.

When a customer includes an email address on a ticket, TechShift emails the generated ticket code through Pingram. The ticket is saved even if email delivery fails, and the confirmation dialog reports the delivery result. SMS ticket notifications are not configured; the phone number is saved as ticket contact information until an SMS provider is integrated.

## Service-Center Password Reset

On `service_login.html`, choose **Forgot password?**, enter the service-center store name, and use the one-time code sent to the account's registered email to set a new password. Reset codes expire after five minutes and are limited to five attempts. Passwords must contain at least eight characters. The new password is stored as a salted `scrypt` hash in MySQL, and existing login sessions are invalidated.

## Persistence Notes

- Service-center accounts, tickets, ticket products, conversations, and messages survive server restarts in MySQL.
- Tickets selected for a registered service center reference its `service_accounts.id`; startup backfills existing matching tickets. Built-in or unregistered centers keep a null account reference and retain their stored display name.
- Service-center messaging is available between registered accounts. A conversation is shared by both participants, and each message is stored with its sender account ID. Logging in is required to access chats.
- Login sessions and pending verification codes are memory-only and must be recreated after a restart.
- Legacy manually added directory entries and cached profile data remain in browser storage, but are not used for messaging; only registered service centers can participate in database-backed chats.
- The built-in TechFix Solutions and QuickRepair Hub demo entries are no longer shown in the customer directory, including copies cached by an earlier version.
- Existing browser-only chat histories are not imported into MySQL.
- Tickets that were previously saved only in browser `localStorage` are not imported automatically; they remain in that browser until separately migrated.
