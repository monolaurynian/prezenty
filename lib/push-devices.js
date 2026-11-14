// "Twoje urządzenia" in Ustawienia: the push subscriptions of one person, in a
// form that is safe and readable to show. An endpoint is a per-device secret
// token, so it never leaves the server: only a friendly name for the push
// service it belongs to, and when it was registered.
const { pushServiceHost } = require('./push');

// Which browser / system a push service host usually means. The service is
// chosen by the browser, so this is a hint ("Chrome / Android"), not a model name.
function deviceLabel(host) {
    const h = String(host || '').toLowerCase();
    if (h === 'fcm.googleapis.com' || h.endsWith('.googleapis.com')) return 'Chrome / Android';
    if (h === 'web.push.apple.com' || h.endsWith('.push.apple.com')) return 'Safari / iPhone lub Mac';
    if (h.endsWith('mozilla.com') || h.endsWith('mozaws.net')) return 'Firefox';
    if (h.endsWith('notify.windows.com')) return 'Edge / Windows';
    return 'Inne urządzenie';
}

// rows: [{ id, endpoint, created_at }]; currentEndpoint: the one this session
// subscribed with (or null). Newest first.
function describeDevices(rows, currentEndpoint) {
    return (rows || [])
        .map(row => ({
            id: Number(row.id),
            label: deviceLabel(pushServiceHost(row.endpoint)),
            registeredAt: row.created_at ? new Date(row.created_at).toISOString() : null,
            current: !!currentEndpoint && row.endpoint === currentEndpoint
        }))
        .sort((a, b) => String(b.registeredAt).localeCompare(String(a.registeredAt)));
}

module.exports = { deviceLabel, describeDevices };
