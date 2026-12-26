# Unique Kids Zone CRM

Internal retail workspace built with Express, PostgreSQL, and a plain JavaScript browser app. No frontend build step is required. The interface uses the store logo with a purple and pink theme, a responsive two-column sign-in page, a light sidebar, and shared styling for forms, tables, and billing. Base components are in `public/styles.css`; branding is in `public/theme.css` and family/team workflows in `public/features.css`. The Overview page is rendered by `public/dashboard.js` and styled in `public/dashboard.css`, with compact navigation, live summary cards, daily priorities, real sales charts and useful empty states.

## Run locally

Requires Node.js 20 or later and PostgreSQL. Install dependencies with `npm ci`, copy `.env.example` to `.env`, and set the database URL, session secret, and initial admin credentials. Create the database named in `DATABASE_URL`, then run:

```sh
npm run seed
npx playwright install chromium --only-shell
npm start
```

Open http://localhost:3000, choose **Admin Login**, and sign in with `ADMIN_EMAIL` and `ADMIN_PASSWORD` from `.env`. Staff choose **Employee Login** and use their assigned employee credentials. Each option accepts only the matching account role; it never grants extra permissions. The login API requires `portal: "admin"` or `portal: "employee"` along with email and password. Seeding an existing admin does not reset their password. The Change password control (lock icon) in the header changes it.

`npm run dev` restarts the server when backend files change. `npm run db:init` applies the schema without importing the catalogue. `npm run backup` creates a PostgreSQL dump in `backups/` and requires `pg_dump` on the PATH.

### Deploy on Vercel

The production site is https://unique-company.vercel.app. Vercel runs the Express API, but the PostgreSQL database must be connected separately. A successful deployment alone does not create the database or admin account.

1. Connect a dedicated PostgreSQL database to the project's **Production** environment. The application reads `DATABASE_URL`; never use a localhost URL on Vercel.
2. Set a private, randomly generated `SESSION_SECRET` and `NODE_ENV=production` in Vercel's environment settings. Keep credentials out of Git.
3. For a new, empty store, apply the schema and seed with an explicitly configured `ADMIN_EMAIL` and `ADMIN_PASSWORD`. For an existing store, back up its database and restore that snapshot into an empty target instead; this preserves users, prices, stock, customers and invoices.
4. Redeploy after changing environment variables. Verify an admin login, `/api/auth/me`, the dashboard and the product list. `/api/health` checks the web process, not database readiness.

The production database is separate from this workspace's local database and the APK's offline database. New transactions do not automatically synchronize between them. Vercel's request-based functions also do not provide the persistent background scheduler described below. Uploaded files need durable storage, and server-side receipt PDF generation needs a deployment-compatible Chromium runtime.

### This workspace’s local instance

A project-specific PostgreSQL cluster was created in `.local/postgres`, listening on `127.0.0.1:55432`. The working database is `unique_kids_zone`; `unique_kids_zone_test` is reserved for automated tests. The generated `.env` contains the local admin credentials and session secret. Both `.env` and `.local/` are ignored by Git.

To restart this instance from the project directory:

```sh
pg_ctl -D .local/postgres -l .local/postgres.log -o '-h 127.0.0.1 -p 55432 -k /tmp' start
npm start
```

If PostgreSQL is already running, only run `npm start`. To stop the project database, run `pg_ctl -D .local/postgres stop`. The cluster uses local trust authentication for development; it is not a production database configuration.

## Available screens

- Sign-in, sign-out, password change, session restoration, and navigation based on the user’s permissions.
- Dashboard with daily sales, cash balance, outstanding credit, stock alerts, a seven-day sales chart, open/overdue team tasks and upcoming family celebrations.
- Products with actual catalogue photos, search, category/status/stock filters, pagination, create/edit, PNG/JPEG/WebP upload (5 MB maximum), image URL and Excel export.
- Inventory summary, recent movements, and additions to unassigned stock.
- Point of sale with barcode/name/SKU lookup, a cart, GST calculation, cash or customer credit, and a confirmation before completing a sale.
- Searchable invoices, printable branded receipts, PDF download and a WhatsApp sharing handoff.
- POS shows the product catalogue immediately with photos, prices, stock, category filters, paging and explicit Add buttons. Quantity controls update line amounts, GST and the total automatically. Enter a customer name and mobile directly on the bill, or select an existing customer to fill their saved details. New inline customer details are saved atomically with the completed invoice; a rejected sale leaves no customer or message record behind.
- Customers created through the optional POS family-details dialog are saved in Customers and selected on the bill. Profiles include contact details, multiple children and birthdates, annual or one-time occasions, WhatsApp consent, notes and purchase history.
- Employees & access: admin-only creation, temporary passwords, password resets, activation/deactivation, and per-module permissions. Existing sessions use current database permissions on every API request.
- Task board with employee assignment, priority, due dates and status. Staff see their assigned tasks and can change their status; task managers can assign and edit.
- Birthdays & occasions calendar for the next 30, 90 or 366 days.
- WhatsApp studio with greeting cards, scheduled campaign preparation, receipt sharing, message history, consent checks and manual send confirmation.
- Notifications and store settings.

