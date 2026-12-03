importScripts("https://www.gstatic.com/firebasejs/12.18.0/firebase-app-compat.js");
importScripts("https://www.gstatic.com/firebasejs/12.18.0/firebase-messaging-compat.js");

firebase.initializeApp({
  apiKey: "AIzaSyAxUeFMQCGhIdPcNawO0ydsPnLx4f3QyNI",
  authDomain: "swans-accident-management.firebaseapp.com",
  projectId: "swans-accident-management",
  storageBucket: "swans-accident-management.firebasestorage.app",
  messagingSenderId: "899688932854",
  appId: "1:899688932854:web:0c5fbc4c2c3adc23115d7"
});

const messaging = firebase.messaging();
messaging.onBackgroundMessage((payload) => {
  const title = payload.notification?.title || "Swans Accident Management";
  const options = {
    body: payload.notification?.body || "You have a new update.",
    icon: "/Swans%20AMS.png",
    badge: "/Swans%20AMS.png",
    data: { url: payload.data?.url || payload.fcmOptions?.link || "/" },
    tag: (payload.data?.eventType || "update") + "-" + (payload.data?.caseId || Date.now())
  };
  self.registration.showNotification(title, options);
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || "/", self.location.origin).href;
  event.waitUntil((async () => {
    const clientsList = await clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of clientsList) {
      if (client.url.startsWith(self.location.origin) && "focus" in client) {
        await client.navigate(target);
        return client.focus();
      }
    }
    return clients.openWindow(target);
  })());
});
