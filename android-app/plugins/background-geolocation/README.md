This is a copy of the Android part of `@capacitor-community/background-geolocation` 1.3.2 (MIT licence, see LICENSE) from
https://github.com/capacitor-community/background-geolocation. It keeps the phone's location coming while the app is in the background
(an Android foreground service with a "trip in progress" notification).

Only `android/build.gradle` was changed, so that it builds with the Android Gradle plugin 9.4.1 and Java 21 that Capacitor 9 uses:
the old `buildscript` classpath (8.0.0) now matches, and Java 21 is set for the compiler. The Java sources are unchanged.
