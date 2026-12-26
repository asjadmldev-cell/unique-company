# Unique Kids Zone CRM

Internal retail workspace built with Express, PostgreSQL, and a plain JavaScript browser app. No frontend build step is required. The interface uses the store logo with a purple and pink theme, a responsive two-column sign-in page, a light sidebar, and shared styling for forms, tables, and billing. Base components are in `public/styles.css`; branding is in `public/theme.css` and family/team workflows in `public/features.css`. The Overview page is rendered by `public/dashboard.js` and styled in `public/dashboard.css`, with compact navigation, live summary cards, daily priorities, real sales charts and useful empty states.

## Run locally

Requires Node.js 22.17 or later (Node 24+ recommended for serverless receipt PDFs) and PostgreSQL. Install dependencies with `npm ci`, copy `.env.example` to `.env`, and set the database URL, session secret, and initial admin credentials. Create the database named in `DATABASE_URL`, then run:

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

The production database is separate from this workspace's development database and the old 1.0.0 APK's offline database. The connected 1.2.0 APK uses the production website directly; its transactions are shared with the website. Vercel's request-based functions also do not provide the persistent background scheduler described below. Uploaded product photos are stored in PostgreSQL. Receipt PDFs use a bundled serverless Chromium runtime on Vercel.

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

### Unique Kids Zone Android app

The signed release is `artifacts/Unique-Kids-Zone-v1.4.1.apk`. See [the Hindi setup guide](artifacts/APK-Guide.md). Its launcher name, icon and loading screen use the Unique Kids Zone brand. It opens `https://unique-company.vercel.app/?app=admin` directly and uses the website's administrator account and PostgreSQL data. Password changes on the website apply to subsequent app logins. No password, customer records or catalogue snapshot is embedded in this release.

Billing, customers, products, stock and staff management use the same live API as the website. The app opens the current website UI on launch; use **More → Website & updates → Refresh app** to reload an already open app after a website deployment. Returning to the app refreshes the current view when there is no unfinished bill or open form. Internet is required; it does not create a separate offline store. Uploaded product photos persist in PostgreSQL, including when used in receipt PDFs.

`/api/mobile` enforces administrator access server-side. The native host allows only the configured HTTPS site inside the WebView, opens external links in their corresponding apps, rejects invalid TLS certificates and scopes file downloads to the same site. Android document pickers handle upload/save/share, and Android's print adapter handles **Print receipt**. The serverless Chromium dependency generates the same branded receipt for **Download PDF** on Vercel.

Version 1.2.0 uses the original package ID and signing key so it can upgrade version 1.0.0. The previous offline version's data is not automatically merged into the website. Export its local backup before upgrading if it contains bills you need; keep the original APK and backup until a separate data import is arranged. Updating does not clear WebView storage, but this live release no longer opens that local workspace.

Build with `npm run android:build`. Set `UKZ_JAVA_HOME` and `ANDROID_SDK_ROOT` on other machines; defaults use this Mac's JDK 17 and Android SDK. Gradle 8.14.3 and Android Gradle Plugin 8.13.0 are pinned. Keep `.local/android-signing/` private and backed up to sign compatible updates. Native printing references: [Android WebView printing](https://developer.android.com/reference/android/webkit/WebView#createPrintDocumentAdapter(java.lang.String)). Server PDF runtime: [Sparticuz Chromium](https://github.com/Sparticuz/chromium).

Validation: release compilation, Android vital lint, signing and package inspection passed. All 40 automated tests passed, including shared website/mobile login, website product changes appearing in the app, mobile invoices appearing on the website, changed passwords, durable image uploads, branded receipt PDFs and admin-only permissions. No Android device was connected for physical installation or printer testing.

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

### Godowns and mobile interface (1.2.0)

The live Android screens use a purple header, compact product lists, a colourful More grid and Home/Sales/Products/Bills/More navigation. Tapping product photos opens a zoom viewer. Website and app share product uploads and inventory APIs.