The catalogue manifest contains 104 entries and 102 unique product names. The duplicate names are Small Duck Spiral Slide and Baby Nail Trimmer. Seeded products have **zero stock, unset prices, and pending verification status**. Verify each product, enter its selling price and GST, mark it active, and add actual stock before billing. The current local catalogue was subsequently prepared at the owner’s request with 102 distinct demo selling prices from ₹300 to ₹805 and 10 units per product. These are user-requested test values, not a physical stock count or verified retail pricing. The original catalogue values are backed up in `.local/catalogue-before-requested-prices.json`, and the quantity adjustments are recorded in the stock ledger. Seeding writes `IMPORT_REPORT.json` and preserves existing store settings.

### WhatsApp mode: no API

No Meta, Twilio or other sending API is configured. This is a **manual WhatsApp handoff**, not an automatic delivery integration. Admin can save an intended sender number as a reference in **WhatsApp studio → Sender & reminders**. The actual sender is the WhatsApp account signed in on the device; entering a number cannot authenticate or switch that account.

The running server checks once a minute and prepares opted-in customers' greetings on the occasion date and optionally an advance date (0–30 days). Dates use Asia/Kolkata. Repeated checks do not duplicate an annual greeting; February 29 birthdays fall on February 28 in non-leap years. The server must remain running on the relevant date; it does not backfill dates missed while offline. Campaigns can be prepared for today or a future date. Future campaigns cannot be opened early.

To share: preview a message, download its branded PNG greeting or receipt PDF, click **Open WhatsApp → Continue to WhatsApp**, attach the downloaded file, and press Send in WhatsApp. The greeting is an image, not an installed sticker pack. Then use **I sent this in WhatsApp** to record staff confirmation. The CRM does not verify delivery or send anything externally. Consent removal cancels pending messages and blocks sharing; the handoff uses the current customer number.

### Product photos

All 102 seeded products now have local photos matched to listings at https://uniquekidszone.com/shop/. The importer uses exact/unique prefix matches and explicit reviewed aliases for colour variants. Run `npm run catalogue:images` to fill missing photos; it preserves existing photos, prices, stock and status. Source URL and source product ID are stored per product, and `.local/catalogue-image-report.json` records the latest import. Back up `public/uploads/` alongside the database to preserve uploaded and imported photos.

### Retail receipts

Use **Invoices → Generate receipt** (or Point of sale), choose the receipt date and payment method, then complete the bill. Dates use Asia/Kolkata and cannot be in the future. The selected date is saved on the invoice, payment and accounting journal; the actual creation timestamp remains available for audit.

The receipt follows the supplied purple retail-invoice layout: logo, invoice/date/time/cashier strip, product photos, item amounts, discount, GST, total, payment strip, thank-you section and category footer. Item names, images and descriptions are snapshotted when billing. The item Amount column is quantity × unit price, before the discounts and GST shown below. Mixed tax rates are labelled rather than showing an invented single rate.

**UPI · payment received** requires a transaction reference and an explicit confirmation that payment was received. It records an existing payment; it does not initiate or verify a UPI transfer. Digital payments without a selected bank account post to **Digital payments clearing**, not cash. Credit invoices display Unpaid; only fully paid invoices show the green Paid label. Cancelled or returned invoices never show Paid.

The scannable QR opens **https://uniquekidszone.com/**. Store Settings includes the website, receipt email, address and phone. Receipt contact details come from these settings; sample contact information is not copied into the live store. The QR is a website QR, not a payment QR.

