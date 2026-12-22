const CACHE_NAME = 'prezenty-v191';
const urlsToCache = [
  '/manifest.json',
  '/vendor/bootstrap/css/bootstrap.min.css',
  '/vendor/bootstrap/js/bootstrap.bundle.min.js',
  '/vendor/fontawesome/css/all.min.css',
  '/vendor/fontawesome/webfonts/fa-brands-400.ttf',
  '/vendor/fontawesome/webfonts/fa-brands-400.woff2',
  '/vendor/fontawesome/webfonts/fa-regular-400.ttf',
  '/vendor/fontawesome/webfonts/fa-regular-400.woff2',
  '/vendor/fontawesome/webfonts/fa-solid-900.ttf',
  '/vendor/fontawesome/webfonts/fa-solid-900.woff2',
  '/vendor/fontawesome/webfonts/fa-v4compatibility.ttf',
  '/vendor/fontawesome/webfonts/fa-v4compatibility.woff2',
  '/vendor/remixicon/fonts/remixicon.css',
  '/vendor/remixicon/fonts/remixicon.eot',
  '/vendor/remixicon/fonts/remixicon.woff',
  '/vendor/remixicon/fonts/remixicon.woff2',
  '/vendor/remixicon/fonts/remixicon.ttf',
  '/pluralize-pl.js',
  '/notification-text.js',
  '/escape-html.js',
  '/chat-reactions.css?v=11',
  '/gif-message.js?v=5',
  '/gif-klipy.js?v=7',
  '/chat-reactions.js?v=10',
  '/chat-photos.js?v=1',
  '/chat-groups-page.js?v=2',
  '/emoji-data.js?v=1',
  '/emoji-picker.js?v=4',
  '/gif-picker.js?v=13',
  '/gif-lightbox.js?v=3',
  '/gif-picker.css?v=12',
  '/seba_logo.png',
  '/styles.deduped.min.css',
  '/aws-design.css',
  '/recipients-page.css?v=3',
  '/recipients-page.js?v=2',
  '/recipients-page-notifbell.js?v=2',
  '/recipients-page-scroll.js?v=1',
  '/recipients-core.js?v=1',
  '/recipients-startup.js?v=2',
  '/recipients-list.js?v=5',
  '/recipients-identify.js?v=1',
  '/recipients-present-actions.js?v=2',
  '/recipients-helpers.js?v=1',
  '/recipients-modals.js?v=1',
  '/recipients-optimistic.js?v=2',
  '/recipients-edit.js?v=3',
  '/recipients-sync.js?v=3',
  '/recipients-toast-undo.js?v=1',
  '/home-page.css?v=11',
  '/home-page-auth.js?v=2',
  '/home-page.js?v=8',
  '/leaderboard-page.css?v=2',
  '/leaderboard-page.js?v=1',
  '/formularz-page.css?v=2',
  '/formularz-page-edit.css?v=1',
  '/activity-page.css?v=2',
  '/activity-page.js?v=2',
  '/ustawienia-page.css?v=4',
  '/ustawienia-page.js?v=6',
  '/csat-popup.js?v=2',
  '/csat-popup.css?v=2',
  '/delete-present-modal.js?v=1',
  '/delete-present-modal.css?v=1',
  '/wiadomosci-page.css?v=9',
  '/chat-polls.js?v=2',
  '/wiadomosci-page.js?v=20',
  '/osoby-page.css?v=1',
  '/osoby-page.js?v=4',
  '/archiwum-page.css?v=1',
  '/archiwum-page.js?v=2',
    '/nowosci-page.css?v=1',
    '/nowosci-page.js?v=2',
  '/deploy-page.css?v=1',
  '/deploy-page.js?v=2',
  '/intro-page.css?v=1',
  '/intro-page.js?v=1',
  '/rezerwacje-page.css?v=1',
  '/rezerwacje-page.js?v=1',
  '/index-page-pwa.js?v=1',
  '/index-page.js?v=1'
];