Run `npm run db:init` before deploying this version to an existing database. `src/warehouses.sql` creates godowns, links racks and records the chosen dispatch godown on invoices. Its one-time migration places previously unlocated quantities into Unassigned stock without changing product totals. It aborts if existing location balances exceed product totals. Back up production before applying it. No real godown names or stock allocations are invented.

Godowns include a General area rack; staff with `racks.manage` can add racks and shelves. Product opening stock and stock additions accept a validated rack/shelf. Transfers require `inventory.manage`, lock the product before locations, reject insufficient source quantities and leave total stock unchanged. Billing from a selected godown cannot consume stock from another godown. All-locations billing preserves the existing allocation behaviour. Returns and cancellations go into Unassigned stock for inspection/reallocation.

`test/warehouses-mobile.test.js` covers location validation, permissions, concurrent transfer contention, stock conservation, godown dispatch, mobile photo uploads and mobile-to-website data consistency. Browser layout checks cover every main screen at 320, 390, 430 and 768 px. Generated screenshots and private database backups stay under ignored `.local/`.

### Startup and viewport fixes (1.3.0)

`npm run build` generates `public/index.html` and content-hashed, minified JS/CSS bundles from `public/index.template.html`. `npm start`, `npm test` and Vercel build these first. Private API responses use `no-store`; only versioned public assets use immutable HTTP caching. Version 1.4.0 additionally keeps a bounded, session-only memory cache for selected list responses. Rebuild after editing frontend sources. The legacy offline module stays an external lazy import so it shares one on-device store instance.

Android draws a native sign-in form while the WebView loads, transfers any typed values to the website form in memory, and submits through the normal website authentication flow. Credentials are never persisted in native preferences. The form switches only after the website signals usable UI. The logo is served from the APK only when its hash matches the website asset version. System/IME insets are applied once and consumed, following [WebView inset handling](https://chromium.googlesource.com/chromium/src/+/main/android_webview/docs/insets.md). Inside the app viewport, the main content and drawer scroll independently of the bottom navigation.

The API reuses authenticated user data only within the same request; it still reads current account status/permissions on every new request. Login returns a safe user object, eliminating the follow-up `/auth/me` round trip. Dashboard aggregation uses one SQL request, independent catalogue counts/rows run in parallel, and frontend duplicate in-flight reads are coalesced.

### Compact mobile lists and fast tab navigation (1.4.0)

Bills and customers use compact mobile cards; product actions stay above the list, filters expand on demand, and POS rows retain clear prices and 44 px Add controls. Date ranges have labeled, width-constrained inputs. Desktop tables and all billing/customer actions remain available.

After login, permitted list endpoints are prefetched sequentially after the initial screen. Revisited routes render from a bounded memory-only read cache (60 entries, maximum age 60 seconds) and revalidate through the authenticated API on navigation. Auth, receipt details, edits and checkout are never served from this cache. Cache entries and in-flight associations are cleared before/after mutations, on session checks and on sign-out; generation checks stop earlier responses repopulating them. Failed background refreshes are labeled, and a forbidden response removes the cached view. Background updates never overwrite an interacted-with form or open dialog. All sales still validate price/stock/permissions on the server.

The 44-test suite includes delayed-network navigation, preserved search input, readable date controls at 320/390/430 px, fixed footer geometry, cache invalidation and in-flight request races, along with existing billing, receipts, permissions and warehouse regressions. Native Android behavior is unchanged from 1.3.0; this web UI update also reaches existing connected installs after refreshing the app. Physical-device installation/printing is not covered by browser tests.

### Fixed app page scale (1.4.1)

Android WebView pinch/double-tap zoom and built-in zoom controls are disabled. Native-app viewport limits and touch-action also keep connected older installations at the intended page scale after refresh. Ordinary website browser zoom, scrolling and explicit product-photo zoom controls remain available. Install 1.4.1 over the existing app for the native setting change.
