/**
 * Capacitor configuration for wrapping the offline-built `dist/` bundle into a
 * standard Android (Gradle) / iOS (Xcode) shell.
 */
const config = {
  appId: "com.datachat.mobile",
  appName: "DataChat",
  webDir: "dist",
  server: {
    androidScheme: "https",
  },
  android: {
    allowMixedContent: false,
  },
};

export default config;