self.addEventListener('install', function(event) {
  // Skip waiting to activate immediately
  self.skipWaiting();
  
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(function(cache) {
        // Cache files individually to handle failures gracefully
        return Promise.allSettled(
          urlsToCache.map(url => 
            // cache: 'reload' skips the browser's HTTP cache, so a new
            // cache generation can never be filled with stale copies
            cache.add(new Request(url, { cache: 'reload' })).catch(err => {
              console.warn('[SW] Failed to cache:', url);
              return null;
            })
          )
        );
      })
      .catch(err => {
        console.warn('[SW] Cache open failed:', err);
      })
  );
});

self.addEventListener('fetch', function(event) {
  // Skip caching for non-GET requests and API endpoints
  if (event.request.method !== 'GET' || event.request.url.includes('/api/')) {
    return;
  }

  // For HTML files, always fetch from network first (network-first strategy)
  if (event.request.url.endsWith('.html') || event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request)
        .then(function(response) {
          // Only cache successful responses
          if (response && response.status === 200) {
            const responseToCache = response.clone();
            caches.open(CACHE_NAME)
              .then(function(cache) {
                cache.put(event.request, responseToCache).catch(err => {
                  // Silently fail - cache errors are non-critical
                });
              })
              .catch(err => {
                // Silently fail - cache errors are non-critical
              });
          }
          return response;
        })
        .catch(function() {
          // Fallback to cache if network fails
          return caches.match(event.request).then(function(response) {
            return response || new Response('Network error', { status: 503 });
          });
        })
    );
    return;
  }

  // For other resources, use cache-first strategy
  event.respondWith(
    caches.match(event.request)
      .then(function(response) {
        // Return cached version if available
        if (response) {
          return response;
        }

        // Fetch from network
        return fetch(event.request).then(function(response) {
          // Don't cache redirected responses or error responses
          if (!response || response.status !== 200 || response.type !== 'basic') {
            return response;
          }

          // Clone the response for caching
          const responseToCache = response.clone();

          caches.open(CACHE_NAME)
            .then(function(cache) {
              cache.put(event.request, responseToCache).catch(err => {
                // Silently fail - cache errors are non-critical
              });
            })
            .catch(err => {
              // Silently fail - cache errors are non-critical
            });

          return response;
        }).catch(function() {
          return new Response('Network error', { status: 503 });
        });
      })
  );
});

self.addEventListener('activate', function(event) {
  // Take control of all clients immediately
  event.waitUntil(
    Promise.all([
      // Delete old caches
      caches.keys().then(function(cacheNames) {
        return Promise.all(
          cacheNames.map(function(cacheName) {
            if (cacheName !== CACHE_NAME) {
              console.log('[SW] Deleting old cache:', cacheName);
              return caches.delete(cacheName);
            }
          })
        );
      }),
      // Take control immediately
      self.clients.claim()
    ])
  );
});

