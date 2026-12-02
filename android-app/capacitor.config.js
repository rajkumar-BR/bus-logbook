// The Android app is a shell around the Bus Logbook site: it opens the site's address, so a change to the site reaches the drivers
// without a new APK. The address comes from the APP_URL setting of the build (see ../.github/workflows/android.yml).

const url = process.env.APP_URL || 'https://example.invalid';
if (!process.env.APP_URL) console.warn('APP_URL is not set: the app would open https://example.invalid. Set it to your site, e.g. https://your-service.onrender.com');
if (process.env.APP_URL && !/^https:\/\//.test(process.env.APP_URL)) throw new Error('APP_URL must start with https://');

module.exports = {
  appId: 'com.buslogbook.driver',
  appName: 'Bus Logbook',
  webDir: 'www', // only a "loading" page: the real screens come from the site
  server: { url, cleartext: false, androidScheme: 'https' },
  android: { allowMixedContent: false },
};
