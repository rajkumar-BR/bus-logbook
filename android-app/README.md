# Bus Logbook driver app (Android)

An Android app for drivers. It opens the Bus Logbook site (so changes to the site reach the drivers without a new app) and, while a trip is running,
keeps recording the bus's position even with the screen off. The server then notices when the bus **arrives at** and **leaves** each stop
(see `src/geofence.js`). The trip screen itself is the **Drive** page of the site (`public/drive.js`); it also works in any browser, only
without the screen-off recording.

The app is built on GitHub's computers, so nothing has to be installed on your laptop.

## One-time set-up on GitHub

1. **Your site's address.** GitHub > your repository > Settings > Secrets and variables > Actions > **Variables** > New repository variable.
   Name `APP_URL`, value your site, for example `https://your-service.onrender.com` (no slash at the end).
2. **A signing key (recommended).** Android installs an update over an old app only if both were signed with the same key. Without a key the
   build is a *debug* app: it works, but you cannot update it later, drivers would have to uninstall and reinstall. To make a key, once, in a terminal
   (it needs Java, which the laptop has):

   ```
   keytool -genkeypair -v -keystore buslogbook.keystore -alias buslogbook -keyalg RSA -keysize 2048 -validity 10000
   base64 -i buslogbook.keystore | pbcopy        # copies the key as text
   ```

   Then under Secrets and variables > Actions > **Secrets** add: `KEYSTORE_BASE64` (paste), `KEYSTORE_PASSWORD`, `KEY_ALIAS` (`buslogbook`) and
   `KEY_PASSWORD` (the passwords you typed). **Keep `buslogbook.keystore` and its passwords somewhere safe** (not in this repository): if they are
   lost, every driver has to reinstall.

## Making the APK

GitHub > Actions > **Android app** > **Run workflow**. It takes about 10 minutes the first time. When it is green, open the run and download
**bus-logbook-apk** (a zip with `bus-logbook.apk`). It also runs by itself when something in `android-app/` changes, once `APP_URL` is set.
If it fails, open the run and read the red step; send me the text and I will fix it.

## Installing on a driver's phone

1. Send `bus-logbook.apk` to the phone (WhatsApp, Drive, email or a USB cable) and open it.
2. Android asks to allow installing from this source: tap **Settings**, switch **Allow from this source** on, go back and tap **Install**.
3. If Play Protect warns "App not scanned", tap **More details** > **Install anyway**.
4. Open **Bus Logbook** and log in with the driver account. It stays logged in.
5. When asked for location, choose **While using the app** (or **Precise** and **Allow**), and allow notifications. While a trip runs, a notification
   "Bus Logbook: trip in progress" shows: that is Android's rule for recording with the screen off, and it keeps the recording alive.
6. **Battery:** Settings > Apps > Bus Logbook > Battery > **Unrestricted**. Without it many phones stop the recording when the screen goes off.
   (On Xiaomi, Realme, Oppo, Vivo and Samsung there is often also an "Autostart" or "Sleeping apps" switch to set.)

A new version installs over the old one the same way (only when it was signed with the same key).

## What the driver does

Open the app > **Drive** > choose the trip and morning or evening > **Start trip**. Drive. The stops light up as the bus reaches them. The
**Arrived** and **Left** buttons are there if the GPS misses a stop. **End trip** at the end.

## First test (do this before using it for real)

1. Staff set the location of each stop of one bus on the Timetable page (stand at the stop, press *Use my current location*).
2. Install on one phone, start a trip, put the phone in a pocket with the screen off, and drive or walk the route.
3. Afterwards check the trip: the arrived and left times of each stop (Management > `GET /api/runs`, a page for it comes next) and whether any stop was missed.
4. Tell me what was missed or wrong; the radius, the speed limit and the waiting time are settings in `src/geofence.js`.

## What was not tested

The Android build could not be run on the machine this was written on (no Android tools there). The server, the arrival detection and the trip screen
are tested; the build and the recording with the screen off are tested only by the first run on GitHub and the first real trip. The plugin that records in
the background is a copy of `@capacitor-community/background-geolocation` (see `plugins/background-geolocation/README.md`).