// Push notification event listener
self.addEventListener('push', function(event) {
  console.log('🔔 [SW] Push notification received at:', new Date().toISOString());
  console.log('🔔 [SW] Push event data available:', !!event.data);
  
  let notificationData = {
    title: 'Życzenia Prezentowe',
    body: 'Nowy prezent został dodany!',
    icon: '/seba_logo.png',
    badge: '/seba_logo.png',
    tag: 'new-present',
    requireInteraction: false,
    vibrate: [200, 100, 200], // Vibration pattern for mobile
    renotify: true, // Allow re-notification with same tag
    silent: false,
    data: {
      url: '/recipients',
      timestamp: Date.now()
    }
  };
  
  // Add actions only if supported (not on iOS)
  if (self.registration.getNotifications) {
    notificationData.actions = [
      {
        action: 'view',
        title: 'Zobacz'
      },
      {
        action: 'dismiss',
        title: 'Zamknij'
      }
    ];
  }

  if (event.data) {
    try {
      const data = event.data.json();
      console.log('📦 [SW] Parsed push data:', data);
      notificationData = {
        ...notificationData,
        title: data.title || notificationData.title,
        body: data.body || notificationData.body,
        tag: data.tag || notificationData.tag,
        // The server nests the useful fields (presentId, recipientName,
        // url) under payload.data - flatten them onto notification.data
        // so the click handler can build the deep link
        data: { ...notificationData.data, ...data, ...(data.data || {}) }
      };
      console.log('✅ [SW] Notification data prepared:', { title: notificationData.title, body: notificationData.body });
    } catch (e) {
      console.error('❌ [SW] Error parsing push data:', e);
      // If parsing fails, try text
      if (event.data.text) {
        notificationData.body = event.data.text();
      }
    }
  }

  event.waitUntil((async () => {
    const clientList = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });

    // Tell open pages about the push right away so the chat view,
    // thread list and badges refresh without waiting for the next poll
    for (const client of clientList) {
      try { client.postMessage({ type: 'push', data: notificationData.data }); } catch (e) { /* ignore */ }
    }

    // Message push while the user is looking at that very conversation:
    // skip the OS notification - the page shows the message instantly
    const threadId = notificationData.data && notificationData.data.threadId;
    if (threadId) {
      const viewingThread = clientList.some(c =>
        c.visibilityState === 'visible' &&
        c.url.indexOf('/wiadomosci') !== -1 &&
        c.url.indexOf('rozmowa=' + threadId) !== -1
      );
      if (viewingThread) {
        console.log('🔕 [SW] Suppressing notification - conversation', threadId, 'is open and visible');
        return;
      }
    }

    // Same for the group chat: skip the OS notification while its
    // conversation is open and visible
    if (notificationData.data && notificationData.data.isGroup) {
      const viewingGroup = clientList.some(c =>
        c.visibilityState === 'visible' &&
        c.url.indexOf('/wiadomosci') !== -1 &&
        c.url.indexOf('rozmowa=group') !== -1
      );
      if (viewingGroup) {
        console.log('🔕 [SW] Suppressing notification - group chat is open and visible');
        return;
      }
    }

    console.log('📢 [SW] Displaying notification:', notificationData.title);
    try {
      await self.registration.showNotification(notificationData.title, notificationData);
      // Set the app icon badge to the unread count
      const unreadCount = notificationData.data && notificationData.data.unreadCount;
      if (unreadCount && 'setAppBadge' in navigator) {
        await navigator.setAppBadge(unreadCount).catch(() => {});
      }
      console.log('✅ [SW] Notification displayed successfully');
    } catch (error) {
      console.error('❌ [SW] Error displaying notification:', error);
    }
  })());
});

// Notification click event listener
self.addEventListener('notificationclick', function(event) {
  console.log('Notification clicked:', event);
  
  event.notification.close();

  // Clear the app badge when the user taps the notification
  if ('clearAppBadge' in navigator) {
    navigator.clearAppBadge().catch(() => {});
  }
  
  // Handle dismiss action
  if (event.action === 'dismiss') {
    return;
  }
  
  // Handle view action or default click
  if (event.action === 'view' || !event.action) {
    const d = event.notification.data || {};

    // Present-related push: open the recipients page prefiltered to the
    // present's recipient with the present scrolled to and highlighted
    // (?osoba= + ?prezent= are handled by filters.js)
    let urlToOpen = d.url || '/recipients.html';
    if (d.presentId) {
      const params = new URLSearchParams();
      if (d.recipientName) params.set('osoba', d.recipientName);
      params.set('prezent', d.presentId);
      urlToOpen = '/recipients.html?' + params.toString();
    }

    event.waitUntil(
      clients.matchAll({ 
        type: 'window',
        includeUncontrolled: true 
      }).then(function(clientList) {
        // If the app is already open, navigate that window to the deep
        // link and focus it (focus alone would miss the present context)
        for (let client of clientList) {
          if ('focus' in client) {
            if ('navigate' in client) {
              return client.navigate(urlToOpen).then(c => (c || client).focus());
            }
            return client.focus();
          }
        }
        
        // If app is not open, open it
        if (clients.openWindow) {
          return clients.openWindow(urlToOpen);
        }
      })
    );
  }
});

// Handle notification close event
self.addEventListener('notificationclose', function(event) {
  console.log('Notification closed:', event);
});