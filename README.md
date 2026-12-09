# Fix It Myself

Mobile React Native app built with Expo. The interface follows the supplied Figma design and runs in Expo Go.

## Run it on a phone

1. Install Node.js LTS on the computer and Expo Go on the phone.
2. Put the phone and computer on the same Wi-Fi network.
3. In this project folder, run `npm install` once, then `npm start`.
4. Scan the QR code printed by Expo with Expo Go (Android) or the phone camera (iPhone).
5. Keep the terminal and Expo dev server running while using the app.

If the devices cannot connect over Wi-Fi, run `npm run start:tunnel` and scan the new QR code. Expo Go must support this project's Expo SDK.

## AI photo analysis

The app sends photos to the Express API, which forwards the image to Gemini. To use it from a phone:

1. Copy `.env.example` to `.env`.
2. Set `GEMINI_API_KEY` to a key from [Google AI Studio](https://aistudio.google.com/app/apikey).
3. Set `EXPO_PUBLIC_API_URL` to the computer's local network address and API port, for example `http://192.168.1.25:3001`.
4. Run `npm run server` in a second terminal. Allow Node through Windows Firewall on private networks if prompted.
5. Restart Expo after changing `.env` so it reloads the public API URL.

The Gemini key stays on the computer; do not put it in `EXPO_PUBLIC_API_URL` or send it through chat. Photos are held in memory by the API and are not saved by this app's server. Gemini free tier quotas and data handling are subject to Google's current terms.

Without the API address and key, real photo analysis and AI questions are unavailable; the sample faucet flow remains available as a clearly labeled example.

## Free remote demo on iPhone

The project includes a Render Blueprint in `render.yaml` for a static web app and a small Express API. This is a web app installed from Safari's **Share → Add to Home Screen**, not an App Store/TestFlight build. It lets you open the demo without carrying the computer. The free API can sleep after 15 minutes idle and take about a minute to wake; Gemini free quotas and availability also apply.

1. Put this project in a GitHub repository and push the latest changes.
2. In Render, create a new **Blueprint** and select that repository. Review the two services from `render.yaml`.
3. When asked for `GEMINI_API_KEY`, enter your Google AI Studio key as a secret. Do not add it to the web service or any `EXPO_PUBLIC_` variable.
4. Wait for both the API and web services to finish deploying. Open `https://fix-it-myself-web.onrender.com` on the iPhone in Safari, then use **Share → Add to Home Screen**.

The Blueprint allows web requests only from the configured app URL and limits AI requests per IP. On a free public API this is demo-level protection; avoid sharing the URL widely. Repairs, profile, and tools stay in that browser's local storage and do not sync with the native Expo Go app or another phone. The static site and API are hosted remotely, but Gemini free-tier usage remains subject to Google's current limits.

## Profile and tools

The profile is stored locally on the phone. It is not an online account and does not sync across devices. The Tools screen has three views: **My toolbox** contains tools marked as owned, **Catalog** contains the available starter set and lets you add a custom tool, and **To buy** is a separate list you can maintain from the catalog. Adding an item to To buy does not mark it as owned. When a repair photo is analyzed, the app sends the names of owned tools to the API so Gemini can prefer suitable tools the user already has.

## Where app data is stored

This demo does not have a shared cloud database or real sign-in yet. The iOS app stores repair records, profile fields, tool selections, settings, and onboarding state in SQLite on that device. The web app stores those fields in browser storage and repair photo files in IndexedDB. Data does not sync between the web app, Expo Go, or different devices. The API server forwards the current photo and question to Gemini for a response; it does not save them. On a first launch, repair history and the personal toolbox start empty; the built-in tool catalog remains available to choose from.
