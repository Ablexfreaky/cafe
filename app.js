/* ==========================================================================
   ABLEX CAFE — FULL CUSTOMER, CHEF & ADMIN WEB APP
   Zero-dependency, instant localStorage persistence + real-time BroadcastChannel
   sync across browser tabs/windows.
   ========================================================================== */

(function () {
  'use strict';

  const STORAGE_KEY = 'ablex_cafe_state_v1';
  const SYNC_CHANNEL = 'ablex_cafe_live_sync_v1';

  /* ------------------------------------------------------------------------
     STATE & SYNC
     ------------------------------------------------------------------------ */
  function clone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.store && Array.isArray(parsed.foods)) {
          return {
            ...clone(window.ABLEX_DEFAULT_STATE),
            ...parsed,
            store: {
              ...clone(window.ABLEX_DEFAULT_STATE.store),
              ...(parsed.store || {}),
            },
          };
        }
      }
    } catch (e) {
      console.warn('Could not read saved state, using defaults.', e);
    }
    return clone(window.ABLEX_DEFAULT_STATE);
  }

  let state = loadState();
  let syncBus = null;
  try {
    if ('BroadcastChannel' in window) {
      syncBus = new BroadcastChannel(SYNC_CHANNEL);
    }
  } catch (e) {
    syncBus = null;
  }

  // Ephemeral UI state (per tab)
  const ui = {
    route: parseHashRoute(), // 'customer' | 'chef' | 'admin'
    customerTab: 'home', // 'home' | 'menu' | 'rewards' | 'profile'
    selectedCategoryId: 'all',
    searchQuery: '',
    cart: [], // [{ foodId, name, price, image, emoji, qty, note }]
    fulfillment: 'delivery', // 'order' | 'delivery'
    paymentMethodId: 'telebirr',
    paymentRef: '',
    checkoutNotes: '',
    customerName: state.customerProfile.name || '',
    customerPhone: state.customerProfile.phone || '',
    deliveryLocation: getDefaultDeliveryLocation(),
    mapMode: 'street', // 'street' (offline SVG guaranteed crisp) | 'live' (Leaflet OSM)
    chefFilter: 'all', // 'all' | 'pending' | 'cooking' | 'ready' | 'completed'
    chefSound: true,
    chefCustomEta: {}, // { orderId: minutes }
    adminTab: 'overview', // 'overview' | 'foods' | 'categories' | 'store' | 'payments' | 'orders'
    adminFoodSearch: '',
    adminFoodCategory: 'all',
    modal: null, // { type, ...data }
  };

  let activeLeafletMap = null;
  let activeLeafletMarker = null;

  function getDefaultDeliveryLocation() {
    const def =
      window.ABLEX_SHIRE_LANDMARKS.find(
        (l) => l.id === state.customerProfile.defaultLandmarkId
      ) || window.ABLEX_SHIRE_LANDMARKS[0];
    return {
      landmark: def.name,
      area: def.area,
      note: def.note,
      lat: def.lat,
      lng: def.lng,
      x: def.x,
      y: def.y,
    };
  }

  function parseHashRoute() {
    const h = (window.location.hash || '').replace(/^#\/?/, '').toLowerCase();
    if (h === 'chef') return 'chef';
    if (h === 'admin') return 'admin';
    return 'customer';
  }

  function setRoute(route) {
    ui.route = route;
    ui.modal = null;
    if (window.location.hash !== '#/' + route) {
      window.location.hash = '#/' + route;
    }
    destroyLeafletMap();
    render();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  window.addEventListener('hashchange', () => {
    const next = parseHashRoute();
    if (next !== ui.route) {
      ui.route = next;
      ui.modal = null;
      destroyLeafletMap();
      render();
    }
  });

  function saveState(eventType, meta) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {
      toast('Storage almost full — try a smaller image.', 'error');
    }
    if (syncBus) {
      try {
        syncBus.postMessage({
          type: eventType || 'state_updated',
          meta: meta || null,
          at: Date.now(),
        });
      } catch (e) {}
    }
  }

  function handleExternalSync(msg) {
    const prevOrders = state.orders.length;
    const prevState = state;
    state = loadState();
    if (msg && msg.type === 'new_order' && ui.route === 'chef') {
      if (ui.chefSound) playChime('new');
      toast('New order received: ' + (msg.meta?.orderId || ''), 'orange');
    } else if (
      msg &&
      msg.type === 'eta_updated' &&
      ui.route === 'customer'
    ) {
      playChime('ready');
      toast(
        `Chef estimated ${msg.meta?.minutes || ''} min for ${msg.meta?.orderId || 'your order'}!`
      );
    } else if (
      msg &&
      msg.type === 'status_updated' &&
      ui.route === 'customer'
    ) {
      const st = msg.meta?.status;
      if (st === 'ready') playChime('ready');
      toast(`Order ${msg.meta?.orderId || ''} is now ${formatStatusLabel(st)}`);
    } else if (state.orders.length > prevOrders && ui.route === 'chef') {
      if (ui.chefSound) playChime('new');
    }
    if (
      prevState.store.name !== state.store.name ||
      ui.route !== 'admin' ||
      msg?.type !== 'store_updated'
    ) {
      // Avoid overwriting unsaved typing in Admin forms when unrelated tab syncs
      const activeTag = document.activeElement?.tagName;
      if (ui.route === 'admin' && (activeTag === 'INPUT' || activeTag === 'TEXTAREA')) {
        return;
      }
      render();
    }
  }

  if (syncBus) {
    syncBus.onmessage = (e) => handleExternalSync(e.data);
  }
  window.addEventListener('storage', (e) => {
    if (e.key === STORAGE_KEY) handleExternalSync({ type: 'storage' });
  });

  /* ------------------------------------------------------------------------
     UTILITIES
     ------------------------------------------------------------------------ */
  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function money(n) {
    const val = Number(n || 0);
    return `${val.toLocaleString('en-US')} ${esc(state.store.currency || 'Br')}`;
  }

  function timeAgo(iso) {
    const diff = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
    if (diff < 60) return 'Just now';
    const m = Math.floor(diff / 60);
    if (m < 60) return `${m}m ago`;
    const h = Math.floor(m / 60);
    if (h < 24) return `${h}h ago`;
    return new Date(iso).toLocaleDateString();
  }

  function getRemainingSeconds(order) {
    if (!order || !order.estimatedMinutes || !order.etaSetAt) return null;
    if (['completed', 'cancelled', 'ready', 'delivering'].includes(order.status)) {
      return 0;
    }
    const end = new Date(order.etaSetAt).getTime() + order.estimatedMinutes * 60000;
    return Math.max(0, Math.floor((end - Date.now()) / 1000));
  }

  function formatCountdown(sec) {
    if (sec === null || sec === undefined) return 'Waiting for chef';
    if (sec <= 0) return 'Ready soon!';
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  function formatStatusLabel(status) {
    const map = {
      pending: 'New Order',
      cooking: 'Cooking',
      ready: 'Ready',
      delivering: 'Out for Delivery',
      completed: 'Completed',
      cancelled: 'Cancelled',
    };
    return map[status] || status;
  }

  function statusIcon(status) {
    const map = {
      pending: '🕒',
      cooking: '👨‍🍳',
      ready: '✅',
      delivering: '🛵',
      completed: '🎉',
      cancelled: '✖',
    };
    return map[status] || '•';
  }

  function getCategoryName(catId) {
    const c = state.categories.find((x) => x.id === catId);
    return c ? c.name : 'Menu';
  }

  function getCartCount() {
    return ui.cart.reduce((sum, item) => sum + item.qty, 0);
  }

  function getCartSubtotal() {
    return ui.cart.reduce((sum, item) => sum + item.price * item.qty, 0);
  }

  function getDeliveryFee() {
    return ui.fulfillment === 'delivery'
      ? Number(state.store.deliveryFee ?? 50)
      : 0;
  }

  function getActiveCustomerOrders() {
    return state.orders.filter(
      (o) => !['completed', 'cancelled'].includes(o.status)
    );
  }

  function toast(message, kind = 'green') {
    const root = document.getElementById('toast-root');
    if (!root) return;
    const el = document.createElement('div');
    el.className = 'toast' + (kind === 'orange' ? ' orange' : kind === 'error' ? ' error' : '');
    el.innerHTML = `<span>${kind === 'error' ? '⚠️' : kind === 'orange' ? '🔔' : '✅'}</span><span>${esc(message)}</span>`;
    root.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transform = 'translateX(16px)';
      el.style.transition = 'all 0.2s ease';
      setTimeout(() => el.remove(), 220);
    }, 3200);
  }

  function playChime(type = 'new') {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      const ctx = new Ctx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.type = 'sine';
      if (type === 'new') {
        osc.frequency.setValueAtTime(660, ctx.currentTime);
        osc.frequency.setValueAtTime(880, ctx.currentTime + 0.12);
      } else {
        osc.frequency.setValueAtTime(523.25, ctx.currentTime);
        osc.frequency.setValueAtTime(659.25, ctx.currentTime + 0.1);
        osc.frequency.setValueAtTime(783.99, ctx.currentTime + 0.2);
      }
      gain.gain.setValueAtTime(0.08, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.36);
      osc.start();
      osc.stop(ctx.currentTime + 0.38);
    } catch (e) {}
  }

  function compressImageFile(file, maxSize = 680, quality = 0.8) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = reject;
      reader.onload = () => {
        const img = new Image();
        img.onerror = reject;
        img.onload = () => {
          const canvas = document.createElement('canvas');
          let { width, height } = img;
          if (width > height && width > maxSize) {
            height = Math.round((height * maxSize) / width);
            width = maxSize;
          } else if (height >= width && height > maxSize) {
            width = Math.round((width * maxSize) / height);
            height = maxSize;
          }
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, width, height);
          resolve(canvas.toDataURL('image/jpeg', quality));
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  function calcDistanceKm(lat1, lng1, lat2, lng2) {
    const R = 6371;
    const dLat = ((lat2 - lat1) * Math.PI) / 180;
    const dLng = ((lng2 - lng1) * Math.PI) / 180;
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos((lat1 * Math.PI) / 180) *
        Math.cos((lat2 * Math.PI) / 180) *
        Math.sin(dLng / 2) *
        Math.sin(dLng / 2);
    return (R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))).toFixed(1);
  }

  function svgToGeo(xPct, yPct) {
    // Map SVG 0..100 coordinates onto Shire, Tigray bounding box
    const lat = 14.116 - (yPct / 100) * 0.019;
    const lng = 38.268 + (xPct / 100) * 0.025;
    return {
      lat: Number(lat.toFixed(5)),
      lng: Number(lng.toFixed(5)),
    };
  }

  function geoToSvg(lat, lng) {
    const x = Math.min(96, Math.max(4, ((lng - 38.268) / 0.025) * 100));
    const y = Math.min(96, Math.max(4, ((14.116 - lat) / 0.019) * 100));
    return { x: Number(x.toFixed(1)), y: Number(y.toFixed(1)) };
  }

  /* ------------------------------------------------------------------------
     CART & ORDER ACTIONS
     ------------------------------------------------------------------------ */
  function addToCart(foodId, qty = 1, note = '') {
    const food = state.foods.find((f) => f.id === foodId);
    if (!food || !food.available) return;
    const existing = ui.cart.find(
      (item) => item.foodId === foodId && (item.note || '') === (note || '')
    );
    if (existing) {
      existing.qty += qty;
    } else {
      ui.cart.push({
        foodId: food.id,
        name: food.name,
        price: Number(food.price),
        image: food.image,
        emoji: food.emoji || '🍽️',
        qty,
        note: note.trim(),
      });
    }
    toast(`Added ${food.name} to cart`, 'orange');
    render();
  }

  function updateCartQty(index, delta) {
    const item = ui.cart[index];
    if (!item) return;
    item.qty += delta;
    if (item.qty <= 0) {
      ui.cart.splice(index, 1);
    }
    render();
  }

  function placeOrder() {
    if (ui.cart.length === 0) {
      toast('Your cart is empty!', 'error');
      return;
    }
    const name = ui.customerName.trim() || 'Guest Customer';
    const phone = ui.customerPhone.trim();
    if (!phone) {
      toast('Please enter your phone number so we can contact you.', 'error');
      return;
    }
    const payMethod = state.paymentMethods.find((p) => p.id === ui.paymentMethodId);
    if (!payMethod) {
      toast('Please select a payment method.', 'error');
      return;
    }

    const subtotal = getCartSubtotal();
    const deliveryFee = getDeliveryFee();
    const total = subtotal + deliveryFee;
    const orderId = `ABX-${state.nextOrderSeq++}`;
    const nowIso = new Date().toISOString();

    const newOrder = {
      id: orderId,
      createdAt: nowIso,
      updatedAt: nowIso,
      customerName: name,
      customerPhone: phone,
      fulfillment: ui.fulfillment,
      deliveryLocation:
        ui.fulfillment === 'delivery' ? clone(ui.deliveryLocation) : null,
      paymentMethodId: payMethod.id,
      paymentMethodName: payMethod.name,
      paymentScope:
        ui.fulfillment === 'delivery' ? 'order_and_delivery' : 'order_only',
      paymentRef: ui.paymentRef.trim() || 'Pending verification',
      subtotal,
      deliveryFee,
      total,
      status: 'pending',
      estimatedMinutes: null,
      etaSetAt: null,
      notes: ui.checkoutNotes.trim(),
      items: ui.cart.map((item) => ({
        foodId: item.foodId,
        name: item.name,
        price: item.price,
        qty: item.qty,
        note: item.note || '',
      })),
    };

    state.orders.unshift(newOrder);
    state.customerProfile.name = name;
    state.customerProfile.phone = phone;
    const earnedPts = Math.max(5, Math.floor(total / 20));
    state.customerProfile.points = (state.customerProfile.points || 0) + earnedPts;
    state.notifications.unshift({
      id: 'notif-' + Date.now(),
      title: `Order ${orderId} sent to Chef!`,
      message: `${
        ui.fulfillment === 'delivery'
          ? `Delivery to ${ui.deliveryLocation.landmark} (+${deliveryFee} Br fee).`
          : 'To Order (Pickup at Ablex Cafe).'
      } Paid via ${payMethod.name} (${money(total)}). Waiting for chef's cooking estimate.`,
      time: nowIso,
      read: false,
    });

    ui.cart = [];
    ui.paymentRef = '';
    ui.checkoutNotes = '';
    ui.modal = { type: 'tracker', orderId };

    saveState('new_order', { orderId });
    playChime('ready');
    toast(`Order ${orderId} sent to Chef! +${earnedPts} pts`, 'green');
    render();
  }

  function chefSetEta(orderId, minutes) {
    const mins = Math.max(1, Math.min(240, Number(minutes) || 0));
    const order = state.orders.find((o) => o.id === orderId);
    if (!order || !mins) return;
    order.estimatedMinutes = mins;
    order.etaSetAt = new Date().toISOString();
    order.updatedAt = order.etaSetAt;
    if (order.status === 'pending') {
      order.status = 'cooking';
    }
    state.notifications.unshift({
      id: 'notif-eta-' + Date.now(),
      title: `Chef set cooking time for ${orderId}`,
      message: `Your order is being prepared! Estimated time: ${mins} minutes.`,
      time: order.etaSetAt,
      read: false,
    });
    saveState('eta_updated', { orderId, minutes: mins });
    toast(`Sent ${mins} min estimate for ${orderId}`, 'orange');
    render();
  }

  function updateOrderStatus(orderId, newStatus) {
    const order = state.orders.find((o) => o.id === orderId);
    if (!order) return;
    order.status = newStatus;
    order.updatedAt = new Date().toISOString();
    const label = formatStatusLabel(newStatus);
    state.notifications.unshift({
      id: 'notif-st-' + Date.now(),
      title: `Order ${orderId}: ${label}`,
      message:
        newStatus === 'ready'
          ? order.fulfillment === 'delivery'
            ? 'Your food is hot & ready! Preparing dispatch in Shire.'
            : 'Your order is ready for pickup at Ablex Cafe!'
          : newStatus === 'delivering'
          ? `On the way to ${order.deliveryLocation?.landmark || 'your location in Shire'}!`
          : `Status updated to ${label}.`,
      time: order.updatedAt,
      read: false,
    });
    saveState('status_updated', { orderId, status: newStatus });
    toast(`${orderId} → ${label}`);
    render();
  }

  /* ------------------------------------------------------------------------
     RENDER: TOP ROLE BAR
     ------------------------------------------------------------------------ */
  function renderRoleBar() {
    const pendingCount = state.orders.filter(
      (o) => o.status === 'pending' || o.status === 'cooking'
    ).length;

    return `
      <header class="role-bar">
        <div class="role-bar-inner">
          <div class="role-bar-brand">
            <span class="role-dot"></span>
            <span>${esc(state.store.name)}</span>
          </div>
          <nav class="role-pills" aria-label="Workspace switcher">
            <button class="role-pill ${ui.route === 'customer' ? 'active' : ''}" data-action="route" data-route="customer">
              <span>🛍️</span><span>Customer</span>
            </button>
            <button class="role-pill ${ui.route === 'chef' ? 'active' : ''}" data-action="route" data-route="chef">
              <span>👨‍🍳</span><span>Chef</span>
              ${pendingCount > 0 ? `<span class="role-badge">${pendingCount}</span>` : ''}
            </button>
            <button class="role-pill ${ui.route === 'admin' ? 'active' : ''}" data-action="route" data-route="admin">
              <span>⚙️</span><span>Admin</span>
            </button>
          </nav>
          <div class="role-live-indicator">
            <span class="live-pulse"></span>
            <span>Live Sync</span>
          </div>
        </div>
      </header>
    `;
  }

  /* ------------------------------------------------------------------------
     RENDER: SHIRE, TIGRAY INTERACTIVE MAP COMPONENT
     (Works offline with crisp custom street map OR online with Leaflet OSM)
     ------------------------------------------------------------------------ */
  function renderShireMapMarkup(loc, editable = true, compactId = 'checkout') {
    const center = window.ABLEX_SHIRE_CENTER;
    const distKm = calcDistanceKm(center.lat, center.lng, loc.lat, loc.lng);
    const fee = Number(state.store.deliveryFee ?? 50);

    return `
      <div class="shire-map-box">
        <div class="shire-map-header">
          <div class="shire-map-title">
            <span>📍</span>
            <span>Shire, Tigray Delivery Map</span>
          </div>
          <div class="shire-mode-toggle">
            <button type="button" class="shire-mode-btn ${ui.mapMode === 'street' ? 'active' : ''}" data-action="map-mode" data-mode="street">
              Town Map
            </button>
            <button type="button" class="shire-mode-btn ${ui.mapMode === 'live' ? 'active' : ''}" data-action="map-mode" data-mode="live">
              Live OSM
            </button>
          </div>
        </div>

        ${
          ui.mapMode === 'live'
            ? `<div id="shire-leaflet-${esc(compactId)}" class="shire-leaflet-container"></div>`
            : `
          <div class="shire-svg-wrap" data-shire-map="${editable ? 'editable' : 'readonly'}" title="${editable ? 'Click anywhere in Shire to place your delivery pin' : 'Delivery location in Shire'}">
            <svg viewBox="0 0 100 100" preserveAspectRatio="xMidYMid slice" xmlns="http://www.w3.org/2000/svg">
              <!-- Ground / Terrain -->
              <rect width="100" height="100" fill="#efe7d8" />
              <!-- Green park & campus zones -->
              <path d="M74 62 Q86 58 95 66 L95 88 Q80 90 74 78 Z" fill="#d9e7ce" />
              <path d="M62 14 Q76 10 85 20 L82 36 Q66 36 62 24 Z" fill="#dce7d4" />
              <ellipse cx="42" cy="82" rx="14" ry="8" fill="#e1ead8" />
              <!-- City Blocks -->
              <rect x="26" y="26" width="14" height="12" rx="2" fill="#e4d9c6" />
              <rect x="44" y="26" width="15" height="14" rx="2" fill="#e4d9c6" />
              <rect x="28" y="43" width="14" height="13" rx="2" fill="#e4d9c6" />
              <rect x="46" y="44" width="14" height="13" rx="2" fill="#e4d9c6" />
              <rect x="64" y="44" width="13" height="12" rx="2" fill="#e4d9c6" />
              <rect x="33" y="61" width="14" height="12" rx="2" fill="#e4d9c6" />
              <rect x="52" y="62" width="12" height="12" rx="2" fill="#e4d9c6" />
              <!-- Secondary streets -->
              <g stroke="#f9f5ee" stroke-width="1.4" fill="none">
                <line x1="0" y1="26" x2="100" y2="26" />
                <line x1="0" y1="40" x2="100" y2="40" />
                <line x1="0" y1="60" x2="100" y2="60" />
                <line x1="25" y1="0" x2="25" y2="100" />
                <line x1="42" y1="0" x2="42" y2="100" />
                <line x1="62" y1="0" x2="62" y2="100" />
                <line x1="78" y1="0" x2="78" y2="100" />
              </g>
              <!-- Main Shire-Aksum Highway -->
              <path d="M0 86 Q20 72 48 52 T100 32" stroke="#f7be6d" stroke-width="3.6" fill="none" />
              <path d="M0 86 Q20 72 48 52 T100 32" stroke="#ffffff" stroke-width="0.6" stroke-dasharray="2.5 2.5" fill="none" />
              <!-- Airport Road Branch -->
              <path d="M18 100 L26 66 L36 10" stroke="#ffffff" stroke-width="2.6" fill="none" />
              <path d="M0 49 L100 54" stroke="#ffffff" stroke-width="2.6" fill="none" />
              <!-- District Labels -->
              <text x="50" y="9" text-anchor="middle" font-size="3.6" font-weight="800" fill="#6b6154" letter-spacing="0.4">SHIRE ENDASILASIE • TIGRAY</text>
              <text x="8" y="82" font-size="2.6" font-weight="700" fill="#8b7a62">Airport Rd</text>
              <text x="81" y="34" font-size="2.6" font-weight="700" fill="#8b7a62">Aksum Rd</text>

              <!-- Landmarks -->
              ${window.ABLEX_SHIRE_LANDMARKS.map(
                (lm) => `
                  <g>
                    <circle cx="${lm.x}" cy="${lm.y}" r="${lm.id === 'piassa' ? 2.4 : 1.7}" fill="${lm.id === 'piassa' ? '#2a4225' : '#6c6257'}" stroke="#fff" stroke-width="0.7" />
                    <text x="${lm.x}" y="${lm.y - 3}" text-anchor="middle" font-size="2.45" font-weight="700" fill="#3a332b" style="paint-order: stroke; stroke: rgba(255,255,255,0.92); stroke-width: 1.2px;">${esc(
                      lm.name.replace(' (Center)', '').replace(' (Menaheriya)', '').replace(' Campus', '')
                    )}</text>
                  </g>
                `
              ).join('')}

              <!-- Route dashed line from Ablex Cafe (Piassa) to delivery pin -->
              <line x1="50" y1="50" x2="${loc.x}" y2="${loc.y}" stroke="#e96a1e" stroke-width="0.9" stroke-dasharray="2 1.8" opacity="0.85" />

              <!-- Ablex Cafe HQ badge -->
              <circle cx="50" cy="50" r="3.4" fill="#2a4225" stroke="#fff" stroke-width="1" />
              <text x="50" y="51.1" text-anchor="middle" font-size="2.8" font-weight="800" fill="#fff">A</text>

              <!-- Customer Delivery Pin -->
              <g transform="translate(${loc.x}, ${loc.y})">
                <circle cx="0" cy="0" r="6" fill="rgba(233,106,30,0.22)" />
                <path d="M0 -8 C-3.3 -8 -5.4 -5.6 -5.4 -2.8 C-5.4 0.8 0 6 0 6 C0 6 5.4 0.8 5.4 -2.8 C5.4 -5.6 3.3 -8 0 -8 Z" fill="#e96a1e" stroke="#fff" stroke-width="1" />
                <circle cx="0" cy="-3.1" r="1.9" fill="#fff" />
              </g>
            </svg>
          </div>
          `
        }

        ${
          editable
            ? `
          <div class="shire-landmarks-row no-scrollbar">
            ${window.ABLEX_SHIRE_LANDMARKS.map(
              (lm) => `
                <button type="button" class="landmark-chip ${loc.landmark === lm.name ? 'active' : ''}" data-action="pick-landmark" data-id="${esc(lm.id)}">
                  ${esc(lm.name)}
                </button>
              `
            ).join('')}
          </div>
          `
            : ''
        }

        <div class="shire-coords-bar">
          <span>📌 <strong>${esc(loc.landmark)}</strong> · ${distKm} km from Ablex Cafe</span>
          <span style="color:var(--orange);font-weight:800;">+${money(fee)}</span>
        </div>
      </div>
    `;
  }

  function destroyLeafletMap() {
    if (activeLeafletMap) {
      try {
        activeLeafletMap.remove();
      } catch (e) {}
      activeLeafletMap = null;
      activeLeafletMarker = null;
    }
  }

  function initLeafletIfNeeded(containerId, loc, editable = true) {
    if (ui.mapMode !== 'live') {
      destroyLeafletMap();
      return;
    }
    const el = document.getElementById(containerId);
    if (!el || typeof window.L === 'undefined') {
      if (el) {
        el.innerHTML =
          '<div style="height:100%;display:flex;align-items:center;justify-content:center;padding:16px;text-align:center;font-size:12.5px;color:#6c6257;font-weight:600;">Live map tiles need internet access. Switch to "Town Map" for the built-in interactive Shire map!</div>';
      }
      return;
    }
    destroyLeafletMap();
    const map = window.L.map(el).setView([loc.lat, loc.lng], 14);
    window.L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap',
      maxZoom: 19,
    }).addTo(map);

    // Ablex Cafe HQ marker
    window.L.circleMarker(
      [window.ABLEX_SHIRE_CENTER.lat, window.ABLEX_SHIRE_CENTER.lng],
      {
        radius: 8,
        color: '#ffffff',
        weight: 2,
        fillColor: '#2a4225',
        fillOpacity: 1,
      }
    )
      .addTo(map)
      .bindPopup(`<b>${esc(state.store.name)}</b><br/>Piassa, Shire`);

    const marker = window.L.marker([loc.lat, loc.lng], {
      draggable: editable,
    }).addTo(map);

    if (editable) {
      const updateFromLatLng = (latlng) => {
        const pt = geoToSvg(latlng.lat, latlng.lng);
        ui.deliveryLocation = {
          landmark: 'Pinned Location (Shire)',
          area: `${latlng.lat.toFixed(4)}, ${latlng.lng.toFixed(4)}`,
          note: ui.deliveryLocation.note || '',
          lat: Number(latlng.lat.toFixed(5)),
          lng: Number(latlng.lng.toFixed(5)),
          x: pt.x,
          y: pt.y,
        };
        const coordsBar = el
          .closest('.shire-map-box')
          ?.querySelector('.shire-coords-bar span');
        if (coordsBar) {
          const d = calcDistanceKm(
            window.ABLEX_SHIRE_CENTER.lat,
            window.ABLEX_SHIRE_CENTER.lng,
            latlng.lat,
            latlng.lng
          );
          coordsBar.innerHTML = `📌 <strong>Pinned Location</strong> · ${d} km from Ablex Cafe`;
        }
      };

      map.on('click', (e) => {
        marker.setLatLng(e.latlng);
        updateFromLatLng(e.latlng);
      });
      marker.on('dragend', () => {
        updateFromLatLng(marker.getLatLng());
      });
    }

    activeLeafletMap = map;
    activeLeafletMarker = marker;
    setTimeout(() => map.invalidateSize(), 120);
  }

  /* ------------------------------------------------------------------------
     RENDER: CUSTOMER PAGE
     ------------------------------------------------------------------------ */
  function getFilteredFoods(onlyPopularIfDefault = false) {
    const q = ui.searchQuery.trim().toLowerCase();
    let list = [...state.foods];

    if (ui.selectedCategoryId !== 'all') {
      if (ui.selectedCategoryId === 'bestsellers') {
        list = list.filter((f) => f.popular);
      } else {
        list = list.filter((f) => f.categoryId === ui.selectedCategoryId);
      }
    } else if (onlyPopularIfDefault && !q) {
      const pop = list.filter((f) => f.popular);
      if (pop.length > 0) return pop;
    }

    if (q) {
      list = list.filter(
        (f) =>
          f.name.toLowerCase().includes(q) ||
          (f.description || '').toLowerCase().includes(q) ||
          getCategoryName(f.categoryId).toLowerCase().includes(q)
      );
    }
    return list;
  }

  function renderFoodCard(food) {
    const imgHtml = food.image
      ? `<img src="${esc(food.image)}" alt="${esc(food.name)}" loading="lazy" onerror="this.style.display='none';this.nextElementSibling.style.display='block';" /><span class="food-emoji-fallback" style="display:none;">${esc(food.emoji || '🍽️')}</span>`
      : `<span class="food-emoji-fallback">${esc(food.emoji || '🍽️')}</span>`;

    return `
      <article class="food-card ${food.available ? '' : 'unavailable'}" data-action="open-food" data-id="${esc(food.id)}">
        <div class="food-img-well">
          ${imgHtml}
          ${
            !food.available
              ? `<span class="food-tag sold-out">Sold Out</span>`
              : food.popular
              ? `<span class="food-tag">Popular</span>`
              : ''
          }
        </div>
        <h3 class="food-name">${esc(food.name)}</h3>
        <div class="food-footer">
          <span class="food-price">${money(food.price)}</span>
          <button
            type="button"
            class="add-btn"
            data-action="quick-add"
            data-id="${esc(food.id)}"
            title="Add to cart"
            ${food.available ? '' : 'disabled'}
          >+</button>
        </div>
      </article>
    `;
  }

  function renderCustomerHome() {
    const s = state.store;
    const unreadNotifs = state.notifications.filter((n) => !n.read).length;
    const activeOrder = getActiveCustomerOrders()[0];
    const heroLines = String(s.heroTitle || 'NATURALLY\nFAST FOOD').split('\n');
    const foodsToShow = getFilteredFoods(true);
    const activeCatObj = state.categories.find(
      (c) => c.id === ui.selectedCategoryId
    );
    const sectionTitle = ui.searchQuery.trim()
      ? `Search Results (${foodsToShow.length})`
      : activeCatObj
      ? activeCatObj.name
      : s.popularTitle || 'Popular Now';

    return `
      ${
        s.announcementEnabled && s.announcementText
          ? `<div class="announcement-bar">
              <span>${esc(s.announcementText)}</span>
              <span class="announcement-pill">New</span>
            </div>`
          : ''
      }

      <div class="cust-header">
        <div>
          <h1 class="cust-brand-title">${esc(s.name)}</h1>
          <p class="cust-brand-tagline">${esc(s.tagline)}</p>
        </div>
        <button class="bell-btn" data-action="open-notifications" title="Notifications">
          <span>🔔</span>
          ${unreadNotifs > 0 ? `<span class="bell-badge">${unreadNotifs}</span>` : ''}
        </button>
      </div>

      <button class="deliver-row" data-action="open-location">
        <span class="deliver-pin">📍</span>
        <span class="deliver-meta">
          <span class="deliver-label">${esc(s.deliverLabel || 'Deliver to')}</span>
          <span class="deliver-city">
            <span>${esc(ui.deliveryLocation.landmark === 'Piassa (Center)' ? s.location : `${ui.deliveryLocation.landmark}, Shire`)}</span>
            <span class="fee-chip">+${money(s.deliveryFee)} delivery</span>
          </span>
        </span>
      </button>

      ${
        activeOrder
          ? `
        <div class="active-order-banner" data-action="open-tracker" data-id="${esc(activeOrder.id)}">
          <div class="active-order-left">
            <div class="active-order-icon">${statusIcon(activeOrder.status)}</div>
            <div style="min-width:0;">
              <p class="active-order-title">${esc(activeOrder.id)} · ${formatStatusLabel(activeOrder.status)}</p>
              <p class="active-order-sub">${
                activeOrder.fulfillment === 'delivery'
                  ? `Delivery to ${esc(activeOrder.deliveryLocation?.landmark || 'Shire')}`
                  : 'To Order (Pickup at Ablex Cafe)'
              } · Tap to track live</p>
            </div>
          </div>
          <div class="eta-pill" data-countdown-id="${esc(activeOrder.id)}">
            ${
              activeOrder.estimatedMinutes
                ? activeOrder.status === 'ready'
                  ? 'Ready!'
                  : activeOrder.status === 'delivering'
                  ? 'On the way'
                  : formatCountdown(getRemainingSeconds(activeOrder))
                : 'Awaiting ETA'
            }
          </div>
        </div>
        `
          : ''
      }

      <div class="search-wrap">
        <input
          type="text"
          class="search-input"
          placeholder="${esc(s.searchPlaceholder || 'Search for food...')}"
          value="${esc(ui.searchQuery)}"
          data-input="customer-search"
        />
        ${
          ui.searchQuery
            ? `<button class="search-clear" data-action="clear-search" aria-label="Clear search">×</button>`
            : ''
        }
      </div>

      ${
        !ui.searchQuery.trim()
          ? `
        <section class="hero-card">
          <div class="hero-content">
            <p class="hero-eyebrow">${esc(s.heroEyebrow)}</p>
            <h2 class="hero-title">${heroLines.map(esc).join('<br />')}</h2>
            <p class="hero-subtitle">${esc(s.heroSubtitle)}</p>
            <button class="hero-cta" data-action="hero-order-now">
              <span>${esc(s.heroButtonText || 'Order Now')}</span>
              <span>→</span>
            </button>
          </div>
          <div class="hero-media-wrap">
            <div class="hero-circle">
              <img src="${esc(s.heroImage || './images/hero-salad.jpg')}" alt="${esc(s.name)}" onerror="this.src='./images/hero-salad.jpg';" />
            </div>
          </div>
        </section>
        `
          : ''
      }

      <!-- Categories starting with Injera & Bread at the beginning -->
      <div class="category-strip no-scrollbar" role="tablist">
        ${state.categories
          .map((cat) => {
            const isActive = ui.selectedCategoryId === cat.id;
            return `
              <button
                class="category-card ${isActive ? 'active' : ''}"
                data-action="select-category"
                data-id="${esc(cat.id)}"
              >
                <div class="category-icon-box">
                  ${
                    cat.image
                      ? `<img src="${esc(cat.image)}" alt="${esc(cat.name)}" onerror="this.style.display='none';this.nextElementSibling.style.display='inline';" /><span style="display:none;">${esc(cat.icon || '🍽️')}</span>`
                      : `<span>${esc(cat.icon || '🍽️')}</span>`
                  }
                </div>
                <span class="category-label">${esc(cat.name)}</span>
              </button>
            `;
          })
          .join('')}
      </div>

      <div class="section-header">
        <h2 class="section-title">${esc(sectionTitle)}</h2>
        ${
          ui.selectedCategoryId !== 'all' || ui.searchQuery
            ? `<button class="section-link" data-action="show-all-menu">Show All →</button>`
            : `<button class="section-link" data-action="goto-tab" data-tab="menu">${esc(s.viewAllText || 'View All')} →</button>`
        }
      </div>

      ${
        foodsToShow.length > 0
          ? `<div class="food-grid">${foodsToShow.map(renderFoodCard).join('')}</div>`
          : `<div class="empty-state">
              <div class="empty-state-icon">🍽️</div>
              <h3>No matching dishes</h3>
              <p>Try clearing your search or choosing another category.</p>
            </div>`
      }

      <!-- Accepted Payment Methods Banner -->
      <div class="payment-strip">
        <div class="payment-strip-title">
          <span>We Accept Local Payments</span>
          <span style="color:var(--green-hero);">Shire Delivery: +${money(s.deliveryFee)}</span>
        </div>
        <div class="payment-logos-row">
          ${state.paymentMethods
            .filter((p) => p.enabled)
            .map(
              (p) => `
              <span class="pay-chip">
                <span class="pay-dot" style="background:${esc(p.color)};"></span>
                <span>${esc(p.name)}</span>
              </span>
            `
            )
            .join('')}
        </div>
      </div>
    `;
  }

  function renderCustomerMenuTab() {
    const foods = getFilteredFoods(false);
    return `
      <div class="cust-header">
        <div>
          <h1 class="cust-brand-title" style="font-size:28px;">Full Menu</h1>
          <p class="cust-brand-tagline">${state.foods.length} fresh dishes · ${esc(state.store.name)}</p>
        </div>
        <button class="btn btn-soft btn-sm" data-action="open-location">📍 ${esc(ui.deliveryLocation.landmark)}</button>
      </div>

      <div class="search-wrap">
        <input
          type="text"
          class="search-input"
          placeholder="${esc(state.store.searchPlaceholder || 'Search for food...')}"
          value="${esc(ui.searchQuery)}"
          data-input="customer-search"
        />
        ${
          ui.searchQuery
            ? `<button class="search-clear" data-action="clear-search">×</button>`
            : ''
        }
      </div>

      <div class="filter-tabs no-scrollbar">
        <button class="filter-tab ${ui.selectedCategoryId === 'all' ? 'active' : ''}" data-action="select-category" data-id="all">All (${state.foods.length})</button>
        ${state.categories
          .map(
            (c) => `
            <button class="filter-tab ${ui.selectedCategoryId === c.id ? 'active' : ''}" data-action="select-category" data-id="${esc(c.id)}">
              ${esc(c.icon || '')} ${esc(c.name)}
            </button>
          `
          )
          .join('')}
      </div>

      ${
        foods.length > 0
          ? `<div class="food-grid">${foods.map(renderFoodCard).join('')}</div>`
          : `<div class="empty-state">
              <div class="empty-state-icon">🔍</div>
              <h3>Nothing found</h3>
              <p>Try another keyword or category.</p>
            </div>`
      }
    `;
  }

  function renderCustomerRewardsTab() {
    const pts = Number(state.customerProfile.points || 0);
    const goal = 200;
    const pct = Math.min(100, Math.round((pts / goal) * 100));
    return `
      <div class="cust-header">
        <div>
          <h1 class="cust-brand-title" style="font-size:28px;">Rewards</h1>
          <p class="cust-brand-tagline">Earn points on every Ablex Cafe order</p>
        </div>
      </div>

      <div class="rewards-hero">
        <div style="font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;opacity:0.85;">Available Points</div>
        <div class="rewards-points">${pts} pts</div>
        <div style="font-size:13px;opacity:0.9;">${
          pts >= goal
            ? 'You unlocked a free Fresh Spris Juice or Shiro!'
            : `${goal - pts} more points to unlock a free meal`
        }</div>
        <div class="progress-track"><div class="progress-fill" style="width:${pct}%;"></div></div>
        <div style="display:flex;justify-content:space-between;font-size:11.5px;opacity:0.8;">
          <span>${pts} pts</span>
          <span>Goal: ${goal} pts</span>
        </div>
      </div>

      <div class="card-panel">
        <h3 style="margin:0 0 12px;font-size:16px;font-weight:800;">How Rewards Work</h3>
        <div style="display:flex;flex-direction:column;gap:10px;font-size:13.5px;color:var(--ink-secondary);">
          <div>⭐ Earn <strong>1 point per 20 ${esc(state.store.currency)}</strong> spent on pickup or delivery orders.</div>
          <div>🫓 <strong>120 pts</strong> — Free Fresh Injera & Ambasha Bread.</div>
          <div>🥤 <strong>150 pts</strong> — Free Layered Spris Fresh Juice.</div>
          <div>🍽️ <strong>200 pts</strong> — Free Injera with Shiro or Beyaynetu.</div>
        </div>
      </div>

      <button class="btn btn-primary btn-block" data-action="goto-tab" data-tab="menu">Order Food & Earn Points →</button>
    `;
  }

  function renderCustomerProfileTab() {
    const orders = state.orders;
    return `
      <div class="cust-header">
        <div>
          <h1 class="cust-brand-title" style="font-size:28px;">Profile & Orders</h1>
          <p class="cust-brand-tagline">${esc(state.store.address)}</p>
        </div>
      </div>

      <div class="card-panel">
        <h3 style="margin:0 0 12px;font-size:16px;font-weight:800;">My Orders (${orders.length})</h3>
        ${
          orders.length === 0
            ? `<p style="color:var(--muted);font-size:13.5px;margin:0;">You haven't placed any orders yet.</p>`
            : orders
                .map(
                  (o) => `
                <div class="profile-order-card" data-action="open-tracker" data-id="${esc(o.id)}">
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;">
                    <strong>${esc(o.id)}</strong>
                    <span class="status-badge status-${esc(o.status)}">${statusIcon(o.status)} ${formatStatusLabel(o.status)}</span>
                  </div>
                  <div style="font-size:12.5px;color:var(--ink-secondary);margin-bottom:4px;">
                    ${o.items.map((it) => `${it.qty}× ${esc(it.name)}`).join(', ')}
                  </div>
                  <div style="display:flex;justify-content:space-between;font-size:12px;font-weight:700;">
                    <span style="color:var(--muted);">${
                      o.fulfillment === 'delivery' ? '🛵 Delivery (+50 Br)' : '🛍️ To Order (Pickup)'
                    } · ${esc(o.paymentMethodName)}</span>
                    <span style="color:var(--orange);">${money(o.total)}</span>
                  </div>
                </div>
              `
                )
                .join('')
        }
      </div>

      <div class="card-panel">
        <h3 style="margin:0 0 10px;font-size:16px;font-weight:800;">Cafe Info & Staff Access</h3>
        <div style="font-size:13px;color:var(--ink-secondary);margin-bottom:14px;display:flex;flex-direction:column;gap:4px;">
          <span>📞 ${esc(state.store.phone)}</span>
          <span>📍 ${esc(state.store.address)}</span>
          <span>🛵 Flat Shire Delivery Fee: <strong>${money(state.store.deliveryFee)}</strong></span>
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:8px;">
          <button class="btn btn-green btn-sm" data-action="route" data-route="chef">👨‍🍳 Open Chef Page</button>
          <button class="btn btn-outline btn-sm" data-action="route" data-route="admin">⚙️ Open Admin Page</button>
        </div>
      </div>
    `;
  }

  function renderCustomerPage() {
    const cartCount = getCartCount();
    let content = '';
    if (ui.customerTab === 'home') content = renderCustomerHome();
    else if (ui.customerTab === 'menu') content = renderCustomerMenuTab();
    else if (ui.customerTab === 'rewards') content = renderCustomerRewardsTab();
    else content = renderCustomerProfileTab();

    return `
      <main class="customer-shell">${content}</main>

      <div class="bottom-nav-wrap">
        <nav class="bottom-nav" aria-label="Customer navigation">
          <button class="nav-item ${ui.customerTab === 'home' ? 'active' : ''}" data-action="goto-tab" data-tab="home">
            <span class="nav-item-icon">🏠</span>
            <span>Home</span>
          </button>
          <button class="nav-item ${ui.customerTab === 'menu' ? 'active' : ''}" data-action="goto-tab" data-tab="menu">
            <span class="nav-item-icon">▦</span>
            <span>Menu</span>
          </button>
          <button class="nav-cart-fab" data-action="open-cart" title="Open Cart">
            <span>🛒</span>
            <span class="cart-fab-badge">${cartCount}</span>
          </button>
          <button class="nav-item ${ui.customerTab === 'rewards' ? 'active' : ''}" data-action="goto-tab" data-tab="rewards">
            <span class="nav-item-icon">☆</span>
            <span>Rewards</span>
          </button>
          <button class="nav-item ${ui.customerTab === 'profile' ? 'active' : ''}" data-action="goto-tab" data-tab="profile">
            <span class="nav-item-icon">👤</span>
            <span>Profile</span>
          </button>
        </nav>
      </div>
    `;
  }

  /* ------------------------------------------------------------------------
     RENDER: CHEF KITCHEN DISPLAY PAGE
     ------------------------------------------------------------------------ */
  function renderChefPage() {
    const all = state.orders;
    const counts = {
      all: all.length,
      pending: all.filter((o) => o.status === 'pending').length,
      cooking: all.filter((o) => o.status === 'cooking').length,
      ready: all.filter((o) => o.status === 'ready' || o.status === 'delivering').length,
      completed: all.filter((o) => o.status === 'completed').length,
    };

    const filtered = all.filter((o) => {
      if (ui.chefFilter === 'all') return true;
      if (ui.chefFilter === 'ready')
        return o.status === 'ready' || o.status === 'delivering';
      return o.status === ui.chefFilter;
    });

    const withEta = all.filter((o) => o.estimatedMinutes);
    const avgEta =
      withEta.length > 0
        ? Math.round(
            withEta.reduce((s, o) => s + Number(o.estimatedMinutes), 0) /
              withEta.length
          )
        : state.store.defaultPrepMin || 20;

    return `
      <main class="workspace-shell">
        <div class="workspace-header">
          <div>
            <h1 class="workspace-title"><span>Chef</span> Kitchen Display</h1>
            <p class="workspace-sub">Receive orders from ${esc(state.store.name)}, estimate cooking time, and update customers live.</p>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
            <button class="btn ${ui.chefSound ? 'btn-green' : 'btn-soft'} btn-sm" data-action="toggle-chef-sound">
              ${ui.chefSound ? '🔔 Sound On' : '🔕 Sound Muted'}
            </button>
            <button class="btn btn-outline btn-sm" data-action="route" data-route="customer">View Customer Page</button>
          </div>
        </div>

        <div class="stats-row">
          <div class="stat-card">
            <div class="stat-label">New Orders</div>
            <div class="stat-val orange">${counts.pending}</div>
          </div>
          <div class="stat-card">
            <div class="stat-label">Cooking Now</div>
            <div class="stat-val">${counts.cooking}</div>
          </div>
          <div class="stat-card">
            <div class="stat-label">Ready / Delivery</div>
            <div class="stat-val green">${counts.ready}</div>
          </div>
          <div class="stat-card">
            <div class="stat-label">Avg Cook Est.</div>
            <div class="stat-val">${avgEta} min</div>
          </div>
        </div>

        <div class="filter-tabs no-scrollbar">
          ${[
            ['all', `All (${counts.all})`],
            ['pending', `New (${counts.pending})`],
            ['cooking', `Cooking (${counts.cooking})`],
            ['ready', `Ready / Out (${counts.ready})`],
            ['completed', `Completed (${counts.completed})`],
          ]
            .map(
              ([id, label]) => `
              <button class="filter-tab ${ui.chefFilter === id ? 'active' : ''}" data-action="chef-filter" data-filter="${id}">
                ${label}
              </button>
            `
            )
            .join('')}
        </div>

        ${
          filtered.length === 0
            ? `<div class="empty-state">
                <div class="empty-state-icon">👨‍🍳</div>
                <h3>No orders in this queue</h3>
                <p>Orders placed on the Customer page appear here instantly in real time.</p>
              </div>`
            : `<div class="chef-grid">${filtered.map(renderChefTicket).join('')}</div>`
        }
      </main>
    `;
  }

  function renderChefTicket(o) {
    const customVal =
      ui.chefCustomEta[o.id] !== undefined
        ? ui.chefCustomEta[o.id]
        : o.estimatedMinutes || 20;
    const isFinished = o.status === 'completed' || o.status === 'cancelled';

    return `
      <article class="ticket-card status-${esc(o.status)}">
        <div class="ticket-head">
          <div>
            <h3 class="ticket-id">${esc(o.id)}</h3>
            <div class="ticket-time">Ordered ${timeAgo(o.createdAt)}</div>
          </div>
          <span class="status-badge status-${esc(o.status)}">${statusIcon(o.status)} ${formatStatusLabel(o.status)}</span>
        </div>

        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <span class="type-badge ${o.fulfillment === 'delivery' ? 'type-delivery' : 'type-order'}">
            ${
              o.fulfillment === 'delivery'
                ? `🛵 To Delivery (+${money(o.deliveryFee)})`
                : '🛍️ To Order (Pickup)'
            }
          </span>
          <span class="type-badge" style="background:#f3ede6;color:#4f463d;">
            💳 ${esc(o.paymentMethodName)} · ${money(o.total)}
          </span>
        </div>

        <div class="ticket-meta">
          <div><strong>Customer:</strong> ${esc(o.customerName)} · ${esc(o.customerPhone)}</div>
          ${
            o.fulfillment === 'delivery' && o.deliveryLocation
              ? `<div>
                  <strong>Drop-off:</strong> ${esc(o.deliveryLocation.landmark)} (${esc(o.deliveryLocation.area)})
                  ${o.deliveryLocation.note ? ` — <em>${esc(o.deliveryLocation.note)}</em>` : ''}
                  <button class="section-link" style="padding:1px 6px;font-size:11.5px;" data-action="chef-view-map" data-id="${esc(o.id)}">View Shire Map →</button>
                </div>`
              : ''
          }
          ${o.paymentRef ? `<div><strong>Pay Ref:</strong> ${esc(o.paymentRef)}</div>` : ''}
        </div>

        <div class="ticket-items">
          ${o.items
            .map(
              (it) => `
              <div class="ticket-item-row">
                <div style="display:flex;align-items:flex-start;">
                  <span class="ticket-qty">${it.qty}</span>
                  <div>
                    <div style="font-weight:700;">${esc(it.name)}</div>
                    ${it.note ? `<div style="font-size:11.5px;color:var(--orange);font-weight:600;">Note: ${esc(it.note)}</div>` : ''}
                  </div>
                </div>
                <span style="font-weight:700;color:var(--ink-secondary);">${money(it.price * it.qty)}</span>
              </div>
            `
            )
            .join('')}
          ${
            o.notes
              ? `<div style="margin-top:7px;padding-top:7px;border-top:1px dashed var(--border);font-size:12px;color:var(--green-hero);font-weight:700;">Kitchen Note: ${esc(o.notes)}</div>`
              : ''
          }
        </div>

        ${
          !isFinished
            ? `
          <div class="eta-estimator">
            <div class="eta-estimator-title">
              <span>⏱ Estimate Cooking Time</span>
              <span data-countdown-id="${esc(o.id)}" style="color:var(--green-hero);">
                ${
                  o.estimatedMinutes
                    ? `${o.estimatedMinutes} min (${formatCountdown(getRemainingSeconds(o))})`
                    : 'Not set yet'
                }
              </span>
            </div>
            <div class="eta-presets">
              ${[10, 15, 20, 25, 30, 45, 60]
                .map(
                  (m) => `
                  <button type="button" class="eta-preset-btn ${Number(o.estimatedMinutes) === m ? 'selected' : ''}" data-action="chef-set-eta" data-id="${esc(o.id)}" data-minutes="${m}">
                    ${m}m
                  </button>
                `
                )
                .join('')}
            </div>
            <div class="eta-custom-row">
              <input
                type="number"
                min="1"
                max="240"
                class="input"
                style="padding:7px 10px;font-size:12.5px;"
                placeholder="Minutes"
                value="${esc(customVal)}"
                data-input="chef-custom-eta"
                data-id="${esc(o.id)}"
              />
              <button type="button" class="btn btn-primary btn-sm" data-action="chef-send-custom-eta" data-id="${esc(o.id)}">
                Send Time
              </button>
            </div>
          </div>
          `
            : ''
        }

        <div class="ticket-actions">
          ${
            o.status === 'pending'
              ? `<button class="btn btn-primary btn-sm" style="flex:1;" data-action="chef-status" data-id="${esc(o.id)}" data-status="cooking">Start Cooking</button>`
              : ''
          }
          ${
            o.status === 'cooking'
              ? `<button class="btn btn-green btn-sm" style="flex:1;" data-action="chef-status" data-id="${esc(o.id)}" data-status="ready">Mark Ready</button>`
              : ''
          }
          ${
            o.status === 'ready' && o.fulfillment === 'delivery'
              ? `<button class="btn btn-primary btn-sm" style="flex:1;background:var(--info);" data-action="chef-status" data-id="${esc(o.id)}" data-status="delivering">Out for Delivery</button>`
              : ''
          }
          ${
            o.status === 'ready' || o.status === 'delivering'
              ? `<button class="btn btn-green btn-sm" style="flex:1;" data-action="chef-status" data-id="${esc(o.id)}" data-status="completed">Complete Order</button>`
              : ''
          }
        </div>
      </article>
    `;
  }

  /* ------------------------------------------------------------------------
     RENDER: ADMIN FULL CMS DASHBOARD
     ------------------------------------------------------------------------ */
  function renderAdminPage() {
    const tabs = [
      ['overview', '📊 Overview'],
      ['foods', `🍽️ Menu Items (${state.foods.length})`],
      ['categories', `📂 Categories (${state.categories.length})`],
      ['store', '🎨 Customer Page'],
      ['payments', '💳 Payments'],
      ['orders', `🧾 Orders (${state.orders.length})`],
    ];

    let body = '';
    if (ui.adminTab === 'overview') body = renderAdminOverview();
    else if (ui.adminTab === 'foods') body = renderAdminFoods();
    else if (ui.adminTab === 'categories') body = renderAdminCategories();
    else if (ui.adminTab === 'store') body = renderAdminStoreEditor();
    else if (ui.adminTab === 'payments') body = renderAdminPayments();
    else body = renderAdminOrders();

    return `
      <main class="workspace-shell">
        <div class="workspace-header">
          <div>
            <h1 class="workspace-title"><span>Admin</span> Control Center</h1>
            <p class="workspace-sub">Edit food images, names, prices, categories, payments & everything on the Customer page.</p>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button class="btn btn-green btn-sm" data-action="route" data-route="customer">👀 Preview Customer Page</button>
            <button class="btn btn-soft btn-sm" data-action="admin-add-food">+ Add Food</button>
          </div>
        </div>

        <div class="admin-tabs no-scrollbar">
          ${tabs
            .map(
              ([id, label]) => `
              <button class="admin-tab ${ui.adminTab === id ? 'active' : ''}" data-action="admin-tab" data-tab="${id}">
                ${label}
              </button>
            `
            )
            .join('')}
        </div>

        ${body}
      </main>
    `;
  }

  function renderAdminOverview() {
    const revenue = state.orders
      .filter((o) => o.status !== 'cancelled')
      .reduce((s, o) => s + Number(o.total || 0), 0);
    const deliveries = state.orders.filter((o) => o.fulfillment === 'delivery').length;
    const active = state.orders.filter(
      (o) => !['completed', 'cancelled'].includes(o.status)
    ).length;

    return `
      <div class="stats-row">
        <div class="stat-card">
          <div class="stat-label">Total Revenue</div>
          <div class="stat-val orange">${money(revenue)}</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Total Orders</div>
          <div class="stat-val">${state.orders.length}</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Delivery Orders</div>
          <div class="stat-val green">${deliveries}</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Active Kitchen</div>
          <div class="stat-val">${active}</div>
        </div>
      </div>

      <div class="card-panel">
        <h3 style="margin:0 0 12px;font-size:16px;font-weight:800;">Quick Actions</h3>
        <div style="display:flex;flex-wrap:wrap;gap:10px;">
          <button class="btn btn-primary btn-sm" data-action="admin-add-food">+ Add New Food Item</button>
          <button class="btn btn-soft btn-sm" data-action="admin-tab" data-tab="store">🎨 Edit Hero & Branding</button>
          <button class="btn btn-soft btn-sm" data-action="admin-tab" data-tab="categories">📂 Manage Injera & Bread / Categories</button>
          <button class="btn btn-soft btn-sm" data-action="admin-tab" data-tab="payments">💳 Edit Telebirr & Bank Accounts</button>
          <button class="btn btn-outline btn-sm" data-action="admin-export">⬇ Export Backup JSON</button>
          <button class="btn btn-danger btn-sm" data-action="admin-reset-demo">↺ Reset Demo Data</button>
        </div>
      </div>

      <div class="admin-table-wrap">
        <table class="admin-table">
          <thead>
            <tr>
              <th>Order ID</th>
              <th>Customer</th>
              <th>Type</th>
              <th>Payment</th>
              <th>Total</th>
              <th>Chef ETA</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            ${
              state.orders.length === 0
                ? `<tr><td colspan="7" style="text-align:center;color:var(--muted);padding:24px;">No orders yet</td></tr>`
                : state.orders
                    .slice(0, 10)
                    .map(
                      (o) => `
                  <tr>
                    <td><strong>${esc(o.id)}</strong></td>
                    <td>${esc(o.customerName)}</td>
                    <td>${o.fulfillment === 'delivery' ? '🛵 Delivery' : '🛍️ To Order'}</td>
                    <td>${esc(o.paymentMethodName)}</td>
                    <td><strong style="color:var(--orange);">${money(o.total)}</strong></td>
                    <td>${o.estimatedMinutes ? `${o.estimatedMinutes} min` : '—'}</td>
                    <td><span class="status-badge status-${esc(o.status)}">${formatStatusLabel(o.status)}</span></td>
                  </tr>
                `
                    )
                    .join('')
            }
          </tbody>
        </table>
      </div>
    `;
  }

  function renderAdminFoods() {
    const q = ui.adminFoodSearch.trim().toLowerCase();
    const foods = state.foods.filter((f) => {
      const catOk =
        ui.adminFoodCategory === 'all' || f.categoryId === ui.adminFoodCategory;
      const qOk =
        !q ||
        f.name.toLowerCase().includes(q) ||
        (f.description || '').toLowerCase().includes(q);
      return catOk && qOk;
    });

    return `
      <div class="card-panel" style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between;">
        <div style="display:flex;flex-wrap:wrap;gap:8px;flex:1;min-width:220px;">
          <input
            class="input"
            style="max-width:260px;"
            placeholder="Search foods..."
            value="${esc(ui.adminFoodSearch)}"
            data-input="admin-food-search"
          />
          <select class="select" style="max-width:200px;" data-change="admin-food-cat">
            <option value="all" ${ui.adminFoodCategory === 'all' ? 'selected' : ''}>All Categories</option>
            ${state.categories
              .map(
                (c) =>
                  `<option value="${esc(c.id)}" ${ui.adminFoodCategory === c.id ? 'selected' : ''}>${esc(c.name)}</option>`
              )
              .join('')}
          </select>
        </div>
        <button class="btn btn-primary" data-action="admin-add-food">+ Add New Food</button>
      </div>

      <div class="admin-food-grid">
        ${foods
          .map(
            (f) => `
          <div class="admin-food-card">
            <div class="admin-food-thumb">
              ${
                f.image
                  ? `<img src="${esc(f.image)}" alt="${esc(f.name)}" onerror="this.style.display='none';this.nextElementSibling.style.display='inline';" /><span style="display:none;">${esc(f.emoji || '🍽️')}</span>`
                  : `<span>${esc(f.emoji || '🍽️')}</span>`
              }
            </div>
            <div class="admin-food-body">
              <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:6px;">
                <strong style="font-size:14px;line-height:1.2;">${esc(f.name)}</strong>
                <span style="color:var(--orange);font-weight:800;font-size:13.5px;white-space:nowrap;">${money(f.price)}</span>
              </div>
              <div style="font-size:11.5px;color:var(--muted);font-weight:600;">
                ${esc(getCategoryName(f.categoryId))}
                ${f.popular ? ' · ⭐ Popular' : ''}
                ${!f.available ? ' · <span style="color:var(--danger);">Sold Out</span>' : ''}
              </div>
              <div style="display:flex;gap:6px;margin-top:auto;padding-top:6px;">
                <button class="btn btn-soft btn-sm" data-action="admin-edit-food" data-id="${esc(f.id)}">✏️ Edit</button>
                <button class="btn btn-outline btn-sm" data-action="admin-toggle-food" data-id="${esc(f.id)}">
                  ${f.available ? 'Hide' : 'Show'}
                </button>
                <button class="btn btn-danger btn-sm" data-action="admin-delete-food" data-id="${esc(f.id)}">🗑</button>
              </div>
            </div>
          </div>
        `
          )
          .join('')}
      </div>
    `;
  }

  function renderAdminCategories() {
    return `
      <div class="card-panel">
        <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;margin-bottom:14px;">
          <div>
            <h3 style="margin:0;font-size:16px;font-weight:800;">Menu Categories</h3>
            <p style="margin:3px 0 0;font-size:12.5px;color:var(--muted);">Reorder categories shown at the top of the Customer page. <strong>Injera & Bread</strong> stays first!</p>
          </div>
          <button class="btn btn-primary btn-sm" data-action="admin-add-cat">+ Add Category</button>
        </div>

        ${state.categories
          .map(
            (c, idx) => `
          <div class="cat-admin-row">
            <div class="category-icon-box" style="width:42px;height:42px;">
              ${
                c.image
                  ? `<img src="${esc(c.image)}" alt="${esc(c.name)}" onerror="this.style.display='none';this.nextElementSibling.style.display='inline';" /><span style="display:none;">${esc(c.icon || '🍽️')}</span>`
                  : `<span>${esc(c.icon || '🍽️')}</span>`
              }
            </div>
            <div style="flex:1;min-width:0;">
              <div style="font-weight:800;font-size:14px;">#${idx + 1} · ${esc(c.name)}</div>
              <div style="font-size:11.5px;color:var(--muted);">${
                c.id === 'bestsellers'
                  ? 'Shows popular items automatically'
                  : `${state.foods.filter((f) => f.categoryId === c.id).length} items`
              }</div>
            </div>
            <div style="display:flex;gap:5px;flex-wrap:wrap;">
              <button class="btn btn-soft btn-sm" data-action="admin-move-cat" data-id="${esc(c.id)}" data-dir="-1" ${idx === 0 ? 'disabled style="opacity:0.4;"' : ''}>↑</button>
              <button class="btn btn-soft btn-sm" data-action="admin-move-cat" data-id="${esc(c.id)}" data-dir="1" ${idx === state.categories.length - 1 ? 'disabled style="opacity:0.4;"' : ''}>↓</button>
              <button class="btn btn-outline btn-sm" data-action="admin-edit-cat" data-id="${esc(c.id)}">Edit</button>
              <button class="btn btn-danger btn-sm" data-action="admin-delete-cat" data-id="${esc(c.id)}">🗑</button>
            </div>
          </div>
        `
          )
          .join('')}
      </div>
    `;
  }

  function renderAdminStoreEditor() {
    const s = state.store;
    return `
      <form id="admin-store-form" class="card-panel">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:14px;flex-wrap:wrap;">
          <div>
            <h3 style="margin:0;font-size:17px;font-weight:800;">Edit Customer Page Content & Branding</h3>
            <p style="margin:3px 0 0;font-size:12.5px;color:var(--muted);">Changes immediately update the live Customer storefront.</p>
          </div>
          <button type="submit" class="btn btn-primary">💾 Save Changes</button>
        </div>

        <div class="form-grid-2">
          <div class="field">
            <label>Cafe Brand Name</label>
            <input class="input" name="name" value="${esc(s.name)}" required />
          </div>
          <div class="field">
            <label>Tagline Under Name</label>
            <input class="input" name="tagline" value="${esc(s.tagline)}" />
          </div>
          <div class="field">
            <label>Deliver To Label</label>
            <input class="input" name="deliverLabel" value="${esc(s.deliverLabel)}" />
          </div>
          <div class="field">
            <label>City / Location Text</label>
            <input class="input" name="location" value="${esc(s.location)}" />
          </div>
          <div class="field">
            <label>Delivery Fee (Birr)</label>
            <input class="input" type="number" min="0" name="deliveryFee" value="${esc(s.deliveryFee)}" required />
          </div>
          <div class="field">
            <label>Currency Symbol</label>
            <input class="input" name="currency" value="${esc(s.currency)}" />
          </div>
          <div class="field">
            <label>Cafe Phone</label>
            <input class="input" name="phone" value="${esc(s.phone)}" />
          </div>
          <div class="field">
            <label>Cafe Address</label>
            <input class="input" name="address" value="${esc(s.address)}" />
          </div>
        </div>

        <hr style="border:none;border-top:1px solid var(--border);margin:14px 0;" />

        <h4 style="margin:0 0 10px;font-size:14.5px;font-weight:800;">Hero Banner Section</h4>
        <div class="form-grid-2">
          <div class="field">
            <label>Hero Eyebrow</label>
            <input class="input" name="heroEyebrow" value="${esc(s.heroEyebrow)}" />
          </div>
          <div class="field">
            <label>Hero Button Text</label>
            <input class="input" name="heroButtonText" value="${esc(s.heroButtonText)}" />
          </div>
        </div>
        <div class="field">
          <label>Hero Big Headline (use Enter for 2 lines)</label>
          <textarea class="textarea" name="heroTitle" style="min-height:60px;">${esc(s.heroTitle)}</textarea>
        </div>
        <div class="field">
          <label>Hero Subtitle</label>
          <textarea class="textarea" name="heroSubtitle" style="min-height:56px;">${esc(s.heroSubtitle)}</textarea>
        </div>

        <div class="field">
          <label>Hero Image (Upload file or paste URL)</label>
          <div class="image-upload-zone">
            <div class="image-preview-box">
              <img id="store-hero-preview" src="${esc(s.heroImage)}" alt="Hero preview" onerror="this.style.opacity='0.3';" />
            </div>
            <div style="flex:1;min-width:0;display:flex;flex-direction:column;gap:7px;">
              <input class="input" name="heroImage" id="store-hero-url" value="${esc(s.heroImage)}" placeholder="./images/hero-salad.jpg or https://..." />
              <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
                <label class="btn btn-soft btn-sm" style="cursor:pointer;">
                  📷 Upload Image
                  <input type="file" accept="image/*" hidden data-upload="store-hero" />
                </label>
                <span style="font-size:11.5px;color:var(--muted);">Auto-resized for fast saving</span>
              </div>
            </div>
          </div>
        </div>

        <hr style="border:none;border-top:1px solid var(--border);margin:14px 0;" />

        <div class="form-grid-2">
          <div class="field">
            <label>Popular Section Title</label>
            <input class="input" name="popularTitle" value="${esc(s.popularTitle)}" />
          </div>
          <div class="field">
            <label>View All Link Text</label>
            <input class="input" name="viewAllText" value="${esc(s.viewAllText)}" />
          </div>
        </div>
        <div class="field">
          <label>Search Bar Placeholder</label>
          <input class="input" name="searchPlaceholder" value="${esc(s.searchPlaceholder)}" />
        </div>

        <div class="field">
          <label class="switch-row">
            <input type="checkbox" name="announcementEnabled" ${s.announcementEnabled ? 'checked' : ''} />
            <span>Show Top Announcement Banner</span>
          </label>
          <input class="input" name="announcementText" value="${esc(s.announcementText)}" style="margin-top:6px;" />
        </div>

        <button type="submit" class="btn btn-primary btn-block">💾 Save All Customer Page Settings</button>
      </form>
    `;
  }

  function renderAdminPayments() {
    return `
      <div class="card-panel">
        <h3 style="margin:0 0 4px;font-size:17px;font-weight:800;">Payment Methods (Ethiopian Banks & Wallets)</h3>
        <p style="margin:0 0 14px;font-size:12.5px;color:var(--muted);">
          Configure account numbers & instructions for Telebirr, CBE Birr, CBE, Bank of Abyssinia, and Dashen Bank.
        </p>

        ${state.paymentMethods
          .map(
            (p) => `
          <form class="pay-admin-card" data-payment-form="${esc(p.id)}">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:10px;flex-wrap:wrap;">
              <div style="display:flex;align-items:center;gap:9px;">
                <span class="payment-monogram" style="background:${esc(p.color)};width:34px;height:34px;font-size:12px;">${esc(p.short)}</span>
                <div>
                  <strong style="font-size:14.5px;">${esc(p.name)}</strong>
                  <div style="font-size:11.5px;color:var(--muted);">${esc(p.type)}</div>
                </div>
              </div>
              <label class="switch-row">
                <input type="checkbox" name="enabled" ${p.enabled ? 'checked' : ''} />
                <span>Enabled</span>
              </label>
            </div>
            <div class="form-grid-2">
              <div class="field">
                <label>Display Name</label>
                <input class="input" name="name" value="${esc(p.name)}" required />
              </div>
              <div class="field">
                <label>Account Name</label>
                <input class="input" name="accountName" value="${esc(p.accountName)}" required />
              </div>
            </div>
            <div class="field">
              <label>Phone / Account Number</label>
              <input class="input" name="accountNumber" value="${esc(p.accountNumber)}" required />
            </div>
            <div class="field">
              <label>Customer Instructions</label>
              <textarea class="textarea" name="instructions" style="min-height:54px;">${esc(p.instructions)}</textarea>
            </div>
            <button type="submit" class="btn btn-green btn-sm">💾 Save ${esc(p.name)}</button>
          </form>
        `
          )
          .join('')}
      </div>
    `;
  }

  function renderAdminOrders() {
    return `
      <div class="admin-table-wrap">
        <table class="admin-table">
          <thead>
            <tr>
              <th>Order ID</th>
              <th>Customer / Phone</th>
              <th>Items</th>
              <th>Type & Location</th>
              <th>Payment</th>
              <th>Total</th>
              <th>Chef ETA</th>
              <th>Status</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            ${
              state.orders.length === 0
                ? `<tr><td colspan="9" style="text-align:center;color:var(--muted);padding:26px;">No orders found</td></tr>`
                : state.orders
                    .map(
                      (o) => `
                  <tr>
                    <td><strong>${esc(o.id)}</strong><div style="font-size:11px;color:var(--muted);">${timeAgo(o.createdAt)}</div></td>
                    <td><strong>${esc(o.customerName)}</strong><div style="font-size:11px;color:var(--muted);">${esc(o.customerPhone)}</div></td>
                    <td style="max-width:220px;white-space:normal;">${o.items.map((it) => `${it.qty}× ${esc(it.name)}`).join(', ')}</td>
                    <td>
                      ${
                        o.fulfillment === 'delivery'
                          ? `🛵 Delivery (+${money(o.deliveryFee)})<div style="font-size:11px;color:var(--muted);">${esc(o.deliveryLocation?.landmark || 'Shire')}</div>`
                          : '🛍️ To Order'
                      }
                    </td>
                    <td>${esc(o.paymentMethodName)}<div style="font-size:11px;color:var(--muted);">${esc(o.paymentRef)}</div></td>
                    <td><strong style="color:var(--orange);">${money(o.total)}</strong></td>
                    <td>${o.estimatedMinutes ? `${o.estimatedMinutes} min` : '—'}</td>
                    <td>
                      <select class="select" style="padding:5px 8px;font-size:12px;" data-change="admin-order-status" data-id="${esc(o.id)}">
                        ${['pending', 'cooking', 'ready', 'delivering', 'completed', 'cancelled']
                          .map(
                            (st) =>
                              `<option value="${st}" ${o.status === st ? 'selected' : ''}>${formatStatusLabel(st)}</option>`
                          )
                          .join('')}
                      </select>
                    </td>
                    <td>
                      <button class="btn btn-danger btn-sm" data-action="admin-delete-order" data-id="${esc(o.id)}">🗑</button>
                    </td>
                  </tr>
                `
                    )
                    .join('')
            }
          </tbody>
        </table>
      </div>
    `;
  }

  /* ------------------------------------------------------------------------
     RENDER: MODALS
     ------------------------------------------------------------------------ */
  function renderModal() {
    const m = ui.modal;
    if (!m) return '';

    if (m.type === 'food') {
      const f = state.foods.find((x) => x.id === m.foodId);
      if (!f) return '';
      const qty = m.qty || 1;
      return `
        <div class="modal-backdrop" data-action="close-modal-bg">
          <div class="modal-sheet">
            <div class="modal-header">
              <h3 class="modal-title">${esc(f.name)}</h3>
              <button class="modal-close" data-action="close-modal">×</button>
            </div>
            <div class="modal-body">
              <div class="food-img-well" style="aspect-ratio:16/10;border-radius:18px;margin-bottom:14px;">
                ${
                  f.image
                    ? `<img src="${esc(f.image)}" alt="${esc(f.name)}" />`
                    : `<span class="food-emoji-fallback" style="font-size:64px;">${esc(f.emoji || '🍽️')}</span>`
                }
              </div>
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
                <span class="type-badge type-order">${esc(getCategoryName(f.categoryId))}</span>
                <span style="font-size:20px;font-weight:800;color:var(--orange);">${money(f.price)}</span>
              </div>
              <p style="font-size:14px;line-height:1.5;color:var(--ink-secondary);margin:0 0 12px;">
                ${esc(f.description || 'Prepared fresh to order at Ablex Cafe.')}
              </p>
              <div style="font-size:12px;font-weight:700;color:var(--green-mid);margin-bottom:14px;">
                ⏱ Typical prep time: ~${Number(f.prepMinutes || 20)} min (Chef confirms exact time after order)
              </div>
              <div class="field">
                <label>Special Instructions (optional)</label>
                <input class="input" id="food-modal-note" placeholder="e.g. extra green chili, less salt, cut in half..." value="${esc(m.note || '')}" />
              </div>
            </div>
            <div class="modal-footer" style="display:flex;align-items:center;gap:12px;">
              <div class="qty-control" style="padding:5px;">
                <button class="qty-btn" data-action="food-modal-qty" data-delta="-1">−</button>
                <span class="qty-val">${qty}</span>
                <button class="qty-btn plus" data-action="food-modal-qty" data-delta="1">+</button>
              </div>
              <button class="btn btn-primary" style="flex:1;" data-action="food-modal-add" data-id="${esc(f.id)}" ${f.available ? '' : 'disabled'}>
                ${f.available ? `Add to Cart · ${money(f.price * qty)}` : 'Sold Out'}
              </button>
            </div>
          </div>
        </div>
      `;
    }

    if (m.type === 'cart') {
      const subtotal = getCartSubtotal();
      const deliveryFee = getDeliveryFee();
      const total = subtotal + deliveryFee;
      const enabledPayments = state.paymentMethods.filter((p) => p.enabled);
      const selectedPay =
        enabledPayments.find((p) => p.id === ui.paymentMethodId) ||
        enabledPayments[0];
      if (selectedPay && ui.paymentMethodId !== selectedPay.id) {
        ui.paymentMethodId = selectedPay.id;
      }

      return `
        <div class="modal-backdrop" data-action="close-modal-bg">
          <div class="modal-sheet wide">
            <div class="modal-header">
              <h3 class="modal-title">🛒 Your Order & Checkout</h3>
              <button class="modal-close" data-action="close-modal">×</button>
            </div>
            <div class="modal-body">
              ${
                ui.cart.length === 0
                  ? `<div class="empty-state">
                      <div class="empty-state-icon">🛒</div>
                      <h3>Your cart is empty</h3>
                      <p>Tap any dish and click + to build your order.</p>
                    </div>`
                  : `
                <!-- Cart Items -->
                <div style="margin-bottom:16px;">
                  ${ui.cart
                    .map(
                      (it, idx) => `
                    <div class="cart-item">
                      <div class="cart-item-img">
                        ${
                          it.image
                            ? `<img src="${esc(it.image)}" alt="${esc(it.name)}" />`
                            : `<span>${esc(it.emoji)}</span>`
                        }
                      </div>
                      <div class="cart-item-info">
                        <p class="cart-item-name">${esc(it.name)}</p>
                        <div class="cart-item-meta">${money(it.price * it.qty)}</div>
                        ${it.note ? `<div class="cart-item-note">Note: ${esc(it.note)}</div>` : ''}
                      </div>
                      <div class="qty-control">
                        <button class="qty-btn" data-action="cart-qty" data-idx="${idx}" data-delta="-1">−</button>
                        <span class="qty-val">${it.qty}</span>
                        <button class="qty-btn plus" data-action="cart-qty" data-idx="${idx}" data-delta="1">+</button>
                      </div>
                    </div>
                  `
                    )
                    .join('')}
                </div>

                <!-- Order Method: To Order vs To Delivery -->
                <h4 style="margin:0 0 8px;font-size:13.5px;font-weight:800;">1. Choose Order Method</h4>
                <div class="fulfillment-toggle">
                  <button type="button" class="fulfill-option ${ui.fulfillment === 'order' ? 'active' : ''}" data-action="set-fulfillment" data-mode="order">
                    <div class="fulfill-head">
                      <span>🛍️ To Order</span>
                      <span class="fulfill-fee free">Free</span>
                    </div>
                    <span class="fulfill-sub">Pickup / Dine-in at Ablex Cafe</span>
                  </button>
                  <button type="button" class="fulfill-option ${ui.fulfillment === 'delivery' ? 'active' : ''}" data-action="set-fulfillment" data-mode="delivery">
                    <div class="fulfill-head">
                      <span>🛵 To Delivery</span>
                      <span class="fulfill-fee">+${money(state.store.deliveryFee)}</span>
                    </div>
                    <span class="fulfill-sub">Shire map + ${money(state.store.deliveryFee)} every order</span>
                  </button>
                </div>

                ${
                  ui.fulfillment === 'delivery'
                    ? `
                  ${renderShireMapMarkup(ui.deliveryLocation, true, 'checkout')}
                  <div class="field">
                    <label>House / Gate / Landmark Details</label>
                    <input
                      class="input"
                      data-input="delivery-note"
                      placeholder="e.g. Next to yellow gate, call on arrival"
                      value="${esc(ui.deliveryLocation.note || '')}"
                    />
                  </div>
                  `
                    : ''
                }

                <!-- Payment Methods -->
                <h4 style="margin:14px 0 8px;font-size:13.5px;font-weight:800;">
                  2. Payment Method
                  <span style="color:var(--orange);font-weight:700;font-size:12px;">
                    (${ui.fulfillment === 'delivery' ? 'To Order + Delivery +50 Br' : 'To Order Only'})
                  </span>
                </h4>

                <div class="payment-grid">
                  ${enabledPayments
                    .map(
                      (p) => `
                    <button type="button" class="payment-card ${ui.paymentMethodId === p.id ? 'active' : ''}" data-action="select-payment" data-id="${esc(p.id)}">
                      <div class="payment-brand-row">
                        <span class="payment-monogram" style="background:${esc(p.color)};">${esc(p.short)}</span>
                        <span class="payment-card-name">${esc(p.name)}</span>
                      </div>
                      <span class="payment-card-type">${esc(p.type)}</span>
                    </button>
                  `
                    )
                    .join('')}
                </div>

                ${
                  selectedPay
                    ? `
                  <div class="payment-details-box">
                    <div style="font-size:12.5px;font-weight:800;color:var(--ink);">
                      Pay <span style="color:var(--orange);">${money(total)}</span> via ${esc(selectedPay.name)} (${esc(selectedPay.accountName)})
                    </div>
                    <div class="payment-account-row">
                      <span>${esc(selectedPay.accountNumber)}</span>
                      <button type="button" class="btn btn-soft btn-sm" data-action="copy-text" data-text="${esc(selectedPay.accountNumber)}">Copy</button>
                    </div>
                    <div style="font-size:11.5px;color:var(--muted);line-height:1.4;margin-bottom:8px;">
                      ${esc(selectedPay.instructions)}
                    </div>
                    <div class="field" style="margin-bottom:0;">
                      <label>Transaction / Reference ID (optional now)</label>
                      <input
                        class="input"
                        data-input="payment-ref"
                        placeholder="e.g. TB928374XY or FT24129..."
                        value="${esc(ui.paymentRef)}"
                      />
                    </div>
                  </div>
                  `
                    : ''
                }

                <!-- Customer details -->
                <h4 style="margin:14px 0 8px;font-size:13.5px;font-weight:800;">3. Your Details</h4>
                <div class="form-grid-2">
                  <div class="field">
                    <label>Your Name</label>
                    <input class="input" data-input="customer-name" placeholder="e.g. Dawit" value="${esc(ui.customerName)}" />
                  </div>
                  <div class="field">
                    <label>Phone Number *</label>
                    <input class="input" data-input="customer-phone" placeholder="+251 9..." value="${esc(ui.customerPhone)}" />
                  </div>
                </div>
                <div class="field">
                  <label>Order Note for Chef (optional)</label>
                  <input class="input" data-input="checkout-notes" placeholder="Spice level, allergies, etc." value="${esc(ui.checkoutNotes)}" />
                </div>

                <!-- Price Summary -->
                <div class="summary-box">
                  <div class="summary-row">
                    <span>Order Subtotal (${getCartCount()} items)</span>
                    <span>${money(subtotal)}</span>
                  </div>
                  <div class="summary-row">
                    <span>${
                      ui.fulfillment === 'delivery'
                        ? `Delivery Fee (Shire)`
                        : `To Order (Pickup at Cafe)`
                    }</span>
                    <span style="color:${ui.fulfillment === 'delivery' ? 'var(--orange)' : 'var(--green-hero)'};font-weight:800;">
                      ${ui.fulfillment === 'delivery' ? `+${money(deliveryFee)}` : 'Free (0 Br)'}
                    </span>
                  </div>
                  <div class="summary-row total">
                    <span>Total to Pay</span>
                    <span style="color:var(--orange);">${money(total)}</span>
                  </div>
                </div>
                `
              }
            </div>
            ${
              ui.cart.length > 0
                ? `
              <div class="modal-footer">
                <button class="btn btn-primary btn-block" style="padding:14px 20px;font-size:15px;" data-action="place-order">
                  Send Order to Chef · ${money(total)} →
                </button>
              </div>
              `
                : ''
            }
          </div>
        </div>
      `;
    }

    if (m.type === 'location') {
      return `
        <div class="modal-backdrop" data-action="close-modal-bg">
          <div class="modal-sheet wide">
            <div class="modal-header">
              <h3 class="modal-title">📍 Choose Delivery Location in Shire</h3>
              <button class="modal-close" data-action="close-modal">×</button>
            </div>
            <div class="modal-body">
              <p style="margin:0 0 10px;font-size:13px;color:var(--ink-secondary);">
                Tap anywhere on the Shire, Tigray map or choose a landmark below. Flat delivery fee is <strong>${money(state.store.deliveryFee)}</strong> per order.
              </p>
              ${renderShireMapMarkup(ui.deliveryLocation, true, 'location-modal')}
              <div class="field">
                <label>Delivery Instructions</label>
                <input class="input" data-input="delivery-note" value="${esc(ui.deliveryLocation.note || '')}" placeholder="Building, gate color, phone tip..." />
              </div>
            </div>
            <div class="modal-footer">
              <button class="btn btn-primary btn-block" data-action="close-modal">Confirm Location in Shire</button>
            </div>
          </div>
        </div>
      `;
    }

    if (m.type === 'chef-map') {
      const o = state.orders.find((x) => x.id === m.orderId);
      if (!o || !o.deliveryLocation) return '';
      return `
        <div class="modal-backdrop" data-action="close-modal-bg">
          <div class="modal-sheet wide">
            <div class="modal-header">
              <h3 class="modal-title">🛵 Delivery Pin — ${esc(o.id)}</h3>
              <button class="modal-close" data-action="close-modal">×</button>
            </div>
            <div class="modal-body">
              <p style="margin:0 0 10px;font-size:13.5px;">
                <strong>${esc(o.customerName)}</strong> (${esc(o.customerPhone)}) · ${esc(o.deliveryLocation.landmark)}
                ${o.deliveryLocation.note ? `<br/><em style="color:var(--muted);">${esc(o.deliveryLocation.note)}</em>` : ''}
              </p>
              ${renderShireMapMarkup(o.deliveryLocation, false, 'chef-preview')}
            </div>
          </div>
        </div>
      `;
    }

    if (m.type === 'tracker') {
      const o = state.orders.find((x) => x.id === m.orderId);
      if (!o) return '';
      const steps =
        o.fulfillment === 'delivery'
          ? [
              ['pending', 'Order Sent', 'Sent directly to Ablex Cafe kitchen'],
              ['cooking', 'Chef Cooking', o.estimatedMinutes ? `Estimated time: ${o.estimatedMinutes} min` : 'Waiting for chef estimate'],
              ['ready', 'Food Ready', 'Hot & packed for delivery'],
              ['delivering', 'Out for Delivery', `Heading to ${o.deliveryLocation?.landmark || 'Shire'}`],
              ['completed', 'Delivered', 'Enjoy your meal!'],
            ]
          : [
              ['pending', 'Order Sent', 'Sent directly to Ablex Cafe kitchen'],
              ['cooking', 'Chef Cooking', o.estimatedMinutes ? `Estimated time: ${o.estimatedMinutes} min` : 'Waiting for chef estimate'],
              ['ready', 'Ready for Pickup', 'Pick up at Ablex Cafe counter'],
              ['completed', 'Completed', 'Thank you for ordering!'],
            ];
      const currentIdx = steps.findIndex(([id]) => id === o.status);

      return `
        <div class="modal-backdrop" data-action="close-modal-bg">
          <div class="modal-sheet">
            <div class="modal-header">
              <h3 class="modal-title">Track Order ${esc(o.id)}</h3>
              <button class="modal-close" data-action="close-modal">×</button>
            </div>
            <div class="modal-body">
              <div class="tracker-countdown-card">
                <div style="font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;opacity:0.85;">
                  ${o.estimatedMinutes ? "Chef's Cooking Estimate" : 'Order Received'}
                </div>
                <div class="tracker-timer-num" data-countdown-id="${esc(o.id)}">
                  ${
                    o.status === 'completed'
                      ? 'Done!'
                      : o.status === 'ready'
                      ? 'Ready!'
                      : o.status === 'delivering'
                      ? 'On the way'
                      : o.estimatedMinutes
                      ? formatCountdown(getRemainingSeconds(o))
                      : 'Pending'
                  }
                </div>
                <div style="font-size:12.5px;opacity:0.9;">
                  ${
                    o.estimatedMinutes
                      ? `Total estimate: ${o.estimatedMinutes} minutes`
                      : 'The Chef will set your exact cooking time shortly!'
                  }
                </div>
              </div>

              <div class="tracker-steps">
                ${steps
                  .map(([id, title, sub], idx) => {
                    const cls =
                      idx < currentIdx
                        ? 'done'
                        : idx === currentIdx
                        ? 'current'
                        : '';
                    return `
                      <div class="tracker-step ${cls}">
                        <div class="tracker-dot">${idx < currentIdx ? '✓' : idx + 1}</div>
                        <div>
                          <div style="font-weight:800;font-size:14px;">${esc(title)}</div>
                          <div style="font-size:12px;color:var(--muted);">${esc(sub)}</div>
                        </div>
                      </div>
                    `;
                  })
                  .join('')}
              </div>

              <div class="summary-box">
                <div class="summary-row"><span>Payment Method</span><strong>${esc(o.paymentMethodName)}</strong></div>
                <div class="summary-row"><span>Type</span><strong>${o.fulfillment === 'delivery' ? '🛵 To Delivery' : '🛍️ To Order'}</strong></div>
                ${
                  o.fulfillment === 'delivery'
                    ? `<div class="summary-row"><span>Delivery Fee</span><strong>${money(o.deliveryFee)}</strong></div>`
                    : ''
                }
                <div class="summary-row total"><span>Total</span><span style="color:var(--orange);">${money(o.total)}</span></div>
              </div>
            </div>
            <div class="modal-footer" style="display:flex;gap:8px;">
              <button class="btn btn-soft" style="flex:1;" data-action="close-modal">Close</button>
              <button class="btn btn-green" style="flex:1;" data-action="route" data-route="chef">Open Chef View</button>
            </div>
          </div>
        </div>
      `;
    }

    if (m.type === 'notifications') {
      return `
        <div class="modal-backdrop" data-action="close-modal-bg">
          <div class="modal-sheet">
            <div class="modal-header">
              <h3 class="modal-title">🔔 Notifications</h3>
              <button class="modal-close" data-action="close-modal">×</button>
            </div>
            <div class="modal-body">
              ${
                state.notifications.length === 0
                  ? `<div class="empty-state"><p>No notifications yet.</p></div>`
                  : state.notifications
                      .slice(0, 20)
                      .map(
                        (n) => `
                    <div class="card-panel" style="padding:12px 14px;margin-bottom:9px;">
                      <div style="display:flex;justify-content:space-between;gap:8px;margin-bottom:3px;">
                        <strong style="font-size:13.5px;">${esc(n.title)}</strong>
                        <span style="font-size:11px;color:var(--muted);">${timeAgo(n.time)}</span>
                      </div>
                      <div style="font-size:12.5px;color:var(--ink-secondary);line-height:1.4;">${esc(n.message)}</div>
                    </div>
                  `
                      )
                      .join('')
              }
            </div>
          </div>
        </div>
      `;
    }

    if (m.type === 'edit-food') {
      const f = m.foodId
        ? state.foods.find((x) => x.id === m.foodId)
        : {
            id: '',
            name: '',
            categoryId: state.categories[0]?.id || 'injera-bread',
            price: 150,
            image: '',
            emoji: '🍽️',
            description: '',
            popular: false,
            available: true,
            prepMinutes: 15,
          };
      if (!f) return '';
      return `
        <div class="modal-backdrop" data-action="close-modal-bg">
          <div class="modal-sheet wide">
            <div class="modal-header">
              <h3 class="modal-title">${f.id ? `Edit: ${esc(f.name)}` : 'Add New Food Item'}</h3>
              <button class="modal-close" data-action="close-modal">×</button>
            </div>
            <form id="admin-food-form" data-food-id="${esc(f.id)}">
              <div class="modal-body">
                <div class="field">
                  <label>Food Image (Upload from device, paste URL, or pick preset)</label>
                  <div class="image-upload-zone">
                    <div class="image-preview-box">
                      <img id="edit-food-preview" src="${esc(f.image)}" alt="Preview" style="${f.image ? '' : 'display:none;'}" />
                      <span id="edit-food-preview-emoji" style="${f.image ? 'display:none;' : ''}">${esc(f.emoji || '🍽️')}</span>
                    </div>
                    <div style="flex:1;min-width:0;display:flex;flex-direction:column;gap:7px;">
                      <input class="input" name="image" id="edit-food-url" value="${esc(f.image)}" placeholder="./images/... or https://..." />
                      <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
                        <label class="btn btn-soft btn-sm" style="cursor:pointer;">
                          📷 Upload Photo
                          <input type="file" accept="image/*" hidden data-upload="edit-food" />
                        </label>
                        <select class="select" style="width:auto;padding:6px 10px;font-size:12px;" data-change="pick-image-preset">
                          <option value="">Use built-in photo...</option>
                          ${window.ABLEX_IMAGE_PRESETS.map(
                            (p) => `<option value="${esc(p.url)}">${esc(p.label)}</option>`
                          ).join('')}
                        </select>
                      </div>
                    </div>
                  </div>
                </div>

                <div class="form-grid-2">
                  <div class="field">
                    <label>Food Name *</label>
                    <input class="input" name="name" value="${esc(f.name)}" required placeholder="e.g. Injera with Firfir" />
                  </div>
                  <div class="field">
                    <label>Price (${esc(state.store.currency)}) *</label>
                    <input class="input" type="number" min="0" step="1" name="price" value="${esc(f.price)}" required />
                  </div>
                </div>

                <div class="form-grid-2">
                  <div class="field">
                    <label>Category</label>
                    <select class="select" name="categoryId">
                      ${state.categories
                        .filter((c) => c.id !== 'bestsellers')
                        .map(
                          (c) =>
                            `<option value="${esc(c.id)}" ${f.categoryId === c.id ? 'selected' : ''}>${esc(c.name)}</option>`
                        )
                        .join('')}
                    </select>
                  </div>
                  <div class="field">
                    <label>Emoji Fallback & Default Prep (min)</label>
                    <div style="display:flex;gap:8px;">
                      <input class="input" name="emoji" value="${esc(f.emoji || '🍽️')}" style="width:70px;text-align:center;" />
                      <input class="input" type="number" min="1" name="prepMinutes" value="${esc(f.prepMinutes || 15)}" />
                    </div>
                  </div>
                </div>

                <div class="field">
                  <label>Description</label>
                  <textarea class="textarea" name="description" placeholder="Ingredients, portion details...">${esc(f.description || '')}</textarea>
                </div>

                <div style="display:flex;gap:20px;flex-wrap:wrap;">
                  <label class="switch-row">
                    <input type="checkbox" name="popular" ${f.popular ? 'checked' : ''} />
                    <span>Show in Popular Now / Bestsellers</span>
                  </label>
                  <label class="switch-row">
                    <input type="checkbox" name="available" ${f.available ? 'checked' : ''} />
                    <span>Available to Order</span>
                  </label>
                </div>
              </div>
              <div class="modal-footer" style="display:flex;gap:8px;justify-content:flex-end;">
                <button type="button" class="btn btn-soft" data-action="close-modal">Cancel</button>
                <button type="submit" class="btn btn-primary">💾 Save Food Item</button>
              </div>
            </form>
          </div>
        </div>
      `;
    }

    if (m.type === 'edit-cat') {
      const c = m.catId
        ? state.categories.find((x) => x.id === m.catId)
        : { id: '', name: '', icon: '🍽️', image: '' };
      if (!c) return '';
      return `
        <div class="modal-backdrop" data-action="close-modal-bg">
          <div class="modal-sheet">
            <div class="modal-header">
              <h3 class="modal-title">${c.id ? 'Edit Category' : 'Add Category'}</h3>
              <button class="modal-close" data-action="close-modal">×</button>
            </div>
            <form id="admin-cat-form" data-cat-id="${esc(c.id)}">
              <div class="modal-body">
                <div class="form-grid-2">
                  <div class="field">
                    <label>Category Name *</label>
                    <input class="input" name="name" value="${esc(c.name)}" required placeholder="e.g. Injera & Bread" />
                  </div>
                  <div class="field">
                    <label>Emoji Icon</label>
                    <input class="input" name="icon" value="${esc(c.icon || '🍽️')}" />
                  </div>
                </div>
                <div class="field">
                  <label>Category Image URL (optional)</label>
                  <div class="image-upload-zone">
                    <div class="image-preview-box" style="width:58px;height:58px;">
                      <img id="edit-cat-preview" src="${esc(c.image || '')}" style="${c.image ? '' : 'display:none;'}" />
                      <span id="edit-cat-preview-emoji" style="${c.image ? 'display:none;' : ''}">${esc(c.icon || '🍽️')}</span>
                    </div>
                    <div style="flex:1;display:flex;flex-direction:column;gap:6px;">
                      <input class="input" name="image" id="edit-cat-url" value="${esc(c.image || '')}" placeholder="Leave blank to show emoji icon" />
                      <label class="btn btn-soft btn-sm" style="align-self:flex-start;cursor:pointer;">
                        📷 Upload Icon Image
                        <input type="file" accept="image/*" hidden data-upload="edit-cat" />
                      </label>
                    </div>
                  </div>
                </div>
              </div>
              <div class="modal-footer" style="display:flex;gap:8px;justify-content:flex-end;">
                <button type="button" class="btn btn-soft" data-action="close-modal">Cancel</button>
                <button type="submit" class="btn btn-primary">Save Category</button>
              </div>
            </form>
          </div>
        </div>
      `;
    }

    return '';
  }

  /* ------------------------------------------------------------------------
     MAIN RENDER & POST-RENDER MAP INIT
     ------------------------------------------------------------------------ */
  function render() {
    const app = document.getElementById('app');
    const modalRoot = document.getElementById('modal-root');

    let pageHtml = '';
    if (ui.route === 'chef') pageHtml = renderChefPage();
    else if (ui.route === 'admin') pageHtml = renderAdminPage();
    else pageHtml = renderCustomerPage();

    app.innerHTML = renderRoleBar() + pageHtml;
    modalRoot.innerHTML = renderModal();

    // Update page title
    document.title = `${state.store.name} — ${
      ui.route === 'chef'
        ? 'Chef Kitchen'
        : ui.route === 'admin'
        ? 'Admin Dashboard'
        : state.store.location
    }`;

    // Initialize Leaflet live map if currently shown
    if (ui.modal?.type === 'cart' && ui.fulfillment === 'delivery') {
      initLeafletIfNeeded('shire-leaflet-checkout', ui.deliveryLocation, true);
    } else if (ui.modal?.type === 'location') {
      initLeafletIfNeeded(
        'shire-leaflet-location-modal',
        ui.deliveryLocation,
        true
      );
    } else if (ui.modal?.type === 'chef-map') {
      const o = state.orders.find((x) => x.id === ui.modal.orderId);
      if (o?.deliveryLocation) {
        initLeafletIfNeeded(
          'shire-leaflet-chef-preview',
          o.deliveryLocation,
          false
        );
      }
    } else {
      destroyLeafletMap();
    }
  }

  // Smooth live countdown updater every second (no full re-render!)
  setInterval(() => {
    document.querySelectorAll('[data-countdown-id]').forEach((el) => {
      const id = el.getAttribute('data-countdown-id');
      const o = state.orders.find((x) => x.id === id);
      if (!o || !o.estimatedMinutes) return;
      if (o.status === 'completed') el.textContent = 'Done!';
      else if (o.status === 'ready') el.textContent = 'Ready!';
      else if (o.status === 'delivering') el.textContent = 'On the way';
      else {
        const txt = formatCountdown(getRemainingSeconds(o));
        if (el.closest('.eta-estimator')) {
          el.textContent = `${o.estimatedMinutes} min (${txt})`;
        } else {
          el.textContent = txt;
        }
      }
    });
  }, 1000);

  /* ------------------------------------------------------------------------
     EVENT DELEGATION
     ------------------------------------------------------------------------ */
  document.addEventListener('click', (e) => {
    // Handle clicking directly on the offline interactive Shire SVG map
    const mapWrap = e.target.closest('[data-shire-map="editable"]');
    if (mapWrap) {
      const rect = mapWrap.getBoundingClientRect();
      const x = Math.min(96, Math.max(4, ((e.clientX - rect.left) / rect.width) * 100));
      const y = Math.min(96, Math.max(4, ((e.clientY - rect.top) / rect.height) * 100));
      const geo = svgToGeo(x, y);
      // Snap name if close to a known Shire landmark
      let closest = null;
      let bestDist = 10;
      window.ABLEX_SHIRE_LANDMARKS.forEach((lm) => {
        const d = Math.hypot(lm.x - x, lm.y - y);
        if (d < bestDist) {
          bestDist = d;
          closest = lm;
        }
      });
      ui.deliveryLocation = {
        landmark: closest ? closest.name : 'Pinned Spot (Shire)',
        area: closest ? closest.area : `${geo.lat.toFixed(4)}, ${geo.lng.toFixed(4)}`,
        note: ui.deliveryLocation.note || '',
        lat: geo.lat,
        lng: geo.lng,
        x: Number(x.toFixed(1)),
        y: Number(y.toFixed(1)),
      };
      render();
      return;
    }

    const actionEl = e.target.closest('[data-action]');
    if (!actionEl) return;
    const action = actionEl.getAttribute('data-action');

    // Prevent backdrop close when clicking inside modal sheet
    if (action === 'close-modal-bg') {
      if (e.target === actionEl) {
        ui.modal = null;
        render();
      }
      return;
    }

    if (action === 'quick-add') {
      e.stopPropagation();
      addToCart(actionEl.getAttribute('data-id'), 1);
      return;
    }

    switch (action) {
      case 'route':
        setRoute(actionEl.getAttribute('data-route'));
        break;
      case 'goto-tab':
        ui.customerTab = actionEl.getAttribute('data-tab');
        render();
        window.scrollTo({ top: 0, behavior: 'smooth' });
        break;
      case 'hero-order-now':
        ui.customerTab = 'menu';
        ui.selectedCategoryId = 'all';
        render();
        window.scrollTo({ top: 0, behavior: 'smooth' });
        break;
      case 'select-category':
        ui.selectedCategoryId = actionEl.getAttribute('data-id');
        render();
        break;
      case 'show-all-menu':
        ui.selectedCategoryId = 'all';
        ui.searchQuery = '';
        render();
        break;
      case 'clear-search':
        ui.searchQuery = '';
        render();
        break;
      case 'open-food':
        ui.modal = {
          type: 'food',
          foodId: actionEl.getAttribute('data-id'),
          qty: 1,
          note: '',
        };
        render();
        break;
      case 'food-modal-qty':
        if (ui.modal?.type === 'food') {
          const noteInput = document.getElementById('food-modal-note');
          if (noteInput) ui.modal.note = noteInput.value;
          ui.modal.qty = Math.max(
            1,
            (ui.modal.qty || 1) + Number(actionEl.getAttribute('data-delta'))
          );
          render();
        }
        break;
      case 'food-modal-add':
        if (ui.modal?.type === 'food') {
          const note = document.getElementById('food-modal-note')?.value || '';
          addToCart(
            actionEl.getAttribute('data-id'),
            ui.modal.qty || 1,
            note
          );
          ui.modal = null;
          render();
        }
        break;
      case 'open-cart':
        ui.modal = { type: 'cart' };
        render();
        break;
      case 'cart-qty':
        updateCartQty(
          Number(actionEl.getAttribute('data-idx')),
          Number(actionEl.getAttribute('data-delta'))
        );
        break;
      case 'set-fulfillment':
        ui.fulfillment = actionEl.getAttribute('data-mode');
        render();
        break;
      case 'map-mode':
        ui.mapMode = actionEl.getAttribute('data-mode');
        render();
        break;
      case 'pick-landmark': {
        const lm = window.ABLEX_SHIRE_LANDMARKS.find(
          (x) => x.id === actionEl.getAttribute('data-id')
        );
        if (lm) {
          ui.deliveryLocation = {
            landmark: lm.name,
            area: lm.area,
            note: ui.deliveryLocation.note || lm.note,
            lat: lm.lat,
            lng: lm.lng,
            x: lm.x,
            y: lm.y,
          };
          render();
        }
        break;
      }
      case 'open-location':
        ui.modal = { type: 'location' };
        render();
        break;
      case 'select-payment':
        ui.paymentMethodId = actionEl.getAttribute('data-id');
        render();
        break;
      case 'copy-text': {
        const txt = actionEl.getAttribute('data-text') || '';
        if (navigator.clipboard) {
          navigator.clipboard.writeText(txt).then(
            () => toast(`Copied: ${txt}`),
            () => toast('Could not copy automatically', 'error')
          );
        } else {
          toast(`Account: ${txt}`);
        }
        break;
      }
      case 'place-order':
        placeOrder();
        break;
      case 'open-tracker':
        ui.modal = { type: 'tracker', orderId: actionEl.getAttribute('data-id') };
        render();
        break;
      case 'open-notifications':
        state.notifications.forEach((n) => (n.read = true));
        saveState('notifs_read');
        ui.modal = { type: 'notifications' };
        render();
        break;
      case 'close-modal':
        ui.modal = null;
        render();
        break;

      // Chef actions
      case 'toggle-chef-sound':
        ui.chefSound = !ui.chefSound;
        if (ui.chefSound) playChime('new');
        render();
        break;
      case 'chef-filter':
        ui.chefFilter = actionEl.getAttribute('data-filter');
        render();
        break;
      case 'chef-set-eta':
        chefSetEta(
          actionEl.getAttribute('data-id'),
          Number(actionEl.getAttribute('data-minutes'))
        );
        break;
      case 'chef-send-custom-eta': {
        const id = actionEl.getAttribute('data-id');
        const val = ui.chefCustomEta[id] ?? 20;
        chefSetEta(id, val);
        break;
      }
      case 'chef-status':
        updateOrderStatus(
          actionEl.getAttribute('data-id'),
          actionEl.getAttribute('data-status')
        );
        break;
      case 'chef-view-map':
        ui.modal = { type: 'chef-map', orderId: actionEl.getAttribute('data-id') };
        render();
        break;

      // Admin actions
      case 'admin-tab':
        ui.adminTab = actionEl.getAttribute('data-tab');
        render();
        break;
      case 'admin-add-food':
        ui.modal = { type: 'edit-food', foodId: '' };
        render();
        break;
      case 'admin-edit-food':
        ui.modal = {
          type: 'edit-food',
          foodId: actionEl.getAttribute('data-id'),
        };
        render();
        break;
      case 'admin-toggle-food': {
        const f = state.foods.find((x) => x.id === actionEl.getAttribute('data-id'));
        if (f) {
          f.available = !f.available;
          saveState('menu_updated');
          toast(`${f.name} is now ${f.available ? 'Available' : 'Sold Out'}`);
          render();
        }
        break;
      }
      case 'admin-delete-food': {
        const id = actionEl.getAttribute('data-id');
        const f = state.foods.find((x) => x.id === id);
        if (f && confirm(`Delete "${f.name}" from menu?`)) {
          state.foods = state.foods.filter((x) => x.id !== id);
          saveState('menu_updated');
          toast('Food item deleted');
          render();
        }
        break;
      }
      case 'admin-add-cat':
        ui.modal = { type: 'edit-cat', catId: '' };
        render();
        break;
      case 'admin-edit-cat':
        ui.modal = { type: 'edit-cat', catId: actionEl.getAttribute('data-id') };
        render();
        break;
      case 'admin-move-cat': {
        const id = actionEl.getAttribute('data-id');
        const dir = Number(actionEl.getAttribute('data-dir'));
        const idx = state.categories.findIndex((c) => c.id === id);
        const swap = idx + dir;
        if (idx >= 0 && swap >= 0 && swap < state.categories.length) {
          const tmp = state.categories[idx];
          state.categories[idx] = state.categories[swap];
          state.categories[swap] = tmp;
          saveState('menu_updated');
          render();
        }
        break;
      }
      case 'admin-delete-cat': {
        const id = actionEl.getAttribute('data-id');
        const c = state.categories.find((x) => x.id === id);
        if (c && confirm(`Delete category "${c.name}"?`)) {
          state.categories = state.categories.filter((x) => x.id !== id);
          saveState('menu_updated');
          toast('Category removed');
          render();
        }
        break;
      }
      case 'admin-delete-order': {
        const id = actionEl.getAttribute('data-id');
        if (confirm(`Delete order ${id}?`)) {
          state.orders = state.orders.filter((x) => x.id !== id);
          saveState('status_updated');
          toast(`Order ${id} deleted`);
          render();
        }
        break;
      }
      case 'admin-export': {
        const blob = new Blob([JSON.stringify(state, null, 2)], {
          type: 'application/json',
        });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `ablex-cafe-backup-${new Date().toISOString().slice(0, 10)}.json`;
        a.click();
        toast('Backup JSON downloaded');
        break;
      }
      case 'admin-reset-demo':
        if (
          confirm('Reset Ablex Cafe menu, settings & orders back to default demo data?')
        ) {
          state = clone(window.ABLEX_DEFAULT_STATE);
          ui.cart = [];
          saveState('reset');
          toast('Demo data restored');
          render();
        }
        break;
    }
  });

  document.addEventListener('input', (e) => {
    const key = e.target.getAttribute('data-input');
    if (!key) return;
    if (key === 'customer-search') {
      ui.searchQuery = e.target.value;
      const pos = e.target.selectionStart;
      render();
      const input = document.querySelector('[data-input="customer-search"]');
      if (input) {
        input.focus();
        input.setSelectionRange(pos, pos);
      }
    } else if (key === 'admin-food-search') {
      ui.adminFoodSearch = e.target.value;
      const pos = e.target.selectionStart;
      render();
      const input = document.querySelector('[data-input="admin-food-search"]');
      if (input) {
        input.focus();
        input.setSelectionRange(pos, pos);
      }
    } else if (key === 'customer-name') {
      ui.customerName = e.target.value;
    } else if (key === 'customer-phone') {
      ui.customerPhone = e.target.value;
    } else if (key === 'payment-ref') {
      ui.paymentRef = e.target.value;
    } else if (key === 'checkout-notes') {
      ui.checkoutNotes = e.target.value;
    } else if (key === 'delivery-note') {
      ui.deliveryLocation.note = e.target.value;
    } else if (key === 'chef-custom-eta') {
      const id = e.target.getAttribute('data-id');
      ui.chefCustomEta[id] = e.target.value;
    }
  });

  document.addEventListener('change', async (e) => {
    const ch = e.target.getAttribute('data-change');
    if (ch === 'admin-food-cat') {
      ui.adminFoodCategory = e.target.value;
      render();
      return;
    }
    if (ch === 'admin-order-status') {
      updateOrderStatus(e.target.getAttribute('data-id'), e.target.value);
      return;
    }
    if (ch === 'pick-image-preset' && e.target.value) {
      const urlInput = document.getElementById('edit-food-url');
      const prev = document.getElementById('edit-food-preview');
      const emo = document.getElementById('edit-food-preview-emoji');
      if (urlInput) urlInput.value = e.target.value;
      if (prev) {
        prev.src = e.target.value;
        prev.style.display = 'block';
      }
      if (emo) emo.style.display = 'none';
      return;
    }

    const uploadKind = e.target.getAttribute('data-upload');
    if (uploadKind && e.target.files?.[0]) {
      try {
        const dataUrl = await compressImageFile(e.target.files[0]);
        if (uploadKind === 'edit-food') {
          document.getElementById('edit-food-url').value = dataUrl;
          const prev = document.getElementById('edit-food-preview');
          const emo = document.getElementById('edit-food-preview-emoji');
          prev.src = dataUrl;
          prev.style.display = 'block';
          emo.style.display = 'none';
        } else if (uploadKind === 'edit-cat') {
          document.getElementById('edit-cat-url').value = dataUrl;
          const prev = document.getElementById('edit-cat-preview');
          const emo = document.getElementById('edit-cat-preview-emoji');
          prev.src = dataUrl;
          prev.style.display = 'block';
          emo.style.display = 'none';
        } else if (uploadKind === 'store-hero') {
          document.getElementById('store-hero-url').value = dataUrl;
          document.getElementById('store-hero-preview').src = dataUrl;
        }
        toast('Image loaded! Click Save to publish.');
      } catch (err) {
        toast('Could not process that image file.', 'error');
      }
    }
  });

  document.addEventListener('submit', (e) => {
    const form = e.target;

    if (form.id === 'admin-store-form') {
      e.preventDefault();
      const fd = new FormData(form);
      state.store = {
        ...state.store,
        name: String(fd.get('name') || 'Ablex Cafe').trim(),
        tagline: String(fd.get('tagline') || '').trim(),
        deliverLabel: String(fd.get('deliverLabel') || 'Deliver to').trim(),
        location: String(fd.get('location') || 'Shire, Tigray').trim(),
        deliveryFee: Math.max(0, Number(fd.get('deliveryFee') ?? 50)),
        currency: String(fd.get('currency') || 'Br').trim(),
        phone: String(fd.get('phone') || '').trim(),
        address: String(fd.get('address') || '').trim(),
        heroEyebrow: String(fd.get('heroEyebrow') || '').trim(),
        heroButtonText: String(fd.get('heroButtonText') || 'Order Now').trim(),
        heroTitle: String(fd.get('heroTitle') || '').trim(),
        heroSubtitle: String(fd.get('heroSubtitle') || '').trim(),
        heroImage: String(fd.get('heroImage') || './images/hero-salad.jpg').trim(),
        popularTitle: String(fd.get('popularTitle') || 'Popular Now').trim(),
        viewAllText: String(fd.get('viewAllText') || 'View All').trim(),
        searchPlaceholder: String(fd.get('searchPlaceholder') || 'Search for food...').trim(),
        announcementEnabled: fd.get('announcementEnabled') === 'on',
        announcementText: String(fd.get('announcementText') || '').trim(),
      };
      saveState('store_updated');
      toast('Customer page updated live!');
      render();
      return;
    }

    if (form.id === 'admin-food-form') {
      e.preventDefault();
      const fd = new FormData(form);
      const id = form.getAttribute('data-food-id');
      const payload = {
        name: String(fd.get('name') || '').trim(),
        price: Math.max(0, Number(fd.get('price') || 0)),
        categoryId: String(fd.get('categoryId') || 'injera-bread'),
        image: String(fd.get('image') || '').trim(),
        emoji: String(fd.get('emoji') || '🍽️').trim(),
        prepMinutes: Math.max(1, Number(fd.get('prepMinutes') || 15)),
        description: String(fd.get('description') || '').trim(),
        popular: fd.get('popular') === 'on',
        available: fd.get('available') === 'on',
      };
      if (id) {
        const existing = state.foods.find((x) => x.id === id);
        if (existing) Object.assign(existing, payload);
        toast(`Updated "${payload.name}"`);
      } else {
        state.foods.unshift({
          id: 'food-' + Date.now(),
          ...payload,
        });
        toast(`Added "${payload.name}" to menu!`);
      }
      saveState('menu_updated');
      ui.modal = null;
      render();
      return;
    }

    if (form.id === 'admin-cat-form') {
      e.preventDefault();
      const fd = new FormData(form);
      const id = form.getAttribute('data-cat-id');
      const payload = {
        name: String(fd.get('name') || '').trim(),
        icon: String(fd.get('icon') || '🍽️').trim(),
        image: String(fd.get('image') || '').trim(),
      };
      if (id) {
        const existing = state.categories.find((x) => x.id === id);
        if (existing) Object.assign(existing, payload);
        toast(`Updated category "${payload.name}"`);
      } else {
        state.categories.push({
          id:
            payload.name
              .toLowerCase()
              .replace(/[^a-z0-9]+/g, '-')
              .replace(/^-|-$/g, '') || 'cat-' + Date.now(),
          ...payload,
        });
        toast(`Added category "${payload.name}"`);
      }
      saveState('menu_updated');
      ui.modal = null;
      render();
      return;
    }

    const payId = form.getAttribute('data-payment-form');
    if (payId) {
      e.preventDefault();
      const p = state.paymentMethods.find((x) => x.id === payId);
      if (!p) return;
      const fd = new FormData(form);
      p.enabled = fd.get('enabled') === 'on';
      p.name = String(fd.get('name') || p.name).trim();
      p.accountName = String(fd.get('accountName') || p.accountName).trim();
      p.accountNumber = String(fd.get('accountNumber') || p.accountNumber).trim();
      p.instructions = String(fd.get('instructions') || '').trim();
      saveState('payments_updated');
      toast(`${p.name} payment details saved!`);
      render();
    }
  });

  // Initial render
  render();
})();
