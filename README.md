# Ablex Cafe — Food Ordering, Chef Kitchen & Admin Web App

A ready-to-run, zero-dependency web application for **Ablex Cafe** (Shire, Tigray) with three live-synced pages:

1. **Customer Page (`#/customer`)** — Matches the warm cream, orange, peach hero, and forest green design:
   - Brand header (`Ablex Cafe`), tagline, notification bell, and `Deliver to Shire, Tigray` location selector
   - Search bar, peach hero banner with salad bowl, horizontal category cards starting with **Injera & Bread**
   - `Popular Now` + `View All` food grid with prices in `Br` and orange `+` quick-add buttons
   - Floating rounded bottom navigation (`Home`, `Menu`, centered `Cart` FAB with live count badge, `Rewards`, `Profile`)
   - Checkout supports **To Order** (Pickup — Free) and **To Delivery** (**+50 Br** flat fee added to every delivery order)
   - Interactive **Shire, Tigray Delivery Map** (built-in offline Town Map + Live OpenStreetMap toggle via Leaflet) with clickable pin placement & Shire landmarks
   - Local Ethiopian payment methods: **Telebirr**, **CBE Birr**, **CBE**, **Bank of Abyssinia**, and **Dashen Bank** (with editable account numbers, copy button, and reference ID)
   - Live order tracker showing the **Chef's estimated cooking time** with a real-time countdown timer

2. **Chef Kitchen Display (`#/chef`)** — Real-time order queue:
   - Receives new orders immediately with optional sound chime
   - Shows items, quantities, special notes, customer phone, payment method & reference, and Shire delivery map preview
   - One-tap cooking time estimator (`10m`, `15m`, `20m`, `25m`, `30m`, `45m`, `60m`) plus custom minutes input that updates the Customer countdown live
   - Status buttons: `Start Cooking` → `Mark Ready` → `Out for Delivery` → `Complete Order`

3. **Admin Control Center (`#/admin`)** — Full live editor for everything on the Customer page:
   - **Menu Items**: Add, edit, hide/show, delete foods, upload photos from your computer (auto-compressed) or paste image URLs / pick presets, edit name, price, category, description, and popular badge
   - **Categories**: Add, edit, delete, and reorder categories (with **Injera & Bread** at position #1)
   - **Customer Page**: Edit brand name, tagline, location, hero banner text/button/image, search placeholder, announcement banner, and flat **delivery fee** (default `50 Br`)
   - **Payments**: Edit account names, numbers, instructions, and enable/disable toggles for Telebirr, CBE Birr, CBE, Bank of Abyssinia, and Dashen Bank
   - **Orders & Backup**: Live revenue & order analytics, order status control, JSON backup export, and demo reset

## How to Run

No installation required! Simply open:

`index.html` in Google Chrome, Microsoft Edge, or any modern browser.

- **Real-time multi-tab test**: Open `index.html` in two browser tabs — switch one tab to **Customer** and the other to **Chef** (or **Admin**). Placing an order, setting a cooking time estimate, or editing a food price/image syncs immediately across tabs via `BroadcastChannel` and `localStorage`.
