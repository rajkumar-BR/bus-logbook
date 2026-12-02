// Where the phone is. In the Android app this keeps working with the screen off (a foreground service shows "trip in progress");
// in a browser it works only while the page stays open.
//
// startTracking({ onFix, onProblem }) -> { stop(), mode }
//   onFix({ latitude, longitude, accuracy_m, speed_kmh, at })  at is an ISO time
//   onProblem(text)  a plain-language message for the driver

export const inApp = () => Boolean(window.Capacitor?.isNativePlatform?.());

const asFix = (c) => ({
  latitude: c.latitude,
  longitude: c.longitude,
  accuracy_m: Number.isFinite(c.accuracy) ? Math.round(c.accuracy) : '',
  speed_kmh: Number.isFinite(c.speed) && c.speed >= 0 ? Math.round(c.speed * 3.6 * 10) / 10 : '',
  at: new Date(Number.isFinite(c.time) ? c.time : Date.now()).toISOString(),
});

export async function startTracking({ onFix, onProblem }) {
  if (inApp()) {
    const BG = window.Capacitor.registerPlugin('BackgroundGeolocation');
    let watcher;
    try {
      watcher = await BG.addWatcher({
        backgroundTitle: 'Bus Logbook: trip in progress',
        backgroundMessage: 'Recording the stops this bus reaches.',
        requestPermissions: true,
        stale: false,
        distanceFilter: 0,
      }, (location, error) => {
        if (error) {
          if (error.code === 'NOT_AUTHORIZED') {
            onProblem('Location is not allowed. Open the phone Settings, choose Apps, Bus Logbook, Permissions, Location and allow it.');
            if (window.confirm('This app needs the location to record the trip. Open the settings now?')) BG.openSettings();
          } else onProblem(`Location problem: ${error.message || error.code}`);
          return;
        }
        if (location) onFix(asFix(location));
      });
    } catch (err) {
      onProblem(`Location could not be started: ${err.message || err}`);
      return { stop() {}, mode: 'app' };
    }
    return { mode: 'app', stop: () => BG.removeWatcher({ id: watcher }).catch(() => {}) };
  }

  if (!navigator.geolocation) {
    onProblem('This browser cannot give a location.');
    return { stop() {}, mode: 'browser' };
  }
  const id = navigator.geolocation.watchPosition(
    (p) => onFix(asFix({ ...p.coords, time: p.timestamp })),
    (err) => onProblem(err.code === 1 ? 'Location is blocked. Allow location for this site in the browser settings.' : 'The location could not be read. Move into the open.'),
    { enableHighAccuracy: true, maximumAge: 5000, timeout: 30000 },
  );
  let lock = null;
  try { lock = await navigator.wakeLock?.request('screen'); } catch { /* the screen may turn off; the trip is still recorded in the app */ }
  return { mode: 'browser', stop: () => { navigator.geolocation.clearWatch(id); lock?.release?.().catch(() => {}); } };
}