Print preview and the downloadable A4 PDF share `src/receipt.js` and `public/receipt.css`. The PDF renderer needs Chromium: run `npx playwright install chromium --only-shell` after installing dependencies. An existing compatible browser can be selected with `RECEIPT_BROWSER_PATH`. The renderer embeds local product images and blocks external network requests. Long receipts repeat table headers and continue onto additional pages.

POS selling prices are before GST. Cash sales record the exact bill total received; credit sales require a customer and create an outstanding balance. The browser interface offers Cash, UPI and Credit; card, split payments, refunds and cancellation remain backend-only workflows.

## Verification

### Android admin app

The signed installable release is `artifacts/Unique-Kids-Zone-Admin-v1.0.0.apk`. See [the Hindi setup guide](artifacts/APK-Guide.md). The Java Android host lives in `android/`, targets API 35 and supports API 26+. It bundles the mobile UI, original logo, product photos and a catalogue snapshot with the user-requested prices and stock. Credentials and customer records are not bundled.

The default **on-device workspace** uses IndexedDB with serialized, atomic snapshot writes. Admin creates a local email/password on first use. Password verification uses the platform Web Crypto PBKDF2 API; the password is never stored as plaintext. Bills, customers, stock, family dates, local team profiles and tasks persist on that device. Local employee profiles do not provision server accounts. Backups exclude the local owner's password and restore preserves the current owner. Due greeting preparation runs while the app is open; final WhatsApp sending is manual.

**Connected mode** is optional through More → Server connection. It requires a running updated CRM server and its admin credentials. `/api/mobile` enforces the administrator role server-side. Local and connected workspaces are separate: switching never merges or uploads local data. Server import/sync is not implemented. Local HTTP is supported for private Wi-Fi addresses; internet servers require HTTPS. The native host does not bypass certificate errors, does not expose a JavaScript object bridge, and only accepts native file-save prompts from the active trusted origin. File selection/saving uses Android document pickers; printing uses Android's print adapter. No storage permission or embedded login is needed.

Build with `npm run android:build`. Set `UKZ_JAVA_HOME` and `ANDROID_SDK_ROOT` for other machines; defaults use this Mac's JDK 17 and Android SDK. The Gradle wrapper is pinned to 8.14.3 and Android Gradle Plugin to 8.13.0. The first build creates the private release keystore and password file under `.local/android-signing/` with restrictive permissions. Back up that directory privately to sign compatible updates. Never distribute it with the APK. `public/mobile-seed.json` is the initial catalogue snapshot; existing installed local data is not overwritten by app updates.

Native implementation references: [Android WebView lifecycle and local app handling](https://developer.android.com/develop/ui/views/layout/webapps/managing-webview), [Android WebView printing API](https://developer.android.com/reference/android/webkit/WebView#createPrintDocumentAdapter(java.lang.String)).

Validation: release compilation and Android vital lint passed; APK signing was verified, and the archive was inspected for all 102 photos and absence of credentials. The 34 automated tests include mobile setup, billing, persistence, rollback, backup/restore, all module screens, and server-side admin-only access. Existing desktop/employee browser smoke checks also passed. Native emulator installation/printing could not be exercised on this Mac because the emulator required more free disk space; test the APK on an Android device before relying on its native file/print integrations.

```sh
npm test
```

This runs the frontend calculation and rendering-safety tests. The API integration suite is skipped unless `TEST_DATABASE_URL` is set:

```sh
TEST_DATABASE_URL=postgresql://ukz_dev@127.0.0.1:55432/unique_kids_zone_test npm test
```

The test database name must end in `_test`. Tests create their own temporary schema and remove it afterward. They exercise authentication, role separation, immediate employee permission changes, deactivation, task ownership, family records and rollback, duplicate phone handling, birthday boundaries/deduplication, consent and campaign scheduling, current-number WhatsApp handoffs, receipt PDF generation/pagination, QR decoding, selected receipt dates, UPI references and clearing entries, product uploads, cash and credit invoices, GST totals and stock movement rollback.

Desktop and mobile Chromium smoke checks were also run against a separate temporary schema, including product/customer entry, checkout, receipt print styles, stock additions, and settings. The machine-specific smoke script and screenshots are in `.local/`.

## Remaining work

The backend also has purchasing, suppliers, finance, racks/transfers, report exports, Excel import and backup routes whose full browser workflows are not included. Catalogue photos are matched to the live store; prices, tax and physical stock still require store verification. The current instance is a local development setup; production hosting, automatic external WhatsApp delivery and these additional modules are separate work.
